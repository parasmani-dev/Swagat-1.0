# /// script
# requires-python = ">=3.11"
# dependencies = ["httpx", "fastapi", "pipecat-ai[websocket]==1.19.0", "uvicorn", "vosk==0.3.45"]
# ///

"""Exercise the local Exotel protocol without provider credentials or a model download."""

import asyncio
import base64
import csv
import json
import io
import os
import socket
import subprocess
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
from websockets.exceptions import ConnectionClosedOK, InvalidStatus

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
            GREETING, ROUTE.rsplit("/", 1)[1], enable_handoff=True, synthetic=True,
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

    def start_api(self, callers=False, pin=False):
        api = subprocess.Popen([
            "node", "--input-type=module", "-e",
            "import {createMockApi} from './apps/api/server.mjs'; "
            f"const api = createMockApi({{demoCallerSessions: {json.dumps(callers)}, patientPin: {json.dumps(pin)}}}); "
            "api.listen(0, '127.0.0.1', () => console.log(api.address().port));",
        ], cwd=Path(__file__).resolve().parents[1], stdout=subprocess.PIPE,
            env={**os.environ, "SWAGAT_HOSPITAL_DATASET": "legacy-test"})
        self.addCleanup(api.stdout.close)
        self.addCleanup(api.wait)
        self.addCleanup(api.terminate)
        return int(api.stdout.readline())

    @unittest.skipUnless(os.getenv("TEST_DATABASE_URL"), "Requires disposable PostgreSQL")
    async def test_synthetic_care_pin_booking_postgres(self):
        import httpx
        from patient_pin import PatientKeypad
        from realtime_directory import turn

        service, reception = "synthetic-agent", "synthetic-reception"
        self.enterContext(patch.dict(os.environ, {"SWAGAT_SERVICE_TOKEN": service}))
        root = Path(__file__).resolve().parents[1]
        # Own a random schema until stdin closes, even if a Python assertion fails.
        script = """
        import {postgresEnvironment} from './tests/support/postgres-environment.mjs';
        const cleanup = [];
        const {start} = await postgresEnvironment({after: fn => cleanup.push(fn)});
        try {
          const {origin} = await start({patientPin:true, receptionPinToken:'synthetic-reception',
            clock: () => Date.parse('2026-12-27T00:00:00Z')});
          console.log(origin);
          for await (const chunk of process.stdin) {}
        } finally {
          for (const fn of cleanup.reverse()) await fn();
        }
        """
        api = subprocess.Popen(["node", "--input-type=module", "-e", script], cwd=root,
                               env={**os.environ, "SWAGAT_HOSPITAL_DATASET": "care"},
                               stdin=subprocess.PIPE, stdout=subprocess.PIPE, stderr=subprocess.PIPE)
        logs = io.StringIO()
        sink = logger.add(logs, level="DEBUG")
        self.addCleanup(logger.remove, sink)
        pin = "817426"
        history, captured, prompts = [], [], []
        try:
            origin = (await asyncio.to_thread(api.stdout.readline)).decode().strip()
            self.assertTrue(origin.startswith("http://127.0.0.1:"))
            port = int(origin.rsplit(":", 1)[1])
            async with httpx.AsyncClient(base_url=origin + "/v1", trust_env=False) as client:
                async def post(path, body, token):
                    headers = {"Authorization": "Bearer " + token} if token else {}
                    response = await client.post(path, json=body, headers=headers)
                    captured.append(response.text)
                    return response

                async def enroll(patient, date):
                    grant = await post("/staff/voice-pin/verify-identity", {
                        "patientId": patient, "dateOfBirth": date, "identityCheck": "IN_PERSON_PHOTO_ID"
                    }, reception)
                    self.assertEqual(grant.status_code, 200)
                    result = await post("/staff/voice-pin", {**grant.json(), "patientId": patient, "pin": pin}, reception)
                    self.assertEqual(result.status_code, 200)

                async def private_call(patient):
                    keypad = PatientKeypad(port, "unknown")
                    for digit in patient + "#" + pin + "#":
                        prompts.append(await asyncio.to_thread(keypad.press, digit))
                    self.assertIsNotNone(keypad.booking)
                    return keypad

                await enroll("200001", "1990-02-15")
                await enroll("200002", "1991-02-15")
                agents = []
                private_pcm = b"private-media-marker" * 30
                original = phone.VoiceDirectory

                def capture_agent(*args):
                    agent = original(*args)
                    agents.append(agent)
                    return agent

                async def render_keypad(client, key, text):
                    prompts.append(text)
                    return FALLBACK

                with patch.object(phone, "VoiceDirectory", capture_agent), patch(
                        "realtime_directory.synthesize", render_keypad):
                    await self.start(voice_keys=("test", "test"), api_port=port,
                                     demo_booking=True, patient_pin=True)
                    ws = await connect("ws://" + self.origin + ROUTE)
                    self.addAsyncCleanup(ws.close)
                    await self.begin(ws, "care-pin")
                    await self.media(ws, "care-pin")
                    for value in ("200001", pin):
                        if value == pin:
                            self.assertTrue(agents[0].keypad.private_entry)
                            await ws.send(json.dumps({"event": "media", "media": {
                                "payload": base64.b64encode(private_pcm).decode()}}))
                        for digit in value + "#":
                            await ws.send(json.dumps({"event": "dtmf", "dtmf": {"digit": digit}}))
                        self.assertEqual(await self.media(ws, "care-pin"), FALLBACK)
                first = agents[0].keypad
                self.assertIsNotNone(first.booking)
                self.assertFalse(bool(agents[0].audio), "Private audio reached the speech buffer")
                await ws.send(json.dumps({"event": "media", "media": {
                    "payload": base64.b64encode(GREETING).decode()}}))
                async with asyncio.timeout(5):
                    while not agents[0].audio:
                        await asyncio.sleep(0.01)
                self.assertEqual(agents[0].audio, GREETING)
                rival = await private_call("200002")
                booking = first.booking
                self.assertEqual((await client.get("/appointments", headers={
                    "Authorization": booking.headers["Authorization"]})).status_code, 403)
                departments = await asyncio.to_thread(booking.request, "directory/departments")
                doctors = await asyncio.to_thread(booking.request, "directory/doctors")
                slots = await asyncio.to_thread(booking.request, "slots")
                with (root / "fixtures/doctor-availability.csv").open(encoding="utf-8") as source:
                    roster = {row["slot_id"]: row for row in csv.DictReader(source)}
                self.assertTrue(all(roster[s["slotId"]]["doctor_id"] == s["doctorId"] for s in slots))
                self.assertTrue(any(s["startsAt"].startswith("2027-01-13T00:") for s in slots))
                slot = next(s for s in slots if "emergency" not in roster[s["slotId"]]["department_slug"])
                doctor = next(d for d in doctors if d["doctorId"] == slot["doctorId"])
                department = next(d for d in departments if d["departmentId"] == doctor["departmentId"])
                transcript = ""

                async def speech(request):
                    captured.append(request.content)
                    if request.url.path == "/speech-to-text":
                        captured.append(transcript)
                        return httpx.Response(200, json={"transcript": transcript, "language_code": "en-IN"})
                    return httpx.Response(200, json={"output": [{"type": "message", "content": [
                        {"type": "output_text", "text": "Welcome."}]}]})

                async def render(client, key, text, language="en-IN"):
                    prompts.append(text)
                    return FALLBACK

                async with httpx.AsyncClient(transport=httpx.MockTransport(speech)) as voice:
                    async def say(text):
                        nonlocal transcript
                        transcript = text
                        await turn(voice, "test", "test", port, history, GREETING, booking,
                                   pin_mode=True, keypad=first)
                        return prompts[-1]

                    with patch("realtime_directory.synthesize", render):
                        await say("Hello")
                        await say("I want " + department["name"])
                        await say("earliest available")
                        self.assertIn("Say yes", await say("first"))
                        selected = booking.selected
                        self.assertIn(selected, roster)
                        self.assertEqual(await asyncio.to_thread(booking.request, "appointments"), [])
                        self.assertEqual(await say("yes"), "Your appointment is booked.")
                body = {"slotId": selected, "confirmedByPatient": True}
                retry = await asyncio.to_thread(booking.request, "appointments", body)
                rows = await asyncio.to_thread(booking.request, "appointments")
                self.assertEqual([row["appointmentId"] for row in rows], [retry["appointmentId"]])
                self.assertEqual(retry["slotId"], selected)
                self.assertEqual(retry["patientId"], "200001")
                self.assertTrue(any(b"input" in payload for payload in captured if isinstance(payload, bytes)))
                self.assertTrue(any(b"RIFF" in payload for payload in captured if isinstance(payload, bytes)))
                conflict = await client.post("/appointments", headers={**rival.booking.headers,
                    "Idempotency-Key": "stale-offer"}, json=body)
                self.assertEqual(conflict.status_code, 409)
                fresh = next(s["slotId"] for s in slots if s["slotId"] != selected and
                             "emergency" not in roster[s["slotId"]]["department_slug"])
                race = await asyncio.gather(*(client.post("/appointments", headers={
                    **call.booking.headers, "Idempotency-Key": "race"}, json={**body, "slotId": fresh})
                    for call in (first, rival)))
                self.assertEqual(sorted(r.status_code for r in race), [201, 409])
                old_headers = booking.headers.copy()
                await ws.close()
                async with asyncio.timeout(5):
                    while (await client.get("/appointments", headers=old_headers)).status_code != 403:
                        await asyncio.sleep(0.02)
                new_call = (await post("/voice/calls", {}, service)).json()
                self.assertEqual((await client.get("/appointments", headers={
                    **old_headers, "X-Swagat-Voice-Call": new_call["callId"]})).status_code, 403)
                self.assertEqual((await post("/voice/verify", {**new_call, "patientId": "200001",
                    "pin": "000000"}, service)).status_code, 401)
                verified = await post("/voice/verify", {**new_call, "patientId": "200001", "pin": pin}, service)
                self.assertEqual(verified.status_code, 200)
                portal = await post("/verification/pin", {"patientId": "200001", "pin": pin}, "")
                self.assertEqual(portal.status_code, 200)
                await enroll("200001", "1990-02-15")
                self.assertEqual((await client.get("/appointments", headers={
                    "Authorization": "Bearer " + portal.json()["accessToken"]})).status_code, 403)
                self.assertEqual((await client.get("/appointments", headers={
                    "Authorization": "Bearer " + verified.json()["accessToken"],
                    "X-Swagat-Voice-Call": new_call["callId"]})).status_code, 403)
                await asyncio.to_thread(rival.close)
                dashboard = await client.get("/staff/hospital", headers={"Authorization": "Bearer mock-supervisor"})
                self.assertEqual(dashboard.status_code, 200)
                captured.append(dashboard.text)
                case_id = await asyncio.to_thread(phone.create_mock_case, "synthetic-emergency", "emergency", port)
                cases = await client.get("/escalations", headers={"Authorization": "Bearer mock-supervisor"})
                case = next(row for row in cases.json() if row["caseId"] == case_id)
                self.assertEqual(case["priority"], "EMERGENCY")
                self.assertIn(case["departmentId"], {row["departmentId"] for row in departments})
                self.assertEqual(case["status"], "OPEN")
                assigned = await post("/escalations/" + case_id + "/assign", {"assigneeId": "NUR001"}, "mock-supervisor")
                self.assertEqual(assigned.json()["status"], "ASSIGNED")
                accepted = await client.patch("/escalations/" + case_id, json={"status": "ACCEPTED"},
                                              headers={"Authorization": "Bearer mock-triage"})
                self.assertEqual(accepted.json()["status"], "ACCEPTED")
                self.assertNotIn("transferStatus", accepted.json())
                captured.append(cases.text)
        finally:
            _, errors = await asyncio.to_thread(api.communicate, timeout=10)
        self.assertEqual(api.returncode, 0)
        self.assertFalse(pin in str([captured, prompts, history, agents[0].history, logs.getvalue(), errors]),
                         "Private digits were present in a captured output")

    async def test_new_patient_call(self):
        import httpx
        from patient_pin import PatientKeypad
        from realtime_directory import turn

        self.enterContext(patch.dict(os.environ, {"SWAGAT_SERVICE_TOKEN": "synthetic-agent",
                                                  "SWAGAT_PIN_RECEPTION_TOKEN": "synthetic-reception"}))
        port = await asyncio.to_thread(self.start_api, pin=True)
        keypad = PatientKeypad(port, "919000000009")
        history = []
        prompts = []
        transcript = ""

        async def respond(request):
            if request.url.path == "/speech-to-text":
                return httpx.Response(200, json={"transcript": transcript, "language_code": "en-IN"})
            self.assertNotIn("Mira", request.content.decode())
            self.assertNotIn("1995", request.content.decode())
            return httpx.Response(200, json={"output": [{
                "type": "function_call", "call_id": "proposal", "name": "propose_booking",
                "arguments": '{"slotId":"slot-1"}',
            }]})

        async def render(client, key, text, language="en-IN"):
            prompts.append(text)
            return FALLBACK

        async with httpx.AsyncClient(transport=httpx.MockTransport(respond)) as client:
            async def say(text):
                nonlocal transcript
                transcript = text
                await turn(client, "test", "test", port, history, GREETING, keypad.booking,
                           pin_mode=True, keypad=keypad)
                return prompts[-1]

            with patch("realtime_directory.synthesize", render):
                await say("I'm a new patient")
                await say("My name is Mira Shah")
                self.assertIn("repeat", await say("31 February 1995"))
                await say("15th March 1995")
                self.assertIn("Mira Shah", await say("female"))
                self.assertIn("start again", await say("no"))
                self.assertFalse(keypad.patient_id)
                for text in ("Mira Shah", "15 March 1995", "female"):
                    await say(text)
                self.assertIn("Your patient ID", await say("yes"))
                self.assertFalse(history)
                self.assertIsNone(keypad.booking)
                for digit in "456789#456789#":
                    prompt = await asyncio.to_thread(keypad.press, digit)
                self.assertIn("PIN is set", prompt)
                self.assertIn("Cardiology", prompt)
                self.assertIn("Which department", await say("Book an appointment"))
                self.assertIn("Which doctor", await say("I want Cardiology"))
                self.assertIn("openings", await say("earliest available"))
                self.assertIn("Which doctor", await say("General Medicine"))
                self.assertIn("Which date", await say("Ananya Vardhan"))
                self.assertIn("first available date", await say("15 January 2026"))
                self.assertIn("Which time", await say("15th January"))
                self.assertIn("nine thirty", await say("the second one"))
                self.assertIn("No appointment", await say("No"))
                self.assertIn("Which time", await say("१५ जनवरी २०३०"))
                self.assertIn("nine in the morning", await say("सुबह नौ बजे"))
                self.assertIn("say yes", await say("Could you repeat that?"))
                self.assertEqual(await say("Yes, please book it"), "Your appointment is booked.")
                self.assertIn("Cardiology", await say("What departments do you have?"))
                self.assertIn("Dr.", await say("Which doctors are in General Medicine?"))
                self.assertIn("openings", await say("What is the earliest slot?"))
                rows = await asyncio.to_thread(keypad.booking.request, "appointments")
                self.assertEqual([row["patientId"] for row in rows], [keypad.patient_id])
                self.assertNotIn("456789", str(history))
                self.assertIn("Say yes to cancel", await say("Please cancel my appointment"))
                self.assertIn("still confirmed", await say("no"))
                self.assertIn("Say yes to cancel", await say("Cancel my appointment on 15 January"))
                self.assertIn("cancelled", await say("Yes, cancel it"))
                self.assertEqual((await asyncio.to_thread(keypad.booking.request, "appointments"))[0]["status"], "CANCELLED")
                self.assertIn("identify", PatientKeypad(port, "unknown").register("register"))
                duplicate = PatientKeypad(port, "919000000009")
                for phrase in ("register", "Mira Shah", "15 March 1995", "female", "yes"):
                    reply = await asyncio.to_thread(duplicate.register, phrase)
                self.assertIn("already be registered", reply)
                self.assertFalse(duplicate.patient_id)

    async def test_patient_pin(self):
        import httpx
        from patient_pin import PatientKeypad

        self.enterContext(patch.dict(os.environ, {"SWAGAT_SERVICE_TOKEN": "synthetic-agent",
                                                  "SWAGAT_PIN_RECEPTION_TOKEN": "synthetic-reception"}))
        port = await asyncio.to_thread(self.start_api, pin=True)
        mobile = "+919000000001"
        details = {"name": "Demo Patient", "dateOfBirth": "1990-01-01", "gender": "female", "mobile": mobile}
        async with httpx.AsyncClient(base_url=f"http://127.0.0.1:{port}", trust_env=False) as client:
            path = "/internal/reception/register"
            self.assertEqual((await client.post(path, json=details)).status_code, 401)
            headers = {"Authorization": "Bearer mock-supervisor"}
            response = await client.post(path, json=details, headers=headers)
            self.assertEqual(response.status_code, 201)
            patient = response.json()["patientId"]
            self.assertEqual((await client.post(path, json=details, headers=headers)).status_code, 409)
            self.assertEqual((await client.post("/v1/verification/challenges", json={"patientId": patient})).status_code, 403)
            pin = "864207"
            async def enter(caller, digits):
                keypad = PatientKeypad(port, caller)
                for digit in digits:
                    await asyncio.to_thread(keypad.press, digit)
                return keypad.booking

            enroll = f"*{patient}#{pin}#{pin}#"
            self.assertIsNone(await enter("unknown", enroll))
            self.assertIsNone(await enter("919000000002", enroll))
            self.assertIsNone(await enter(mobile[1:], f"*{patient}#{pin}#000000#"))
            booking = await enter(mobile[1:], enroll)
            self.assertIsNotNone(booking)
            self.assertIsNone(await enter(mobile[1:], enroll))
            booking.selected = "slot-1"
            self.assertEqual(await asyncio.to_thread(booking.confirm), "Your appointment is booked.")
            returning = await enter("unknown", f"{patient}#{pin}#")
            self.assertEqual((await asyncio.to_thread(returning.request, "appointments"))[0]["patientId"], patient)
            prompts = []

            async def render(client, key, text):
                prompts.append(text)
                return FALLBACK

            with patch("realtime_directory.synthesize", render):
                await self.start(voice_keys=("test", "test"), api_port=port, demo_booking=True, patient_pin=True)
                async with connect(f"ws://{self.origin}{ROUTE}") as ws:
                    await self.begin(ws, "pin")
                    await self.media(ws, "pin")
                    for value in (patient, pin):
                        for digit in value + "#":
                            await ws.send(json.dumps({"event": "dtmf", "dtmf": {"digit": digit}}))
                        self.assertEqual(await self.media(ws, "pin"), FALLBACK)
            self.assertIn("You are verified", prompts[-1])
            self.assertNotIn(pin, " ".join(prompts))
            setup = "/internal/reception/pin-setup"
            existing = {"patientId": "100001", "mobile": "+12025550101"}
            self.assertEqual((await client.post(setup, json=existing)).status_code, 401)
            self.assertEqual((await client.post(setup, json={**existing, "mobile": mobile}, headers=headers)).status_code, 404)
            self.assertEqual((await client.post(setup, json=existing, headers=headers)).status_code, 200)
            caller = phone.normalize_caller(existing["mobile"])
            other = await enter(caller, f"*100001#{pin}#{pin}#")
            self.assertIsNotNone(other)
            other.selected = "slot-2"
            self.assertEqual(await asyncio.to_thread(other.confirm), "Your appointment is booked.")
            other_rows = await asyncio.to_thread(other.request, "appointments")
            self.assertEqual([r["patientId"] for r in other_rows], ["100001"])
            own = (await asyncio.to_thread(returning.request, "appointments"))[0]
            from realtime_directory import propose_cancellation
            prompt = await asyncio.to_thread(propose_cancellation, returning, {"doctorId": "DR001", "time": "09:00"},
                                             "Cancel my 9:00 AM appointment with Dr. Vardhan")
            self.assertIn("Say yes to cancel", prompt)
            self.assertEqual((await asyncio.to_thread(returning.request, "appointments"))[0]["status"], "CONFIRMED")
            path = "/v1/appointments/" + own["appointmentId"] + "/cancel"
            body = {"confirmedByPatient": True, "expectedSlotId": own["slotId"]}
            response = await client.post(path, json=body, headers={**other.headers, "Idempotency-Key": "cross-patient"})
            self.assertEqual(response.status_code, 404)
            response = await client.post("/v1/appointments", json={**body, "slotId": "slot-1", "patientId": patient},
                                         headers={**other.headers, "Idempotency-Key": "wrong-owner"})
            self.assertEqual(response.status_code, 400)
            self.assertEqual((await client.post(setup, json=existing, headers=headers)).status_code, 200)
            self.assertEqual((await client.get("/v1/appointments", headers=other.headers)).status_code, 403)
            self.assertIsNone(await enter(caller, f"100001#{pin}#"))
            replacement = "450819"
            recovered = await enter(caller, f"*100001#{replacement}#{replacement}#")
            self.assertIsNotNone(recovered)
            self.assertIsNone(await enter(caller, f"100001#{pin}#"))
            self.assertIsNotNone(await enter(caller, f"100001#{replacement}#"))
            self.assertEqual((await asyncio.to_thread(returning.request, "appointments"))[0]["status"], "CONFIRMED")
            response = await client.post(path, json=body, headers={**returning.headers, "Idempotency-Key": "owner"})
            self.assertEqual(response.json()["status"], "CANCELLED")
            self.assertEqual((await asyncio.to_thread(recovered.request, "appointments"))[0]["status"], "CONFIRMED")
            for expected in [401] * 5 + [429]:
                response = await client.post("/v1/verification/pin", json={"patientId": patient, "pin": "000000"})
                self.assertEqual(response.status_code, expected)

    async def test_emergency_bypasses_approval(self):
        import httpx
        from realtime_directory import turn

        self.enterContext(patch.dict(os.environ, {"SWAGAT_SERVICE_TOKEN": "synthetic-agent",
                                                  "SWAGAT_PIN_RECEPTION_TOKEN": "synthetic-reception"}))
        port = await asyncio.to_thread(self.start_api, pin=True)
        prompts = []

        async def response(request):
            self.assertEqual(request.url.path, "/speech-to-text")
            return httpx.Response(200, json={"transcript": "This is an emergency"})

        async def render(client, key, text):
            prompts.append(text)
            return FALLBACK

        async def simulated_turn(client, *args):
            async with httpx.AsyncClient(transport=httpx.MockTransport(response)) as stub:
                return await turn(stub, *args)

        # Exercise the websocket and handoff without depending on Windows speech synthesis.
        def confidence(audio):
            return 1.0 if any(audio) else 0.0

        with patch("realtime_directory.turn", simulated_turn), patch("realtime_directory.synthesize", render), \
                patch.object(phone.SileroVADAnalyzer, "voice_confidence", side_effect=confidence):
            await self.start(voice_keys=("test", "test"), api_port=port, demo_booking=True, patient_pin=True)
            async with connect(f"ws://{self.origin}{ROUTE}") as ws:
                await self.begin(ws, "urgent", "")
                await self.media(ws, "urgent")
                pcm = b"\x00\x40\x00\xc0" * 4000
                pcm += bytes(24000)
                for index in range(0, len(pcm), 320):
                    payload = base64.b64encode(pcm[index:index + 320]).decode()
                    try:
                        await ws.send(json.dumps({"event": "media", "media": {"payload": payload}}))
                    except ConnectionClosedOK:
                        break
                    await asyncio.sleep(0.02)
                await asyncio.wait_for(ws.wait_closed(), 5)
            self.assertIn("one one two", prompts[0])
            self.assertEqual((await self.get(ROUTE + "/handoff?CallSid=urgent"))[0], 200)
            self.assertEqual((await self.get(ROUTE + "/transfer-result?CallSid=urgent&DialCallStatus=no-answer"))[0], 302)
            async with httpx.AsyncClient(trust_env=False) as client:
                cases = await client.get(f"http://127.0.0.1:{port}/v1/escalations",
                                         headers={"Authorization": "Bearer mock-supervisor"})
                self.assertEqual(cases.json()[0]["priority"], "EMERGENCY")

    async def test_two_callers(self):
        from realtime_directory import VoiceDirectory, propose, propose_cancellation

        port = await asyncio.to_thread(self.start_api, True)
        callers = phone.caller_mapping("9000000001=100001,09000000002=100002")
        agents = []

        def capture(*args):
            agent = VoiceDirectory(*args)
            agents.append(agent)
            return agent

        with patch.object(phone, "VoiceDirectory", capture):
            await self.start(voice_keys=("test", "test"), api_port=port,
                             demo_booking=True, demo_callers=callers)
            for index, number in enumerate(["+919000000001", "919000000002", "9000000003", ""]):
                async with connect(f"ws://{self.origin}{ROUTE}") as ws:
                    await self.begin(ws, str(index), number)
                    await self.media(ws, str(index))
        first, second, unknown, hidden = [agent.booking for agent in agents]
        self.assertIsNone(unknown)
        self.assertIsNone(hidden)
        for patient, slot in [(first, "slot-1"), (second, "slot-2")]:
            await asyncio.to_thread(propose, patient, slot)
            self.assertEqual(await asyncio.to_thread(patient.confirm), "Your appointment is booked.")
            rows = await asyncio.to_thread(patient.request, "appointments")
            self.assertEqual([(row["patientId"], row["slotId"]) for row in rows],
                             [(patient.caller_patient_id, slot)])
        args = {"doctorId": "DR001", "time": "09:00"}
        phrase = "Cancel my 9:00 AM appointment with Dr. Vardhan"
        other = phone.DemoBooking(port, "100002")
        self.assertIn("no confirmed appointment", await asyncio.to_thread(propose_cancellation, other, args, phrase))
        self.assertEqual((await asyncio.to_thread(first.request, "appointments"))[0]["status"], "CONFIRMED")
        owner = phone.DemoBooking(port, "100001")
        self.assertIn("Cancelled", await asyncio.to_thread(propose_cancellation, owner, args, phrase))
        self.assertEqual((await asyncio.to_thread(second.request, "appointments"))[0]["status"], "CONFIRMED")

    async def test_spoken_times(self):
        from realtime_directory import lookup, speak_times

        port = await asyncio.to_thread(self.start_api)
        groups = await asyncio.to_thread(lookup, port, "availability", {
            "doctorId": "DR009", "date": "2030-01-14",
        })
        sentence = speak_times(groups[0])
        self.assertEqual(sentence.count("Dr. Farah Qureshi"), 1)
        self.assertIn("nine in the morning, nine thirty in the morning or two in the afternoon", sentence)
        from realtime_directory import spoken_time
        self.assertEqual(spoken_time("12:00"), "noon")
        self.assertEqual(spoken_time("14:30"), "two thirty in the afternoon")
        self.assertNotIn("slot-", sentence)

    async def test_account_staff_request(self):
        import httpx
        from realtime_directory import converse

        booking = phone.DemoBooking(4100, "100001", account=phone.AccountBooking("https://example.test", "test"))
        booking.selected = "unconfirmed-slot"
        events = []

        async def notify(priority):
            events.append(priority)
            return True

        def model(request):
            body = json.loads(request.content)
            self.assertIn("request_staff", [tool["name"] for tool in body["tools"]])
            return httpx.Response(200, json={"output": [{"type": "function_call", "name": "request_staff",
                "call_id": "staff", "arguments": '{"priority":"urgent"}'}]})

        async with httpx.AsyncClient(transport=httpx.MockTransport(model)) as client:
            history = [{"role": "user", "content": "I need someone to help me right away."}]
            reply = await converse(client, "test", 4100, history, booking, request_help=notify)
            self.assertEqual(events, ["urgent"])
            self.assertIsNone(booking.selected)
            self.assertIn("notified reception", reply)
            reply = await converse(client, "test", 4100, history[:1], booking)
            self.assertIn("could not reach reception", reply)

    def test_account_scan_confirmation(self):
        from realtime_directory import account_scan, account_decision

        booking = phone.DemoBooking(4100, "100001", account=phone.AccountBooking("https://example.test", "test"))
        booking.verify = lambda: None
        order = {"orderId": "order-1", "scan": None}
        option = {"scan": {"slotId": "scan-1", "startsAt": "2030-01-15T09:00:00+05:30"},
                  "review": {"slotId": "review-1", "startsAt": "2030-01-15T12:00:00+05:30"},
                  "expectedReadyAt": "2030-01-15T11:30:00+05:30"}
        writes = []

        def request(path, body=None):
            if body:
                writes.append((path, body))
                return {"scan": {"status": "CONFIRMED"}, "review": {"status": "CONFIRMED"}}
            return {"diagnostic-orders": [order], "diagnostic-orders/order-1/visit-options": [option],
                    "appointments": []}[path]

        booking.request = request
        args = {"action": "book", "date": "2030-01-15", "time": "09:00"}
        self.assertIn("Shall I book both?", account_scan(booking, args))
        account_decision(booking, "decline")
        self.assertFalse(writes)
        account_scan(booking, args)
        self.assertIn("booked", account_decision(booking, "confirm"))
        self.assertEqual(len(writes), 1)
        self.assertEqual(writes[0][0], "diagnostic-orders/order-1/book")
        self.assertEqual(writes[0][1]["reviewSlotId"], "review-1")
        self.assertEqual(writes[0][1]["scanSlotId"], "scan-1")
        order["scan"] = {"appointmentId": "scan-appointment", "status": "CONFIRMED"}
        self.assertIn("already confirmed", account_scan(booking, args))
        self.assertIsNone(booking.diagnostic)

    async def test_stream_buffers_partial_audio(self):
        import httpx
        from realtime_directory import stream_speech

        class Chunks(httpx.AsyncByteStream):
            async def __aiter__(self):
                yield b"a" * 1701
                yield b"b" * 3099
                yield b"b" * 4801
                yield b"c" * 2001

        def response(request):
            return httpx.Response(200, headers={"content-type": "audio/pcm"}, stream=Chunks())

        self.enterContext(patch.dict(os.environ, {"SWAGAT_LOW_LATENCY": "0"}))
        packets = []

        async def push(data):
            packets.append(data)

        async with httpx.AsyncClient(transport=httpx.MockTransport(response)) as client:
            await stream_speech(client, "test", "Welcome", "en-IN", push)
            original = b"".join(packets)
            self.assertEqual(len(packets[0]), 9600)
            packets.clear()
            with patch.dict(os.environ, {"SWAGAT_LOW_LATENCY": "1"}):
                await stream_speech(client, "test", "Welcome", "en-IN", push)
            self.assertEqual(len(packets[0]), 4800)
            self.assertEqual(b"".join(packets), original)
        self.assertEqual(b"".join(packets), b"a" * 1701 + b"b" * 7900 + b"c" * 2001 + bytes(1198))

    async def test_account_cancellation_across_turns(self):
        import httpx
        from realtime_directory import converse

        booking = phone.DemoBooking(4100, "100001", account=phone.AccountBooking("https://example.test", "test"))
        rows = [
            {"appointmentId": f"visit-{day}", "patientId": "100001", "kind": "CONSULTATION",
             "status": "CONFIRMED", "slotId": f"slot-{day}",
             "slot": {"doctorId": "DOC-001", "startsAt": f"2030-01-{day}T09:00:00+05:30"}}
            for day in (15, 16)
        ]
        writes = []

        def request(path, body=None):
            if body:
                writes.append((path, body))
                return {"status": "CANCELLED", "appointmentId": "visit-16"}
            return {"appointments": rows,
                    "directory/doctors": [{"doctorId": "DOC-001", "name": "Dr. Sharma", "departmentId": "general"}],
                    "directory/departments": [{"departmentId": "general", "name": "General Medicine"}]}[path]

        booking.request = request
        booking.verify = lambda: None
        history = []
        decisions = iter([("my_consultations", {}), ("propose_cancellation", {"choice": 2}),
                          ("decide_proposal", {"decision": "unclear"}), ("decide_proposal", {"decision": "confirm"})])

        def model(request):
            body = json.loads(request.content)
            if body["input"][-1].get("type") == "function_call_output":
                choices = json.loads(body["input"][-1]["output"])
                self.assertEqual(len(choices), 2)
                self.assertNotIn("patientId", choices[0])
                return httpx.Response(200, json={"output": [{"type": "message", "content": [
                    {"type": "output_text", "text": "Which date?"}]}]})
            name, args = next(decisions)
            self.assertIn(name, [tool["name"] for tool in body["tools"]])
            return httpx.Response(200, json={"output": [{"type": "function_call", "name": name,
                "call_id": str(len(body["input"])), "arguments": json.dumps(args)}]})

        async with httpx.AsyncClient(transport=httpx.MockTransport(model)) as client:
            async def say(text):
                history.append({"role": "user", "content": text})
                return await converse(client, "test", 4100, history, booking)

            self.assertEqual(await say("I can't make my visit with Dr. Sharma. Can you take it off my schedule?"),
                             "Which date?")
            self.assertIn("16 January", await say("The one on the sixteenth."))
            await say("I'm not sure yet.")
            self.assertFalse(writes)
            self.assertIn("cancelled", await say("Yes, cancel it."))
            self.assertEqual(len(writes), 1)
            self.assertEqual(writes[0][0], "appointments/visit-16/cancel")
            self.assertEqual(writes[0][1]["expectedSlotId"], "slot-16")

    async def test_account_booking_requires_consent_and_matching_patient(self):
        import httpx
        from realtime_directory import converse

        account = phone.AccountBooking("https://example.test", "demo-password")
        booking = phone.DemoBooking(4100, "100001", account=account)
        self.assertNotIn(account.password, repr(account))
        writes = []
        slot = {"slotId": "slot-1", "doctorId": "DOC-001", "startsAt": "2030-01-15T09:00:00+05:30"}
        public = {
            "slots": [slot],
            "directory/doctors": [{"doctorId": "DOC-001", "departmentId": "general", "name": "Dr. Sharma"}],
            "directory/departments": [{"departmentId": "general", "name": "General Medicine"}],
        }

        def send(url, body):
            if url.endswith("/auth/login"):
                self.assertEqual(body, {"role": "patient", "patientId": "100001", "password": account.password})
                booking.cookies = {"session": "demo"}
                return {"user": {"role": "patient", "patientId": "100001"}, "csrfToken": "demo-csrf"}
            if url.endswith("/appointments"):
                self.assertEqual(booking.headers["X-CSRF-Token"], "demo-csrf")
                self.assertTrue(booking.headers["Idempotency-Key"])
                writes.append(body)
                return {"status": "CONFIRMED", "slotId": "slot-1", "patientId": "100001"}
            return public[url.removeprefix(account.origin + "/patient-api/")]

        booking.send = send
        actions = iter([("propose_booking", {"slotId": "slot-1"}),
                        ("decide_proposal", {"decision": "confirm"}),
                        ("decide_proposal", {"decision": "confirm"})])

        def model(request):
            name, args = next(actions)
            self.assertNotIn(account.password, request.content.decode())
            return httpx.Response(200, json={"output": [{"type": "function_call", "name": name,
                "call_id": "demo", "arguments": json.dumps(args)}]})

        history = []
        async with httpx.AsyncClient(transport=httpx.MockTransport(model)) as client:
            async def say(text):
                history.append({"role": "user", "content": text})
                return await converse(client, "test", 4100, history, booking)

            self.assertIn("Dr. Sharma", await say("I'd like the nine o'clock slot."))
            self.assertIn("not made", await say("Yes, but change it to tomorrow."))
            self.assertEqual(writes, [])
            self.assertIn("booked", await say("Yes, book it."))
            self.assertEqual(writes, [{"slotId": "slot-1", "confirmedByPatient": True}])
            self.assertIsNone(booking.selected)

    async def test_account_low_latency_openers(self):
        import httpx
        from realtime_directory import booking_opener, turn

        booking = phone.DemoBooking(4100, "100001", account=phone.AccountBooking("https://example.test", "test"))
        openers = {"en-IN": GREETING, "hi-IN": FALLBACK, "hinglish": bytes(1600)}
        for text, name in [("I want to book an appointment.", "en-IN"), ("मुझे डॉक्टर से मिलना है।", "hi-IN"),
                           ("मुझे डॉक्टर का अपॉइंटमेंट बुक करना है।", "hinglish")]:
            def response(request):
                self.assertEqual(request.url.path, "/speech-to-text")
                return httpx.Response(200, json={"transcript": text})
            history = []
            async with httpx.AsyncClient(transport=httpx.MockTransport(response)) as client:
                audio = await turn(client, "test", "test", 4100, history, GREETING, booking, openers=openers)
                self.assertEqual(audio, openers[name])
                self.assertEqual([item["role"] for item in history], ["user", "assistant"])
        for text in ("Book an appointment for Friday", "I need a nurse", "मुझे डॉक्टर से मिलना है कल"):
            self.assertIsNone(booking_opener(text))

    async def test_voice_quota_ends_call_once(self):
        import httpx
        from unittest.mock import AsyncMock
        from pipecat.frames.frames import VADUserStartedSpeakingFrame
        from pipecat.processors.frame_processor import FrameDirection

        account = phone.AccountBooking("https://example.test", "test")
        agent = phone.VoiceDirectory("test", "test", 4100, True, patient_id="100001", account=account)
        self.addAsyncCleanup(agent.client.aclose)
        agent.finish_call = AsyncMock()
        agent.push_frame = AsyncMock()
        request = httpx.Request("POST", "https://api.sarvam.ai/speech-to-text")
        failure = httpx.HTTPStatusError("quota", request=request, response=httpx.Response(402, request=request))
        with patch("realtime_directory.turn", side_effect=failure), patch("realtime_directory.speak", return_value=GREETING) as speak:
            await agent.answer(GREETING)
            await agent.process_frame(VADUserStartedSpeakingFrame(), FrameDirection.DOWNSTREAM)
            self.assertFalse(agent.speaking)
            self.assertIn("voice service", speak.call_args.args[0])
            agent.push_frame.assert_awaited_once()
            agent.finish_call.assert_awaited_once()

    async def test_account_hold_until_nurse_accepts(self):
        from unittest.mock import Mock

        portal = Mock(spec=phone.PhoneHandoff)
        portal.origin = "https://example.test"
        portal.create_case.return_value = "case-1"
        portal.accepted.return_value = False

        async def ask(agent):
            self.assertTrue(await agent.request_help("routine"))

        with patch.object(phone.VoiceDirectory, "prepare_account", ask):
            await self.start(voice_keys=("test", "test"), demo_booking=True,
                             demo_callers=phone.caller_mapping("9000000001=100001"),
                             account_booking=phone.AccountBooking(portal.origin, "test"),
                             phone_handoff=portal, hold_message=FALLBACK, hold_music=GREETING)
            async with connect("ws://" + self.origin + ROUTE) as ws:
                await self.begin(ws, "demo")
                self.assertEqual(await self.media(ws, "demo"), GREETING)
                self.assertEqual((await self.get(ROUTE + "/handoff?CallSid=demo"))[0], 302)
                hold = json.loads(await asyncio.wait_for(ws.recv(), 8))
                self.assertEqual(base64.b64decode(hold["media"]["payload"]), GREETING)
                self.assertEqual(await self.media(ws, "demo"), FALLBACK)
                portal.accepted.return_value = True
                await asyncio.wait_for(ws.wait_closed(), 5)
            self.assertEqual((await self.get(ROUTE + "/handoff?CallSid=demo"))[0], 200)
            await self.get(ROUTE + "/transfer-result?CallSid=demo&DialCallStatus=no-answer")
            portal.missed.assert_called_once_with("demo")

    async def test_sarvam_directory(self):
        import httpx
        import io
        from realtime_directory import turn

        port = await asyncio.to_thread(self.start_api, callers=True)
        buffer = io.BytesIO()
        with wave.open(buffer, "wb") as audio:
            audio.setparams((1, 2, 8000, 0, "NONE", ""))
            audio.writeframes(FALLBACK)

        async def respond(request):
            if request.url.path == "/speech-to-text":
                self.assertIn(b"RIFF", request.content)
                return httpx.Response(200, json={"transcript": "Where is Cardiology?", "language_code": "en-IN"})
            body = json.loads(request.content)
            if request.url.path == "/text-to-speech":
                self.assertEqual(body["text"], "Heart Centre, Floor 2")
                return httpx.Response(200, json={"audios": [base64.b64encode(buffer.getvalue()).decode()]})
            self.assertEqual(body["model"], "gpt-4.1-mini")
            if body["input"][-1].get("type") != "function_call_output":
                return httpx.Response(200, json={"output": [{
                    "type": "function_call", "call_id": "one", "name": "directory",
                    "arguments": '{"departmentId":"cardiology"}',
                }]})
            result = json.loads(body["input"][-1]["output"])
            self.assertEqual(len(result["doctors"]), 5)
            return httpx.Response(200, json={"output": [{"type": "message", "content": [
                {"type": "output_text", "text": result["departments"][0]["location"]},
            ]}]})

        async with httpx.AsyncClient(transport=httpx.MockTransport(respond)) as client:
            history = []
            for _ in range(2):
                self.assertEqual(await turn(client, "test", "test", port, history, GREETING), FALLBACK)
            self.assertEqual(len(history), 8)
        booking = phone.DemoBooking(port, "100001")
        spoken = []
        phrases = iter(["Book the first slot", "No", "Book the first slot", "Yes", "Yes"])

        async def book_response(request):
            if request.url.path == "/speech-to-text":
                return httpx.Response(200, json={"transcript": next(phrases), "language_code": "en-IN"})
            body = json.loads(request.content)
            if request.url.path == "/text-to-speech":
                spoken.append(body["text"])
                return httpx.Response(200, json={"audios": [base64.b64encode(buffer.getvalue()).decode()]})
            self.assertIn("propose_booking", [t["name"] for t in body["tools"]])
            return httpx.Response(200, json={"output": [{
                "type": "function_call", "call_id": "proposal", "name": "propose_booking",
                "arguments": '{"slotId":"slot-1"}',
            }]})

        async with httpx.AsyncClient(transport=httpx.MockTransport(book_response)) as client:
            history = []
            for _ in range(5):
                await turn(client, "test", "test", port, history, GREETING, booking)
        self.assertIn("nine in the morning", spoken[0])
        self.assertIn("No appointment was booked", spoken[1])
        self.assertEqual(spoken[-2:], ["Your appointment is booked."] * 2)
        records = await asyncio.to_thread(booking.request, "appointments")
        self.assertEqual([r["slotId"] for r in records if r["slotId"] == "slot-1"], ["slot-1"])
        cancellation = phone.DemoBooking(port, "100001")
        phrases = iter(["Don't cancel my 9:00 AM appointment with Dr. Vardhan",
                        "Cancel my 9:00 AM appointment with Dr. Vardhan", "Yes"])

        async def cancel_response(request):
            if request.url.path != "/v1/responses":
                return await book_response(request)
            return httpx.Response(200, json={"output": [{
                "type": "function_call", "call_id": "cancel", "name": "propose_cancellation",
                "arguments": '{"doctorId":"DR001","time":"09:00"}',
            }]})

        async with httpx.AsyncClient(transport=httpx.MockTransport(cancel_response)) as client:
            history = []
            for index in range(3):
                await turn(client, "test", "test", port, history, GREETING, cancellation)
                rows = await asyncio.to_thread(cancellation.request, "appointments")
                self.assertEqual(next(r["status"] for r in rows if r["slotId"] == "slot-1"),
                                 "CONFIRMED" if index == 0 else "CANCELLED")
        self.assertIn("Cancelled your appointment with Dr. Ananya Vardhan", spoken[-1])
        phrases = iter(["Can I speak to a nurse?"])
        request_help = unittest.mock.AsyncMock(return_value=True)
        async with httpx.AsyncClient(transport=httpx.MockTransport(book_response)) as client:
            await turn(client, "test", "test", port, [], GREETING, booking, request_help)
        request_help.assert_awaited_once_with("i need a person")
        self.assertIn("stay on the line", spoken[-1])
        async with asyncio.timeout(5):
            await self.start(voice_keys=("test", "test"), api_port=port, demo_booking=True)
            async with connect(f"ws://{self.origin}{ROUTE}") as ws:
                await self.begin(ws, "directory")
                self.assertEqual(await self.media(ws, "directory"), GREETING)

    async def test_booking_over_exotel(self):
        port = await asyncio.to_thread(self.start_api, callers=True)
        phrases = iter(["book an appointment", "first", "no", "second", "yes", "yes"])
        prompts = []

        def render(prompt):
            prompts.append(prompt)
            return FALLBACK

        with patch.object(phone, "KaldiRecognizer") as recognizer, patch.object(phone, "speak", render):
            recognizer.return_value.AcceptWaveform.return_value = True
            recognizer.return_value.Result.side_effect = lambda: json.dumps({"text": next(phrases)})
            await self.start(model=object(), demo_booking=True, api_port=port,
                             demo_callers={phone.normalize_caller("+919000000001"): "100001"})
            async with connect(f"ws://{self.origin}{ROUTE}") as ws:
                await self.begin(ws, "booking")
                await self.media(ws, "booking")
                payload = base64.b64encode(bytes(1600)).decode()
                for _ in range(5):
                    await ws.send(json.dumps({"event": "media", "media": {"payload": payload}}))
                    self.assertEqual(await self.media(ws, "booking"), FALLBACK)
                await ws.send(json.dumps({"event": "media", "media": {"payload": payload}}))
                await asyncio.sleep(0.2)
        self.assertIn("09:30", prompts[3])
        self.assertEqual(prompts[-1], "Your appointment is booked.")
        patient = phone.DemoBooking(port, "100001")
        patient.respond("appointment")
        records = patient.request("appointments")
        self.assertEqual([record["slotId"] for record in records], ["slot-2"])
        other = phone.DemoBooking(port, "100001")
        other.respond("appointment")
        patient.respond("first")
        other.respond("first")
        patient.respond("yes")
        self.assertIn("no longer available", other.respond("yes"))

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
