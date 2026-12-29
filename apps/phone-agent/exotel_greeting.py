# /// script
# requires-python = ">=3.11"
# dependencies = ["httpx", "fastapi", "pipecat-ai[websocket]==1.19.0", "uvicorn", "vosk==0.3.45"]
# ///

"""Play a fixed greeting on an inbound Exotel Voicebot call."""

import argparse
import asyncio
import json
import logging
import os
import re
import subprocess
import wave
from collections import deque
from contextlib import suppress
from time import monotonic
from pathlib import Path
from urllib.request import Request, urlopen

import httpx
import uvicorn
from fastapi import FastAPI, Response, WebSocket, WebSocketDisconnect
from pipecat.audio.vad.silero import SileroVADAnalyzer
from pipecat.frames.frames import (
    Frame, InputAudioRawFrame, InputDTMFFrame, OutputAudioRawFrame, VADUserStartedSpeakingFrame,
)
from pipecat.pipeline.pipeline import Pipeline
from pipecat.pipeline.worker import PipelineParams, PipelineWorker
from pipecat.processors.audio.vad_processor import VADProcessor
from pipecat.processors.frame_processor import FrameDirection, FrameProcessor
from pipecat.runner.utils import parse_telephony_websocket
from pipecat.serializers.exotel import ExotelFrameSerializer
from pipecat.transports.websocket.fastapi import (
    FastAPIWebsocketParams,
    FastAPIWebsocketTransport,
)
from pipecat.workers.runner import WorkerRunner
from vosk import KaldiRecognizer, Model, SetLogLevel
from demo_booking import AccountBooking, COMMANDS, DemoBooking, speak
from realtime_directory import VoiceDirectory, prepare_openers
from patient_pin import PatientKeypad
from phone_handoff import PhoneHandoff
from visit_navigation import reports_current_chest_symptoms


SAMPLE_RATE = 8000
RECOGNITION_RATE = 16000
AUDIO_CHUNK_MS = 100
BYTES_PER_CHUNK = SAMPLE_RATE * 2 * AUDIO_CHUNK_MS // 1000
HELP_PHRASES = ("i need help", "wait i need help", "i want to speak to someone", "i need a person")
CHEST_REPORTS = ("i have heart pain", "i have chest pain", "my heart hurts", "my chest hurts")
HANDOFF_WAIT_SECONDS = 60
HANDOFF_ROUTE_SECONDS = 20
logger = logging.getLogger("uvicorn.error")


class PrivateKeypadSerializer(ExotelFrameSerializer):
    """Filter media in wire order before Pipecat queues audio and keypad events separately."""

    def __init__(self, stream_sid, keypad):
        super().__init__(stream_sid=stream_sid)
        self.keypad = keypad

    async def deserialize(self, data):
        frames = await super().deserialize(data)
        self.keypad.pending_digits += sum(isinstance(frame, InputDTMFFrame) for frame in frames)
        if self.keypad.private_entry:
            return [frame for frame in frames if not isinstance(frame, InputAudioRawFrame)]
        return frames


def normalize_caller(value):
    digits = re.sub(r"[\s()-]", "", value or "")
    if re.fullmatch(r"\+1[0-9]{10}", digits):
        return digits[1:]
    match = re.fullmatch(r"(?:\+?91|0)?([0-9]{10})", digits)
    return "91" + match[1] if match else None


def caller_mapping(raw):
    mapping = {}
    for entry in raw.split(","):
        number, patient_id = entry.split("=")
        caller = normalize_caller(number)
        if not caller or caller in mapping or not re.fullmatch(r"[0-9]+", patient_id):
            raise ValueError("Invalid or duplicate demo caller")
        mapping[caller] = patient_id
    return mapping


class InterruptOnSpeech(FrameProcessor):
    async def process_frame(self, frame: Frame, direction: FrameDirection) -> None:
        await super().process_frame(frame, direction)
        if direction is FrameDirection.DOWNSTREAM and isinstance(frame, VADUserStartedSpeakingFrame):
            await self.broadcast_interruption()
        await self.push_frame(frame, direction)


class PhoneConversation(FrameProcessor):
    def __init__(self, model: Model, submit_case, booking=None):
        super().__init__()
        self.booking = booking
        commands = COMMANDS if booking else ()
        grammar = json.dumps([*HELP_PHRASES, *CHEST_REPORTS, *commands, "[unk]"])
        self.recognizer = KaldiRecognizer(model, RECOGNITION_RATE, grammar)
        self.submit_case = submit_case
        self.detected = False

    def recognize(self, audio: bytes) -> str | None:
        if not self.recognizer.AcceptWaveform(audio):
            return None
        phrase = json.loads(self.recognizer.Result()).get("text", "")
        help_phrase = phrase.removeprefix("[unk] ").removesuffix(" [unk]")
        if help_phrase in HELP_PHRASES:
            return help_phrase
        return help_phrase if help_phrase in COMMANDS and help_phrase != "yes" else phrase

    async def process_frame(self, frame: Frame, direction: FrameDirection) -> None:
        await super().process_frame(frame, direction)
        await self.push_frame(frame, direction)
        if isinstance(frame, InputAudioRawFrame) and not self.detected:
            phrase = self.recognize(frame.audio)
            if phrase and reports_current_chest_symptoms(phrase):
                self.detected = True
                try:
                    audio = await asyncio.to_thread(speak, "For chest pain now, call local emergency services immediately. Do not wait for a nurse.")
                    await self.push_frame(OutputAudioRawFrame(audio, SAMPLE_RATE, 1))
                except (OSError, subprocess.SubprocessError, ValueError):
                    logger.warning("Could not play emergency guidance.")
                await self.submit_case("emergency")
            elif phrase in HELP_PHRASES:
                self.detected = True
                await self.submit_case(phrase)
            elif self.booking and phrase:
                try:
                    prompt = await asyncio.to_thread(self.booking.respond, phrase)
                except (OSError, ValueError, KeyError, TypeError):
                    self.booking.finished = True
                    prompt = "I could not confirm the booking. Say I need help."
                    self.booking.prompt = prompt
                if prompt:
                    try:
                        audio = await asyncio.to_thread(speak, prompt)
                    except (OSError, subprocess.SubprocessError, ValueError):
                        logger.error("Could not play the booking prompt.")
                        return
                    await self.push_frame(OutputAudioRawFrame(audio, SAMPLE_RATE, 1))


def create_mock_case(call_id: str, phrase: str, api_port: int) -> str:
    base_url = os.environ.get("SWAGAT_API_URL", f"http://127.0.0.1:{api_port}/v1").rstrip("/")
    with urlopen(base_url + "/directory/departments", timeout=3) as response:
        departments = json.load(response)
    primary = next((row for row in departments if phrase == "emergency"
                    and "emergency" in row["name"].lower()), None)
    body = json.dumps({
        "callId": call_id,
        "priority": "EMERGENCY" if phrase == "emergency" else "ROUTINE",
        "summary": "Phone caller requested staff assistance.",
        **({"departmentId": primary["departmentId"]} if primary else {}),
    }).encode("utf-8")
    request = Request(
        base_url + "/escalations",
        data=body,
        headers={"Authorization": "Bearer " + os.environ.get("SWAGAT_SERVICE_TOKEN", "mock-service"), "Content-Type": "application/json"},
        method="POST",
    )
    with urlopen(request, timeout=3) as response:
        if response.status != 201:
            raise OSError("Mock API did not create the case.")
        return json.load(response)["caseId"]


def triage_accepted(case_id: str, call_id: str, api_port: int) -> bool:
    request = Request(
        os.environ.get("SWAGAT_API_URL", f"http://127.0.0.1:{api_port}/v1").rstrip("/") + f"/escalations/{case_id}/voice-status",
        headers={"Authorization": "Bearer " + os.environ.get("SWAGAT_SERVICE_TOKEN", "mock-service")},
    )
    with urlopen(request, timeout=3) as response:
        case = json.load(response)
        return case["caseId"] == case_id and case["callId"] == call_id and case["status"] == "ACCEPTED"


def load_greeting(filename: str) -> bytes:
    with wave.open(filename, "rb") as greeting:
        wave_format = (greeting.getnchannels(), greeting.getsampwidth(), greeting.getframerate())
        if wave_format != (1, 2, SAMPLE_RATE):
            raise ValueError("Use a mono, 16-bit, 8 kHz PCM WAV greeting.")
        audio = greeting.readframes(greeting.getnframes())
    if not audio:
        raise ValueError("The greeting WAV contains no audio.")
    return audio + bytes(-len(audio) % BYTES_PER_CHUNK)


def create_app(
    greeting: bytes, route_token: str, *,
    model: Model | None = None, api_port: int = 4100, enable_handoff: bool = False,
    outcome_token: str = "",
    rate_limit_audio: bytes | None = None,
    demo_booking: bool = False,
    voice_keys: tuple[str, str] | None = None,
    demo_callers: dict[str, str] | None = None,
    patient_pin: bool = False,
    synthetic: bool = False,
    phone_handoff: PhoneHandoff | None = None,
    account_booking: AccountBooking | None = None,
    hold_message: bytes = b"",
    hold_music: bytes = b"",
    openers=None,
) -> FastAPI:
    if account_booking:
        if not demo_booking or not voice_keys or patient_pin or model or not demo_callers or len(demo_callers) != 1:
            raise ValueError("Account booking requires Sarvam and one mapped demo caller.")
        if enable_handoff and (not phone_handoff or phone_handoff.origin != account_booking.origin):
            raise ValueError("Account handoff requires the same portal origin and a dedicated token.")
    if patient_pin and not synthetic:
        raise ValueError("PIN booking requires synthetic telephony.")
    if patient_pin and (not voice_keys or not demo_booking or demo_callers is not None):
        raise ValueError("PIN mode requires Sarvam booking without a caller map.")
    app = FastAPI()
    requested_calls: dict[str, str] = {}
    approved_transfers: dict[str, float] = {}
    emergency_calls: set[str] = set()
    started_transfers: set[str] = set()
    unanswered_transfers: set[str] = set()
    recent_calls: deque[tuple[float, str]] = deque()
    caller_counts: dict[str, int] = {}

    if enable_handoff:
        @app.get(f"/exotel/{route_token}/handoff")
        async def handoff(CallSid: str = "") -> Response:
            # Exotel's synchronous Passthru uses 200 for choice A and 302 for choice B.
            code = 200 if approved_transfers.get(CallSid, 0) > monotonic() else 302
            if code == 200:
                started_transfers.add(CallSid)
            return Response(status_code=code, headers={"Cache-Control": "no-store"})

        @app.get(f"/exotel/{route_token}/transfer-result")
        async def transfer_result(CallSid: str = "", DialCallStatus: str = "") -> Response:
            if CallSid in started_transfers and DialCallStatus == "no-answer":
                unanswered_transfers.add(CallSid)
                logger.info("Exotel reported an unanswered nurse call.")
                if phone_handoff:
                    try:
                        await asyncio.to_thread(phone_handoff.missed, CallSid)
                    except OSError:
                        logger.warning("Could not record the unanswered Exotel call in reception.")
                if CallSid in emergency_calls:
                    return Response(status_code=302, headers={"Cache-Control": "no-store"})
            return Response(status_code=200, headers={"Cache-Control": "no-store"})

    if outcome_token and enable_handoff:
        @app.get(f"/internal/{outcome_token}/unanswered-transfers")
        async def unanswered() -> list[str]:
            return sorted(unanswered_transfers)

    @app.websocket(f"/exotel/{route_token}")
    async def greet(websocket: WebSocket) -> None:
        await websocket.accept()
        try:
            provider, call = await asyncio.wait_for(parse_telephony_websocket(websocket), timeout=8)
        except WebSocketDisconnect:
            return
        except (TimeoutError, ValueError):
            await websocket.close(code=1008)
            return
        if provider != "exotel" or not call.stream_id:
            await websocket.close(code=1008)
            return
        caller = normalize_caller(call.from_number) or "unknown"
        patient_id = demo_callers.get(caller) if demo_callers is not None else None
        can_book = demo_booking and (patient_pin or patient_id is not None)
        limited = False
        if rate_limit_audio is not None:
            now = monotonic()
            while recent_calls and now - recent_calls[0][0] >= 60:
                _, expired = recent_calls.popleft()
                caller_counts[expired] -= 1
                if caller_counts[expired] == 0:
                    del caller_counts[expired]
            limited = caller_counts.get(caller, 0) >= 5
            if not limited:
                recent_calls.append((now, caller))
                caller_counts[caller] = caller_counts.get(caller, 0) + 1
        transfer_task: asyncio.Task | None = None

        def create_case(call_id, phrase):
            if phone_handoff:
                return phone_handoff.create_case(call_id, phrase)
            return create_mock_case(call_id, phrase, api_port)

        def accepted(case_id, call_id):
            if phone_handoff:
                return phone_handoff.accepted(case_id, call_id)
            return triage_accepted(case_id, call_id, api_port)

        async def play_hold_audio():
            # Leave time for the initial reply, then pace playback so acceptance can stop it promptly.
            await asyncio.sleep(5)
            while True:
                if not hold_music:
                    await asyncio.sleep(8)
                for recording in (hold_music, hold_message):
                    for offset in range(0, len(recording), BYTES_PER_CHUNK):
                        chunk = recording[offset:offset + BYTES_PER_CHUNK]
                        await worker.queue_frame(OutputAudioRawFrame(chunk, SAMPLE_RATE, 1))
                        await asyncio.sleep(len(chunk) / (2 * SAMPLE_RATE))

        async def wait_for_nurse(case_id: str, call_id: str) -> None:
            playback = asyncio.create_task(play_hold_audio()) if hold_message else None
            try:
                await poll_for_nurse(case_id, call_id)
            finally:
                if playback:
                    playback.cancel()
                    with suppress(asyncio.CancelledError):
                        await playback

        async def poll_for_nurse(case_id: str, call_id: str) -> None:
            deadline = monotonic() + HANDOFF_WAIT_SECONDS
            while monotonic() < deadline:
                await asyncio.sleep(1)
                try:
                    nurse_accepted = await asyncio.to_thread(accepted, case_id, call_id)
                except OSError:
                    continue
                now = monotonic()
                if nurse_accepted and now < deadline:
                    for expired_call in [key for key, expires in approved_transfers.items() if expires <= now]:
                        del approved_transfers[expired_call]
                    approved_transfers[call_id] = now + HANDOFF_ROUTE_SECONDS
                    logger.info("Nurse accepted a live case. Returning the call to Exotel for transfer.")
                    await worker.stop_when_done()
                    return

        async def submit_case(phrase: str) -> bool:
            nonlocal transfer_task
            call_id = call.call_id
            if not call_id:
                return False
            previous = requested_calls.get(call_id)
            priorities = {"routine": 0, "urgent": 1, "emergency": 2}
            if previous and priorities.get(phrase, 0) <= priorities.get(previous, 0):
                return transfer_task is not None
            # Reserve before posting so repeat speech or a reconnect cannot create a second case.
            requested_calls[call_id] = phrase
            try:
                case_id = await asyncio.to_thread(create_case, call_id, phrase)
                logger.info("Created a supervisor case for a phone help request.")
                if enable_handoff:
                    if not transfer_task or not phone_handoff:
                        if transfer_task:
                            transfer_task.cancel()
                        transfer_task = asyncio.create_task(wait_for_nurse(case_id, call_id))
                return True
            except OSError:
                logger.warning("Could not confirm a phone handoff was queued.")
                if phone_handoff:
                    if previous:
                        requested_calls[call_id] = previous
                    else:
                        requested_calls.pop(call_id, None)
                return False

        async def emergency():
            nonlocal transfer_task
            if not call.call_id or not enable_handoff:
                return
            if transfer_task:
                transfer_task.cancel()
            async def transfer():
                try:
                    await asyncio.to_thread(create_case, call.call_id, "emergency")
                except OSError:
                    logger.warning("Emergency alert unavailable.")
                emergency_calls.add(call.call_id)
                approved_transfers[call.call_id] = monotonic() + HANDOFF_ROUTE_SECONDS
                await worker.stop_when_done()
            transfer_task = asyncio.create_task(transfer())

        keypad = PatientKeypad(api_port, caller) if patient_pin and not limited else None
        serializer = (PrivateKeypadSerializer(call.stream_id, keypad) if keypad
                      else ExotelFrameSerializer(stream_sid=call.stream_id))
        transport = FastAPIWebsocketTransport(
            websocket=websocket,
            params=FastAPIWebsocketParams(
                audio_in_enabled=True,
                audio_out_enabled=True,
                audio_out_10ms_chunks=AUDIO_CHUNK_MS // 10,
                audio_out_end_silence_secs=0 if enable_handoff else 2,
                serializer=serializer,
            ),
        )
        processors = [transport.input()]
        voice = None
        if not limited:
            processors.extend([VADProcessor(vad_analyzer=SileroVADAnalyzer()), InterruptOnSpeech()])
            if voice_keys and (not account_booking or can_book):
                voice = VoiceDirectory(*voice_keys, api_port, can_book,
                                       submit_case if enable_handoff else None, patient_id, keypad,
                                       emergency if enable_handoff and not account_booking else None,
                                       account_booking, openers)
                processors.append(voice)
            elif model is not None:
                booking = DemoBooking(api_port, patient_id) if can_book else None
                processors.append(PhoneConversation(model, submit_case, booking))
        processors.append(transport.output())
        worker = PipelineWorker(
            Pipeline(processors),
            params=PipelineParams(
                audio_in_sample_rate=RECOGNITION_RATE if model is not None else SAMPLE_RATE,
                audio_out_sample_rate=SAMPLE_RATE,
            ),
            idle_timeout_secs=90 if enable_handoff else 30,
        )

        if voice:
            voice.finish_call = worker.stop_when_done

        @transport.event_handler("on_client_connected")
        async def play_greeting(_transport, _client):
            if limited:
                # Leave time for Exotel to play the last buffered chunk before handing back to Hangup.
                await worker.queue_frame(OutputAudioRawFrame(rate_limit_audio + bytes(BYTES_PER_CHUNK * 5), SAMPLE_RATE, 1))
                await worker.stop_when_done()
            else:
                if account_booking and not can_book:
                    await worker.queue_frame(OutputAudioRawFrame(greeting, SAMPLE_RATE, 1))
                    await worker.stop_when_done()
                    return
                if account_booking and voice:
                    voice.preparing = voice.create_task(voice.prepare_account())
                await worker.queue_frame(OutputAudioRawFrame(greeting, SAMPLE_RATE, 1))

        @transport.event_handler("on_client_disconnected")
        async def end_call(_transport, _client):
            if transfer_task is not None and not transfer_task.done():
                transfer_task.cancel()
            await worker.cancel()

        runner = WorkerRunner(handle_sigint=False)
        await runner.add_workers(worker)
        try:
            await runner.run()
        finally:
            if account_booking and voice:
                try:
                    await asyncio.to_thread(voice.booking.close_account)
                except (OSError, ValueError):
                    logger.warning("Account session cleanup failed. Session expiry applies.")
            if keypad:
                try:
                    await asyncio.to_thread(keypad.close)
                except OSError:
                    logger.warning("Call session cleanup failed. Session expiry applies.")
            if transfer_task is not None:
                transfer_task.cancel()
                with suppress(asyncio.CancelledError):
                    await transfer_task

    return app


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("greeting", help="Path to the greeting WAV")
    parser.add_argument("--port", type=int, default=5002)
    parser.add_argument("--vosk-model", help="Path to an unpacked Vosk model for the mock supervisor queue")
    parser.add_argument("--handoff", action="store_true", help="Enable the Exotel Passthru handoff for a live accepted case")
    parser.add_argument("--demo-booking", action="store_true", help="Enable synthetic booking with Windows speech synthesis")
    parser.add_argument("--rate-limit-audio", help="Path to the WAV played when a caller exceeds five calls per minute")
    parser.add_argument("--sarvam", action="store_true", help="Sarvam and OpenAI hospital conversation")
    parser.add_argument("--account-booking", action="store_true", help="Use one mapped demo account on the HTTPS portal")
    parser.add_argument("--patient-pin", action="store_true", help="Reserved for synthetic protocol tests")
    options = parser.parse_args()
    account = None
    if options.account_booking:
        try:
            account = AccountBooking(os.environ["SWAGAT_BOOKING_ORIGIN"], os.environ["SWAGAT_BOOKING_PASSWORD"])
        except (KeyError, ValueError):
            parser.error("Set the HTTPS booking origin and demo account password.")
    handoff_origin = account.origin if account else os.environ.get("SWAGAT_PHONE_HANDOFF_ORIGIN", "")
    handoff_secret = os.environ.get("SWAGAT_EXOTEL_HANDOFF_TOKEN", "")
    try:
        phone_handoff = (PhoneHandoff(handoff_origin, handoff_secret)
                         if handoff_secret or (handoff_origin and not account) else None)
    except ValueError as error:
        parser.error(str(error))
    if options.patient_pin:
        parser.error("PIN booking is restricted to synthetic tests pending live privacy and provider validation.")
    demo_callers = None
    if os.getenv("SWAGAT_DEMO_CALLER_MAP") is not None:
        try:
            demo_callers = caller_mapping(os.environ["SWAGAT_DEMO_CALLER_MAP"])
        except ValueError:
            parser.error("Invalid SWAGAT_DEMO_CALLER_MAP. Use number=patientId pairs separated by commas.")
    key = os.getenv("OPENAI_API_KEY") if options.sarvam else None
    sarvam = os.getenv("SARVAM_API_KEY")
    if options.sarvam and (not sarvam or not key or options.vosk_model):
        parser.error("--sarvam requires SARVAM_API_KEY and OPENAI_API_KEY and runs separately from Vosk.")
    if options.demo_booking and not options.vosk_model and not options.sarvam:
        parser.error("--demo-booking requires --vosk-model.")
    if options.handoff and not options.vosk_model and not options.sarvam:
        parser.error("--handoff requires --vosk-model or --sarvam.")
    route_token = os.environ.get("EXOTEL_GREETING_ROUTE_TOKEN", "")
    if len(route_token) < 24 or not route_token.isascii() or not route_token.isalnum():
        parser.error("Set EXOTEL_GREETING_ROUTE_TOKEN to a random alphanumeric value of at least 24 characters.")
    if account:
        if not options.demo_booking or not options.sarvam or not demo_callers or len(demo_callers) != 1:
            parser.error("Use --demo-booking --sarvam and one mapped demo caller for account booking.")
        if options.handoff:
            if not phone_handoff:
                parser.error("Account handoff requires a dedicated portal token.")
            try:
                phone_handoff.verify()
            except (OSError, ValueError):
                parser.error("Portal handoff verification failed.")
    if options.demo_booking and not account:
        if not demo_callers:
            parser.error("Set SWAGAT_DEMO_CALLER_MAP for synthetic caller sessions.")
        port = int(os.environ.get("MOCK_API_PORT", "4100"))
        with urlopen(f"http://127.0.0.1:{port}/health", timeout=4) as response:
            health = json.load(response)
        if health.get("profile") != "care" or health.get("patientPin") or health.get("mode") != "mock":
            parser.error("Handset booking demos require the Care mock API with PIN booking disabled.")
    SetLogLevel(-1)
    model = Model(model_path=options.vosk_model) if options.vosk_model else None
    openers = None
    hold_message = hold_music = b""
    if account and os.getenv("SWAGAT_LOW_LATENCY") == "1":
        async def warm_prompts():
            async with httpx.AsyncClient(timeout=8, trust_env=False) as client:
                return await prepare_openers(client, sarvam)
        openers = asyncio.run(warm_prompts())
    if account and options.handoff:
        folder = Path(options.greeting).parent
        hold_message = load_greeting(str(folder / "hold-message.wav"))
        music = folder / "hold-music.wav"
        if music.is_file():
            hold_music = load_greeting(str(music))
    uvicorn.run(
        create_app(
            load_greeting(options.greeting), route_token,
            model=model, api_port=int(os.environ.get("MOCK_API_PORT", "4100")),
            enable_handoff=options.handoff,
            demo_booking=options.demo_booking,
            demo_callers=demo_callers,
            voice_keys=(key, sarvam) if options.sarvam else None,
            phone_handoff=phone_handoff,
            account_booking=account,
            openers=openers,
            hold_message=hold_message,
            hold_music=hold_music,
            outcome_token=os.environ.get("SWAGAT_TRANSFER_OUTCOME_TOKEN", ""),
            rate_limit_audio=load_greeting(options.rate_limit_audio) if options.rate_limit_audio else None,
        ),
        host="127.0.0.1",
        port=options.port,
        access_log=False,
    )
