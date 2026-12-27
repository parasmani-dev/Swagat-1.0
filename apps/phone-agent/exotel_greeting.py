# /// script
# requires-python = ">=3.11"
# dependencies = ["fastapi", "pipecat-ai[websocket]==1.19.0", "uvicorn", "vosk==0.3.45"]
# ///

"""Play a fixed greeting on an inbound Exotel Voicebot call."""

import argparse
import asyncio
import json
import logging
import os
import wave
from collections import deque
from contextlib import suppress
from time import monotonic
from urllib.request import Request, urlopen

import uvicorn
from fastapi import FastAPI, Response, WebSocket, WebSocketDisconnect
from pipecat.audio.vad.silero import SileroVADAnalyzer
from pipecat.frames.frames import Frame, InputAudioRawFrame, OutputAudioRawFrame, VADUserStartedSpeakingFrame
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


SAMPLE_RATE = 8000
RECOGNITION_RATE = 16000
AUDIO_CHUNK_MS = 100
BYTES_PER_CHUNK = SAMPLE_RATE * 2 * AUDIO_CHUNK_MS // 1000
HELP_PHRASES = ("i need help", "wait i need help", "i want to speak to someone", "i need a person")
HANDOFF_WAIT_SECONDS = 60
HANDOFF_ROUTE_SECONDS = 20
logger = logging.getLogger("uvicorn.error")


class InterruptOnSpeech(FrameProcessor):
    async def process_frame(self, frame: Frame, direction: FrameDirection) -> None:
        await super().process_frame(frame, direction)
        if direction is FrameDirection.DOWNSTREAM and isinstance(frame, VADUserStartedSpeakingFrame):
            await self.broadcast_interruption()
        await self.push_frame(frame, direction)


class DetectHelpRequest(FrameProcessor):
    def __init__(self, model: Model, submit_case):
        super().__init__()
        grammar = json.dumps([*HELP_PHRASES, "[unk]"])
        self.recognizer = KaldiRecognizer(model, RECOGNITION_RATE, grammar)
        self.submit_case = submit_case
        self.detected = False

    def recognized_help(self, audio: bytes) -> str | None:
        if not self.recognizer.AcceptWaveform(audio):
            return None
        phrase = json.loads(self.recognizer.Result()).get("text", "")
        phrase = phrase.removeprefix("[unk] ").removesuffix(" [unk]")
        return phrase if phrase in HELP_PHRASES else None

    async def process_frame(self, frame: Frame, direction: FrameDirection) -> None:
        await super().process_frame(frame, direction)
        await self.push_frame(frame, direction)
        if isinstance(frame, InputAudioRawFrame) and not self.detected:
            phrase = self.recognized_help(frame.audio)
            if phrase is not None:
                self.detected = True
                await self.submit_case(phrase)


def create_mock_case(call_id: str, phrase: str, api_port: int) -> str:
    base_url = os.environ.get("SWAGAT_API_URL", f"http://127.0.0.1:{api_port}/v1").rstrip("/")
    with urlopen(base_url + "/directory/departments", timeout=3) as response:
        departments = json.load(response)
    primary = next((row for row in departments if row["departmentId"] in {"general-medicine", "general"}), None)
    body = json.dumps({
        "callId": call_id,
        "priority": "ROUTINE",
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
) -> FastAPI:
    app = FastAPI()
    requested_calls: set[str] = set()
    approved_transfers: dict[str, float] = {}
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
        limited = False
        if rate_limit_audio is not None:
            now = monotonic()
            while recent_calls and now - recent_calls[0][0] >= 60:
                _, expired = recent_calls.popleft()
                caller_counts[expired] -= 1
                if caller_counts[expired] == 0:
                    del caller_counts[expired]
            caller = "".join(char for char in (call.from_number or "") if char.isascii() and char.isdigit())
            if len(caller) == 11 and caller.startswith("0"):
                caller = "91" + caller[1:]
            elif len(caller) == 10:
                caller = "91" + caller
            caller = caller or "unknown"
            limited = caller_counts.get(caller, 0) >= 5
            if not limited:
                recent_calls.append((now, caller))
                caller_counts[caller] = caller_counts.get(caller, 0) + 1
        transfer_task: asyncio.Task | None = None

        async def wait_for_nurse(case_id: str, call_id: str) -> None:
            deadline = monotonic() + HANDOFF_WAIT_SECONDS
            while monotonic() < deadline:
                await asyncio.sleep(1)
                try:
                    accepted = await asyncio.to_thread(triage_accepted, case_id, call_id, api_port)
                except OSError:
                    continue
                now = monotonic()
                if accepted and now < deadline:
                    for expired_call in [key for key, expires in approved_transfers.items() if expires <= now]:
                        del approved_transfers[expired_call]
                    approved_transfers[call_id] = now + HANDOFF_ROUTE_SECONDS
                    logger.info("Nurse accepted a live case. Returning the call to Exotel for transfer.")
                    await worker.stop_when_done()
                    return

        async def submit_case(phrase: str) -> None:
            nonlocal transfer_task
            call_id = call.call_id
            if not call_id or call_id in requested_calls:
                return
            # Reserve before posting so repeat speech or a reconnect cannot create a second case.
            requested_calls.add(call_id)
            try:
                case_id = await asyncio.to_thread(create_mock_case, call_id, phrase, api_port)
                logger.info("Created a supervisor case for a phone help request.")
                if enable_handoff:
                    transfer_task = asyncio.create_task(wait_for_nurse(case_id, call_id))
            except OSError:
                logger.warning("Could not confirm a case was created. Check the mock API before retrying.")

        transport = FastAPIWebsocketTransport(
            websocket=websocket,
            params=FastAPIWebsocketParams(
                audio_in_enabled=True,
                audio_out_enabled=True,
                audio_out_10ms_chunks=AUDIO_CHUNK_MS // 10,
                audio_out_end_silence_secs=0 if enable_handoff else 2,
                serializer=ExotelFrameSerializer(stream_sid=call.stream_id),
            ),
        )
        processors = [transport.input()]
        if not limited:
            processors.extend([VADProcessor(vad_analyzer=SileroVADAnalyzer()), InterruptOnSpeech()])
            if model is not None:
                processors.append(DetectHelpRequest(model, submit_case))
        processors.append(transport.output())
        worker = PipelineWorker(
            Pipeline(processors),
            params=PipelineParams(
                audio_in_sample_rate=RECOGNITION_RATE if model is not None else SAMPLE_RATE,
                audio_out_sample_rate=SAMPLE_RATE,
            ),
            idle_timeout_secs=90 if enable_handoff else 30,
        )

        @transport.event_handler("on_client_connected")
        async def play_greeting(_transport, _client):
            if limited:
                # Leave time for Exotel to play the last buffered chunk before handing back to Hangup.
                await worker.queue_frame(OutputAudioRawFrame(rate_limit_audio + bytes(BYTES_PER_CHUNK * 5), SAMPLE_RATE, 1))
                await worker.stop_when_done()
            else:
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
    parser.add_argument("--rate-limit-audio", help="Path to the WAV played when a caller exceeds five calls per minute")
    options = parser.parse_args()
    if options.handoff and not options.vosk_model:
        parser.error("--handoff requires --vosk-model.")
    route_token = os.environ.get("EXOTEL_GREETING_ROUTE_TOKEN", "")
    if len(route_token) < 24 or not route_token.isascii() or not route_token.isalnum():
        parser.error("Set EXOTEL_GREETING_ROUTE_TOKEN to a random alphanumeric value of at least 24 characters.")
    SetLogLevel(-1)
    model = Model(model_path=options.vosk_model) if options.vosk_model else None
    uvicorn.run(
        create_app(
            load_greeting(options.greeting), route_token,
            model=model, api_port=int(os.environ.get("MOCK_API_PORT", "4100")),
            enable_handoff=options.handoff,
            outcome_token=os.environ.get("SWAGAT_TRANSFER_OUTCOME_TOKEN", ""),
            rate_limit_audio=load_greeting(options.rate_limit_audio) if options.rate_limit_audio else None,
        ),
        host="127.0.0.1",
        port=options.port,
        access_log=False,
    )
