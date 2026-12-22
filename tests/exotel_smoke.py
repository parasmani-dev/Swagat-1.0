# /// script
# requires-python = ">=3.11"
# dependencies = ["fastapi", "pipecat-ai[websocket]==1.19.0", "uvicorn", "vosk==0.3.45"]
# ///

"""Exercise the local Exotel protocol without provider credentials or a model download."""

import asyncio
import base64
import json
import socket
import sys
import tempfile
import unittest
import wave
from pathlib import Path
from unittest.mock import patch
from urllib.error import HTTPError
from urllib.request import urlopen

import uvicorn
from loguru import logger
from websockets.asyncio.client import connect
from websockets.exceptions import InvalidStatus

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "apps" / "phone-agent"))
logger.disable("pipecat")
import exotel_greeting as phone


ROUTE = "/exotel/synthetic-route-token"
OUTCOMES = "/internal/synthetic-outcome-token/unanswered-transfers"
GREETING = b"\x01\x00" * 800
FALLBACK = b"\x02\x00" * 800


class ExotelSmoke(unittest.IsolatedAsyncioTestCase):
    async def start(self, **settings):
        listener = socket.socket()
        listener.bind(("127.0.0.1", 0))
        self.addCleanup(listener.close)
        self.origin = f"127.0.0.1:{listener.getsockname()[1]}"
        app = phone.create_app(
            GREETING, ROUTE.rsplit("/", 1)[1], enable_handoff=True,
            outcome_token="synthetic-outcome-token", **settings,
        )
        server = uvicorn.Server(uvicorn.Config(app, log_level="warning", access_log=False))
        task = asyncio.create_task(server.serve(sockets=[listener]))

        async def shutdown():
            server.should_exit = True
            await asyncio.wait_for(task, 5)

        self.addAsyncCleanup(shutdown)
        async with asyncio.timeout(5):
            while not server.started:
                if task.done():
                    await task
                    self.fail("Exotel smoke server stopped before startup")
                await asyncio.sleep(0.02)

    async def get(self, path):
        def request():
            try:
                with urlopen("http://" + self.origin + path, timeout=3) as response:
                    return response.status, response.read()
            except HTTPError as error:
                with error:
                    return error.code, error.read()

        return await asyncio.to_thread(request)

    async def begin(self, ws, call_id, caller="+919000000001"):
        await ws.send(json.dumps({"event": "connected"}))
        await ws.send(json.dumps({"event": "start", "start": {
            "stream_sid": "stream-" + call_id, "call_sid": call_id,
            "account_sid": "synthetic", "from": caller,
        }}))

    async def media(self, ws, call_id):
        frame = json.loads(await asyncio.wait_for(ws.recv(), 5))
        self.assertEqual(frame["event"], "media")
        self.assertEqual(frame["stream_sid"], "stream-" + call_id)
        return base64.b64decode(frame["media"]["payload"])

    async def test_route_tokens_rate_limit_and_fallback(self):
        await self.start(rate_limit_audio=FALLBACK)
        with self.assertRaises(InvalidStatus) as invalid:
            async with connect("ws://" + self.origin + "/exotel/wrong"):
                self.fail("Invalid route token was accepted")
        self.assertEqual(invalid.exception.response.status_code, 403)
        self.assertEqual((await self.get("/exotel/wrong/transfer-result"))[0], 404)
        self.assertEqual((await self.get("/internal/wrong/unanswered-transfers"))[0], 404)
        for number in range(7):
            caller = "+919000000001" if number < 5 else "09000000001"
            if number == 6:
                caller = "+919000000002"
            call_id = str(number)
            async with connect("ws://" + self.origin + ROUTE) as ws:
                await self.begin(ws, call_id, caller)
                self.assertEqual(await self.media(ws, call_id), FALLBACK if number == 5 else GREETING)
                if number == 5:
                    await asyncio.wait_for(ws.wait_closed(), 5)
                    self.assertEqual((await self.get(ROUTE + "/handoff?CallSid=5"))[0], 302)

    async def test_help_duplicate_and_no_answer_callback(self):
        recognized = []
        accepted = False

        class DemoRecognizer:
            def __init__(self, _model, _rate, grammar):
                self.frames = 0
                if "wait i need help" not in json.loads(grammar):
                    raise AssertionError("Help phrase missing from Vosk grammar")

            def AcceptWaveform(self, _audio):
                self.frames += 1
                return self.frames > 1

            def Result(self):
                phrase = "hello" if self.frames == 2 else "[unk] wait i need help"
                recognized.append(phrase)
                return json.dumps({"text": phrase})

        async def utterance(ws):
            payload = base64.b64encode(bytes(1600)).decode()
            await ws.send(json.dumps({"event": "media", "media": {"payload": payload}}))

        async def wait_for(predicate):
            async with asyncio.timeout(5):
                while not predicate():
                    await asyncio.sleep(0.02)

        with (
            patch.object(phone, "KaldiRecognizer", DemoRecognizer),
            patch.object(phone, "create_mock_case", return_value="case-1") as create_case,
            patch.object(phone, "triage_accepted", side_effect=lambda *_: accepted),
        ):
            await self.start(model=object())
            endpoint = "ws://" + self.origin + ROUTE
            async with connect(endpoint) as ws:
                await self.begin(ws, "demo")
                self.assertEqual(await self.media(ws, "demo"), GREETING)
                await utterance(ws)
                await utterance(ws)
                await wait_for(lambda: len(recognized) == 1)
                create_case.assert_not_called()
                await utterance(ws)
                await wait_for(lambda: create_case.called)
                create_case.assert_called_once_with("demo", "wait i need help", 4100)
                self.assertEqual((await self.get(ROUTE + "/handoff?CallSid=demo"))[0], 302)
                accepted = True
                await asyncio.wait_for(ws.wait_closed(), 5)
            self.assertEqual((await self.get(ROUTE + "/handoff?CallSid=demo"))[0], 200)
            for call_id, status in [("unrelated", "no-answer"), ("demo", "busy")]:
                self.assertEqual((await self.get(
                    ROUTE + f"/transfer-result?CallSid={call_id}&DialCallStatus={status}"
                ))[0], 200)
            self.assertEqual(json.loads((await self.get(OUTCOMES))[1]), [])
            callback = ROUTE + "/transfer-result?CallSid=demo&DialCallStatus=no-answer"
            for _ in range(2):
                self.assertEqual((await self.get(callback))[0], 200)
            self.assertEqual(json.loads((await self.get(OUTCOMES))[1]), ["demo"])
            async with connect(endpoint) as ws:
                await self.begin(ws, "demo")
                await self.media(ws, "demo")
                for _ in range(3):
                    await utterance(ws)
                await wait_for(lambda: len(recognized) == 4)
                create_case.assert_called_once()

    def test_pcm_asset(self):
        with tempfile.TemporaryDirectory() as directory:
            asset = str(Path(directory) / "greeting.wav")
            with wave.open(asset, "wb") as output:
                output.setparams((1, 2, 8000, 0, "NONE", "not compressed"))
                output.writeframes(GREETING[:-2])
            self.assertEqual(phone.load_greeting(asset), GREETING[:-2] + b"\0\0")


if __name__ == "__main__":
    unittest.main()
