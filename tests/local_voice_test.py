"""Credential-free local microphone harness tests using a simulated browser."""
# /// script
# requires-python = ">=3.11"
# dependencies = ["fastapi", "httpx", "uvicorn", "websockets>=14"]
# ///
import base64
import asyncio
import struct
from contextlib import asynccontextmanager
from datetime import date, datetime
import sys
from pathlib import Path
import unittest
from unittest.mock import patch
from fastapi.testclient import TestClient

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / 'apps' / 'phone-agent'))
from local_voice import create_app, safe_error, diagnostic_transcript, local_calendar_date, local_date_reply, HOSPITAL_TIME, named_availability_reply
from browser_speech import BrowserSpeech
from openai_voice import OpenAIConversation, OpenAIConversationError, OpenAISpeech
from conversation import ApiError, Conversation
from hospital_questions import HospitalQuestions
from unittest.mock import AsyncMock
from types import SimpleNamespace
import json
from grounded_answers import GroundedAnswers
from conversation_test import FakeApi, ScriptedModel
from local_voice import previous_appointment, same_call_booking_detail

PCM = b'\x01\x00' * 80


class OpenAIBrowserSpeechTests(unittest.IsolatedAsyncioTestCase):
    async def test_plays_first_audio_before_the_rest_and_keeps_split_samples(self):
        remaining_audio = asyncio.Event()
        pcm = struct.pack('<6h', 3, 6, 9, -12, -6, -3)

        async def chunks():
            yield pcm[:7]
            await remaining_audio.wait()
            yield pcm[7:]

        @asynccontextmanager
        async def stream(**options):
            self.assertEqual(options['response_format'], 'pcm')
            yield SimpleNamespace(iter_bytes=chunks)

        speech = OpenAISpeech(SimpleNamespace(audio=SimpleNamespace(speech=SimpleNamespace(
            with_streaming_response=SimpleNamespace(create=stream),
        ))), 'test-stt', 'test-tts', 'alloy')
        browser = BrowserSpeech(SimpleNamespace(synthesis=speech))
        self.assertTrue(browser.streaming_tts)
        reply = browser.synthesize('Hello', 'en')
        try:
            first = await asyncio.wait_for(anext(reply), 1)
            self.assertEqual(first, struct.pack('<h', 6))
            remaining_audio.set()
            self.assertEqual([part async for part in reply], [struct.pack('<h', -7)])
        finally:
            await reply.aclose()


class BookingContextTests(unittest.TestCase):
    def test_public_directory_followups_keep_scope_and_leave_booking_alone(self):
        class Directory(FakeApi):
            async def request(self, path, **kwargs):
                if path == '/directory/departments':
                    return [{'departmentId':'cardiology', 'name':'Cardiology'},
                            {'departmentId':'radiology', 'name':'Radiology'}]
                if path == '/directory/locations':
                    return [{'departmentId':'radiology', 'name':'Radiology', 'floor':'First Floor', 'wing':'South Wing'}]
                if path == '/directory/doctors?departmentId=cardiology':
                    return [{'doctorId':'D1', 'departmentId':'cardiology', 'name':'Dr. Priya Nair'},
                            {'doctorId':'D2', 'departmentId':'cardiology', 'name':'Dr. Rohan Kulkarni'}]
                if path == '/directory/doctors?departmentId=radiology':
                    return [{'doctorId':'R1', 'departmentId':'radiology', 'name':'Dr. Rajeshwar Bhat'}]
                return await super().request(path, **kwargs)

        api, model = Directory(), ScriptedModel()
        speech = ScriptedSpeech(model)
        speech.turns = iter([
            ('book', {'action':'book'}), ('100001', {}),
            ('How many doctors are in Cardiology?', {'action':'clarify'}),
            ('और उनके नाम?', {'action':'clarify'}),
            ('And Radiology?', {'action':'clarify'}),
            ('Where is Radiology?', {'action':'clarify'}),
            ('And which wing?', {'action':'clarify'}),
            ('Booking kaise karun?', {'action':'clarify'}),
        ])
        app = create_app(model, speech, api)
        with (TestClient(app) as client,
              client.websocket_connect('/conversation', headers={'origin':'http://127.0.0.1:5003'}) as ws):
            ws.receive_json()
            replies = []
            for _ in range(8):
                ws.send_bytes(PCM)
                self.assertEqual(ws.receive_json()['type'], 'transcript')
                replies.append(receive_turn(ws))
        self.assertIn('2 doctors', replies[2]['text'])
        self.assertIn('Dr. Priya Nair, Dr. Rohan Kulkarni', replies[3]['text'])
        self.assertIn('Dr. Rajeshwar Bhat', replies[4]['text'])
        self.assertIn('First Floor, South Wing', replies[6]['text'])
        self.assertIn('private PIN', replies[7]['text'])
        self.assertEqual(replies[7]['state'], 'doctor')
        self.assertFalse(any(path == '/appointments' for path, _ in api.calls))

    def test_model_can_request_verified_recall_without_receiving_the_record(self):
        from local_voice import BrowserQuestions, LocalDateModel

        async def check():
            choice = SimpleNamespace(function=SimpleNamespace(arguments=json.dumps(
                {'action': 'recall_doctor', 'language': 'en'})))
            create = AsyncMock(return_value=SimpleNamespace(choices=[
                SimpleNamespace(message=SimpleNamespace(tool_calls=[choice]))]))
            client = SimpleNamespace(chat=SimpleNamespace(completions=SimpleNamespace(create=create)))
            questions = BrowserQuestions(None)
            questions.focus = 'appointment_history'
            model = LocalDateModel(OpenAIConversation(client, 'fake'), questions)
            model.recent_turns.append({'caller': 'earlier question', 'assistant': 'public reply'})
            api = FakeApi()
            api.request = AsyncMock(side_effect=[[{'slot': api.slots[0], 'status': 'CONFIRMED'}], api.doctors])
            call = Conversation(api, model, 'test', AsyncMock(), questions=questions)
            model.conversation = call
            call.state, call.token, call.voice_call = 'done', 'secret-token', 'private-call'
            call.last_confirmed_slot_ids = ('S1',)
            self.assertEqual(await call.handle('Whom should I meet then?'), 'Dr. Test.')
            args = create.await_args.kwargs
            self.assertIn('recall_doctor', str(args['tools']))
            self.assertNotIn('earlier question', args['messages'][0]['content'])
            context = json.loads(args['messages'][1]['content'])['context']
            self.assertTrue(context['confirmed_this_call'])
            self.assertEqual(context['focus'], 'appointment_history')
            for secret in ('secret-token', 'private-call', 'Dr. Test', 'S1'):
                self.assertNotIn(secret, str(args))
        asyncio.run(check())

    def test_verified_booking_memory_across_topics_and_new_proposal(self):
        class Records(FakeApi):
            def __init__(self):
                super().__init__()
                self.writes = []
                self.reads = 0

            async def request(self, path, **kwargs):
                if path == '/appointments':
                    assert kwargs['token'] == 'secret-token' and kwargs['voice_call'] == 'fake-context'
                    if 'body' in kwargs:
                        self.writes.append(kwargs['body']['slotId'])
                    else:
                        self.reads += 1
                        return [{'status': 'CONFIRMED', 'slot': slot} for slot in self.slots]
                return await super().request(path, **kwargs)

        api, model = Records(), ScriptedModel()
        speech = ScriptedSpeech(model)
        with TestClient(create_app(model, speech, api)) as client:
            with client.websocket_connect('/conversation', headers={'origin': 'http://127.0.0.1:5003'}) as ws:
                ws.receive_json()
                def turn(text, action='clarify', **fields):
                    speech.turns = iter([(text, dict(action=action, **fields))])
                    ws.send_bytes(PCM)
                    self.assertEqual(ws.receive_json()['type'], 'transcript')
                    result = receive_turn(ws)
                    self.assertEqual(result['type'], 'reply', result)
                    ws.send_json({'type': 'played', 'generation': result['generation']})
                    return result['text']

                turn('book', 'book')
                turn('100001')
                turn('Doctor Test', 'doctor', doctorId='D1')
                turn('earliest')
                turn('first')
                turn('yes')
                self.assertEqual(api.writes, ['S1'])
                self.assertEqual(turn('मेरी appointment किस doctor के लिए book हुई है?', 'info_doctors'), 'Dr. Test.')
                self.assertEqual(turn('और कितने बजे?'), '09:00 AM IST.')
                self.assertEqual(turn('And date please?'), '15 January 2030.')
                turn('How many doctors in General Medicine?', 'info_count')
                reads = api.reads
                turn('What time?', 'info_hours')
                self.assertEqual(api.reads, reads)
                self.assertEqual(turn('Who was I supposed to meet again?', 'recall_doctor'), 'Dr. Test.')
                turn('Book another appointment', 'book')
                turn('Doctor Test', 'doctor', doctorId='D1')
                public = turn('Which departments do you have?', 'info_departments')
                self.assertEqual(turn('Say that again'), public)
                self.assertIn('Dr. Test', turn('Where were we?'))
                turn('earliest')
                self.assertIn('9:30', turn('second'))
                self.assertEqual(turn('What time was my appointment booked for?'), '09:00 AM IST.')
                turn('yes', 'confirm')
                self.assertEqual(api.writes, ['S1'])
            with client.websocket_connect('/conversation', headers={'origin': 'http://127.0.0.1:5003'}) as ws:
                ws.receive_json()
                reads = api.reads
                self.assertIn('patient ID', turn('Who am I meeting?', 'recall_doctor'))
                self.assertEqual(api.reads, reads)
                self.assertEqual(turn('100001'), 'Dr. Test.')
                self.assertEqual(turn('And time?'), '09:00 AM IST.')
                self.assertIn('previous call booking', turn('Repeat'))

    def test_same_time_tomorrow_keeps_the_doctor_and_requires_new_confirmation(self):
        api, model = FakeApi(), ScriptedModel()
        api.slots.append({'slotId': 'T1', 'doctorId': 'D1', 'startsAt': '2030-01-15T09:00:00+05:30'})
        api.slots[0] = {**api.slots[0], 'startsAt': '2030-01-14T09:00:00+05:30'}
        speech = ScriptedSpeech(model)
        speech.turns = iter([
            ('book', {'action': 'book'}), ('100001', {}),
            ('Doctor Test', {'action': 'doctor', 'doctorId': 'D1'}),
            *[(line, {'action': 'clarify'}) for line in ('Today', 'First slot', 'Same time tomorrow')],
        ])
        app = create_app(model, speech, api, clock=lambda: datetime(2030, 1, 14, tzinfo=HOSPITAL_TIME))
        with TestClient(app) as client:
            with client.websocket_connect('/conversation', headers={'origin': 'http://127.0.0.1:5003'}) as ws:
                ws.receive_json()
                for _ in range(6):
                    ws.send_bytes(PCM)
                    ws.receive_json()
                    result = receive_turn(ws)
        self.assertEqual(result['state'], 'confirm')
        self.assertIn('Dr. Test, 15 January 2030, 9:00 AM', result['text'])
        self.assertFalse(any(path == '/appointments' for path, _ in api.calls))

    def test_same_call_booking_takes_precedence_over_later_scheduled_record(self):
        async def check():
            api = FakeApi()
            async def request(path, **kwargs):
                if path == '/appointments':
                    self.assertEqual(kwargs, {'token': 'verified', 'voice_call': 'call-context'})
                    return [{'status': 'CONFIRMED', 'slot': slot} for slot in api.slots]
                return await FakeApi.request(api, path, **kwargs)
            api.request = request
            call = Conversation(api, ScriptedModel(), 'test', AsyncMock())
            call.token, call.voice_call = 'verified', 'call-context'
            call.last_confirmed_slot_ids = (api.slots[0]['slotId'],)
            reply = await previous_appointment(call, api)
            self.assertIn('You booked on this call', reply)
            self.assertIn('09:00 AM', reply)
            self.assertNotIn('09:30 AM', reply)
            detail = same_call_booking_detail('What time again?')
            self.assertEqual(await previous_appointment(call, api, detail=detail), '09:00 AM IST.')
            self.assertEqual(same_call_booking_detail('कितने बजे?'), 'time')
            self.assertEqual(same_call_booking_detail('Which doctor was that?'), 'doctor')
            self.assertEqual(same_call_booking_detail('For which doctor I have booked?'), 'doctor')
            self.assertEqual(same_call_booking_detail('भूल गया फिर से। मेरे appointment किस doctor से हुई है?'), 'doctor')
            self.assertEqual(same_call_booking_detail('मेरी appointment किस doctor के लिए book हुई है?'), 'doctor')
            self.assertEqual(same_call_booking_detail('मेरी अपॉइंटमेंट किस तारीख की है?'), 'date')
            self.assertIsNone(same_call_booking_detail('What time does reception open?'))
            self.assertIsNone(same_call_booking_detail('Which doctor should I book an appointment with?'))
            self.assertIsNone(same_call_booking_detail('Can you book my appointment with Dr Test?'))
            call.last_confirmed_slot_ids = ('missing',)
            self.assertIn('couldn’t verify', await previous_appointment(call, api, detail='time'))
        asyncio.run(check())

    def test_short_handoff_acknowledges_an_open_case(self):
        class QueueApi(FakeApi):
            async def request(self, path, **kwargs):
                if path == '/escalations':
                    self.calls.append((path, kwargs))
                    return {'status': 'OPEN'}
                return await super().request(path, **kwargs)

        for action, phrase, priority, expected in [
            ('staff', 'Speak to staff', 'ROUTINE', 'Of course. I’ve asked our staff to help.'),
            ('urgent', 'Emergency', 'EMERGENCY', 'I’ve asked our staff to help right away.'),
        ]:
            with self.subTest(action=action):
                api, model = QueueApi(), ScriptedModel()
                speech = ScriptedSpeech(model)
                speech.turns = iter([(phrase, {'action': action})])
                with TestClient(create_app(model, speech, api)) as client:
                    with client.websocket_connect('/conversation', headers={'origin': 'http://127.0.0.1:5003'}) as ws:
                        ws.receive_json()
                        ws.send_bytes(PCM)
                        ws.receive_json()
                        response = receive_turn(ws)
                self.assertEqual(response['text'], expected)
                self.assertEqual(response['state'], 'handoff')
                self.assertEqual([args['body']['priority'] for path, args in api.calls
                                  if path == '/escalations'], [priority])
                request = next(args['body'] for path, args in api.calls if path == '/escalations')
                self.assertTrue(request['browserStartedAt'])
                self.assertEqual([args['body']['callId'] for path, args in api.calls
                                  if path == '/escalations/browser-call-ended'], [request['callId']])

    def test_named_doctor_availability_checks_exact_time_and_weekday(self):
        async def check():
            api = FakeApi()
            api.doctors = [{'doctorId': 'D1', 'name': 'Dr. Ananya Sharma', 'departmentId': 'general'}]
            call = Conversation(api, ScriptedModel(), 'test', AsyncMock(), questions=HospitalQuestions())
            call.state, call.selected_date = 'slots', '2030-01-15'
            today = date(2030, 1, 14)
            unavailable = await named_availability_reply('Dr. Ananya सुबह 10:00 बजे हैं क्या?', call, api, today)
            self.assertIn('10:00 IST', unavailable)
            self.assertIn('कोई समय उपलब्ध नहीं', unavailable)
            available = await named_availability_reply('Dr. Ananya मंगलवार को है क्या?', call, api, today)
            self.assertIn('Dr. Ananya Sharma', available)
            self.assertIn('09:00', available)
            followup = await named_availability_reply('What about 9?', call, api, today)
            self.assertIn('Dr. Ananya Sharma', followup)
            self.assertIn('09:00', followup)
            afternoon = await named_availability_reply('What about in the afternoon?', call, api, today)
            self.assertIn('कोई समय उपलब्ध नहीं', afternoon)
            self.assertEqual(call.state, 'slots')
        asyncio.run(check())

    def test_weekday_time_and_booking_date_keep_the_selected_doctor(self):
        for requests in [
            ['मंगलवार सुबह 9:00 बजे।'],
            ['Next Tuesday.', '9 AM'],
            ['Tomorrow.', 'nine'],
            ['Tuesday.', 'पहला'],
            ['14 January 2030.', 'नहीं, 15 January, 2030.', 'पहला'],
            ['15 January 2030.', 'पहला', 'नहीं, 9:30 AM.'],
            ['परसों की।', '9 AM'],
            ['Dr. Test at 9 AM.', 'Next Tuesday.'],
            ['Can you book my appointment at 9:00?', 'No no, can you book on 15th January, 2030?'],
        ]:
            with self.subTest(requests=requests):
                api, model = FakeApi(), ScriptedModel()
                speech = ScriptedSpeech(model)
                speech.turns = iter([
                    ('book', {'action': 'book'}), ('100001', {}),
                    ('Doctor Test', {'action': 'doctor', 'doctorId': 'D1'}),
                    *((request, {'action': 'clarify'}) for request in requests),
                ])
                today = 13 if requests[0] == 'परसों की।' else 14
                app = create_app(model, speech, api, clock=lambda: datetime(2030, 1, today, tzinfo=HOSPITAL_TIME))
                with TestClient(app) as client, client.websocket_connect('/conversation', headers={
                    'origin': 'http://127.0.0.1:5003',
                }) as ws:
                    ws.receive_json()
                    for _ in range(3 + len(requests)):
                        ws.send_bytes(PCM)
                        ws.receive_json()
                        result = receive_turn(ws)
                self.assertEqual(result['state'], 'confirm')
                self.assertIn('Dr. Test', result['text'])
                self.assertIn('9:30 AM' if '9:30' in requests[-1] else '9:00 AM', result['text'])
                self.assertFalse(any(path == '/appointments' for path, _ in api.calls))


class ScriptedSpeech:
    def __init__(self, model):
        self.model = model
        self.turns = iter([
            ('book', {'action': 'book'}), ('100001', {}),
            ('doctor', {'action': 'doctor', 'doctorId': 'D1', 'language': 'hi'}), ('earliest', {'action': 'date', 'date': 'earliest'}),
            ('first', {'action': 'slot', 'slotId': 'S1', 'language': 'hinglish'}),
            ('haan', {'action': 'confirm'}), ('haan', {'action': 'confirm'}),
        ])

    async def recognize(self, audio, rate, *, keyterms=None):
        assert audio == PCM and rate == 16000
        text, self.model.decision = next(self.turns)
        return text

    async def synthesize(self, text, language):
        return PCM


def receive_turn(ws):
    reply = ws.receive_json()
    if reply['type'] == 'pin_required':
        assert '875314' not in str(reply)
        ws.send_json({'type': 'private_pin', 'pin': '875314'})
        reply = ws.receive_json()
        assert '875314' not in str(reply)
    return reply


class LocalVoiceTests(unittest.TestCase):
    def test_deployed_socket_rejects_untrusted_origin_and_uses_scoped_audio_session(self):
        from starlette.websockets import WebSocketDisconnect

        api = FakeApi()
        model = ScriptedModel()
        speech = ScriptedSpeech(model)
        speech.turns = iter([('Which doctor should I visit?', {'action': 'info_visit_navigation'})])
        callback_calls = []
        call_id = 'fictional-deployed-call'

        class Gateway:
            origin = 'https://portal.example.test'

            async def claim(self, protocols):
                if protocols != ['swagat-voice', 'swagat-call.server-issued-fictional-ticket']:
                    raise ApiError(403, 'CALL_EXPIRED')
                callback_calls.append('claim')
                return call_id

            async def request(self, action, data):
                assert data['callId'] == call_id
                callback_calls.append(action)
                if action == 'api':
                    return await api.request(data['path'])
                return {'ok': True}

        gateway = Gateway()
        protocols = ['swagat-voice', 'swagat-call.server-issued-fictional-ticket']
        with TestClient(create_app(model, speech, api, deployment=gateway)) as client:
            for origin, offered in [('https://other.example.test', protocols), (gateway.origin, [])]:
                with self.assertRaises(WebSocketDisconnect):
                    with client.websocket_connect('/conversation?stream=1', headers={'origin': origin}, subprotocols=offered):
                        self.fail('Untrusted socket was accepted')
            with client.websocket_connect('/conversation?stream=1', headers={'origin': gateway.origin},
                                          subprotocols=protocols) as ws:
                self.assertEqual(ws.accepted_subprotocol, 'swagat-voice')
                self.assertEqual(ws.receive_json()['type'], 'reply_start')
                self.assertEqual(base64.b64decode(ws.receive_json()['audio']), PCM)
                self.assertEqual(ws.receive_json()['type'], 'reply_end')
                ws.send_json({'type': 'speech_start'})
                ws.send_bytes(PCM)
                ws.send_json({'type': 'speech_end'})
                self.assertEqual(ws.receive_json(), {
                    'type': 'transcript', 'text': 'Which doctor should I visit?',
                })
                reply = ws.receive_json()
                self.assertIn('General Medicine', reply['text'])
                self.assertEqual(base64.b64decode(ws.receive_json()['audio']), PCM)
                self.assertEqual(ws.receive_json()['type'], 'reply_end')
                ws.send_json({'type': 'end_call'})
                self.assertEqual(ws.receive()['type'], 'websocket.close')
        self.assertEqual(callback_calls.count('claim'), 1)
        self.assertIn('release', callback_calls)

    def test_declining_staff_assistance_starts_appointment_booking(self):
        class QueueApi(FakeApi):
            async def request(self, path, **kwargs):
                if path == '/escalations':
                    self.calls.append((path, kwargs))
                    return {'status': 'OPEN'}
                return await super().request(path, **kwargs)

        api, model = QueueApi(), ScriptedModel()
        speech = ScriptedSpeech(model)
        transcript = "I don't need staff assistance. I need to book an appointment."
        speech.turns = iter([(transcript, {'action': 'urgent', 'language': 'en'})])
        with TestClient(create_app(model, speech, api)) as client:
            with client.websocket_connect('/conversation', headers={'origin': 'http://127.0.0.1:5003'}) as ws:
                ws.receive_json()
                ws.send_bytes(PCM)
                self.assertEqual(ws.receive_json()['text'], transcript)
                response = receive_turn(ws)
        self.assertEqual(response['state'], 'id')
        self.assertEqual(response['action'], 'book')
        self.assertEqual(response['text'], 'Please say your numeric patient ID.')
        self.assertFalse(any(path == '/escalations' for path, _ in api.calls))

    def test_browser_call_can_continue_after_urgent_handoff(self):
        class QueueApi(FakeApi):
            async def request(self, path, **kwargs):
                if path == '/escalations':
                    self.calls.append((path, kwargs))
                    return {'status': 'OPEN'}
                return await super().request(path, **kwargs)

        api, model = QueueApi(), ScriptedModel()
        speech = ScriptedSpeech(model)
        transcript = "No, I don't need a staff assistance. I have to book an appointment."
        speech.turns = iter([
            ('I have heart pain. Which doctor should I visit?', {'action': 'info_visit_navigation'}),
            ('I don’t need staff assistance. Which doctor should I visit for chest pain?', {'action': 'urgent'}),
            ('Which should I visit?', {'action': 'urgent'}),
            ("I don't need this staff assistance.", {'action': 'urgent'}),
            ('I I have chest pain, which doctor should I visit?', {'action': 'info_visit_navigation'}),
            (transcript, {'action': 'urgent'}),
        ])
        with TestClient(create_app(model, speech, api)) as client:
            with client.websocket_connect('/conversation', headers={'origin': 'http://127.0.0.1:5003'}) as ws:
                ws.receive_json()
                ws.send_bytes(PCM)
                ws.receive_json()
                first_reply = receive_turn(ws)
                self.assertEqual(first_reply['action'], 'urgent')
                self.assertIn('call emergency services immediately. Do not wait for a callback', first_reply['text'])
                self.assertIn('I’ve asked our staff to help right away.', first_reply['text'])
                self.assertIn('an emergency physician at the nearest Emergency Department', first_reply['text'])
                for expected in ('an emergency physician at the nearest Emergency Department', 'emergency physician'):
                    ws.send_bytes(PCM)
                    ws.receive_json()
                    navigation = receive_turn(ws)
                    self.assertEqual(navigation['action'], 'info_visit_navigation')
                    self.assertIn(expected, navigation['text'])
                ws.send_bytes(PCM)
                ws.receive_json()
                declined = receive_turn(ws)
                self.assertEqual((declined['state'], declined['action']), ('intent', 'clarify_help'))
                self.assertIn('help you book', declined['text'])
                ws.send_bytes(PCM)
                ws.receive_json()
                repeated = receive_turn(ws)
                self.assertEqual((repeated['state'], repeated['action']), ('handoff', 'urgent'))
                self.assertIn('already in the staff queue', repeated['text'])
                self.assertIn('Emergency Department', repeated['text'])
                ws.send_bytes(PCM)
                self.assertEqual(ws.receive_json()['text'], transcript)
                response = receive_turn(ws)
        self.assertEqual((response['state'], response['action']), ('id', 'book'))
        self.assertEqual(response['text'], 'Please say your numeric patient ID.')
        self.assertEqual([args['body']['priority'] for path, args in api.calls
                          if path == '/escalations'], ['EMERGENCY'])

    def test_declining_assistance_allows_practical_help_and_keeps_medical_boundary(self):
        api, model = FakeApi(), ScriptedModel()
        speech = ScriptedSpeech(model)
        speech.turns = iter([
            ('What medicine should I take?', {'action': 'medical'}),
            ('No need for assistance. Suggest how I can find a convenient appointment.',
             {'action': 'info_visit_options'}),
            ('I do not need staff help, how do I book an appointment?', {'action': 'urgent'}),
        ])
        replies = []
        with TestClient(create_app(model, speech, api)) as client:
            with client.websocket_connect('/conversation', headers={'origin': 'http://127.0.0.1:5003'}) as ws:
                ws.receive_json()
                for _ in range(3):
                    ws.send_bytes(PCM)
                    ws.receive_json()
                    replies.append(receive_turn(ws))
        self.assertEqual([reply['action'] for reply in replies],
                         ['medical', 'info_visit_options', 'info_booking_process'])
        self.assertIn('A clinician can answer medical and medication questions.', replies[0]['text'])
        self.assertIn('preferred day or time', replies[1]['text'])
        self.assertIn('private PIN', replies[2]['text'])
        self.assertFalse(any(path == '/escalations' for path, _ in api.calls))

    def test_standalone_scan_asks_type_and_date_and_only_lists_scan_slots(self):
        model = ScriptedModel()
        speech = ScriptedSpeech(model)
        speech.turns = iter((text, {}) for text in ('I want a scan', 'X-ray', 'Same day as of my appointment to Dr. Sneha.', '100001', '9:00 AM', 'Yes', 'Yes', 'Add a review', 'Yes', 'Yes'))

        writes = []

        class ScanApi(FakeApi):
            scan = {'slotId': 'scan', 'status': 'CONFIRMED'}
            review = {'slotId': 'review', 'status': 'CONFIRMED', 'startsAt': '2026-12-29T15:00:00+05:30'}

            async def request(self, path, **kwargs):
                if path == '/directory/doctors':
                    return [{'doctorId': 'sneha', 'name': 'Dr. Sneha Iyer', 'departmentId': 'orthopedics'}]
                if path == '/appointments':
                    assert kwargs['token'] and kwargs['voice_call']
                    return [{'status': 'CONFIRMED', 'slot': {'doctorId': doctor, 'startsAt': when}}
                            for doctor, when in [('sneha', '2026-12-29T09:00:00+05:30'), ('other', '2026-12-30T10:00:00+05:30')]]
                if path == '/diagnostic-orders':
                    return [{'orderId': 'test-order', 'report': {'status': 'ORDERED'},
                             'scan': self.scan if writes else None}]
                if path == '/diagnostic-orders/test-order/visit-options':
                    return [{'scan': self.scan, 'review': self.review, 'expectedReadyAt': '2026-12-29T11:30:00+05:30'}]
                if path == '/diagnostic-orders/test-order/slots':
                    assert kwargs['token'] and kwargs['voice_call']
                    return [{'slotId': kind, 'serviceId': kind, 'startsAt': f'2026-12-29T{hour}:00:00+05:30'}
                            for kind, hour in [('scan', '09'), ('review', '15')]]
                if path == '/diagnostic-orders/test-order/book':
                    writes.append(kwargs['body'])
                    return {'scan': self.scan, 'review': self.review if kwargs['body'].get('reviewSlotId') else None}
                return await super().request(path, **kwargs)

        with TestClient(create_app(model, speech, ScanApi(), clock=lambda: datetime.fromisoformat('2026-12-28T09:00:00+05:30'))) as client:
            with client.websocket_connect('/conversation', headers={'origin': 'http://127.0.0.1:5003'}) as ws:
                ws.receive_json()
                replies = []
                for _ in range(6):
                    ws.send_bytes(PCM)
                    ws.receive_json()
                    replies.append(receive_turn(ws))
                self.assertFalse(writes)
                self.assertEqual(replies[-1]['state'], 'confirm')
                ws.send_json({'type': 'played', 'generation': replies[-1]['generation']})
                ws.send_bytes(PCM)
                ws.receive_json()
                self.assertIn('Your X-ray is booked', receive_turn(ws)['text'])
                ws.send_bytes(PCM)
                ws.receive_json()
                self.assertIn('Do you confirm the review?', receive_turn(ws)['text'])
                ws.send_bytes(PCM)
                ws.receive_json()
                repeated = receive_turn(ws)
                self.assertEqual(len(writes), 1)
                ws.send_json({'type': 'played', 'generation': repeated['generation']})
                ws.send_bytes(PCM)
                ws.receive_json()
                self.assertIn('Your review is booked', receive_turn(ws)['text'])
        self.assertEqual(writes, [{'scanSlotId': 'scan', 'confirmedByPatient': True},
                                  {'scanSlotId': 'scan', 'confirmedByPatient': True, 'reviewSlotId': 'review',
                                   'expectedReadyAt': '2026-12-29T11:30:00+05:30'}])
        self.assertIn('type of scan', replies[0]['text'])
        self.assertIn('Which date', replies[1]['text'])
        self.assertEqual(replies[2]['state'], 'id')
        self.assertIn('9:00 AM', replies[3]['text'])
        self.assertNotIn('3:00 PM', replies[3]['text'])
        self.assertNotIn('review', replies[3]['text'])


    def test_xray_directions_use_radiology_directory(self):
        model = ScriptedModel()
        speech = ScriptedSpeech(model)
        speech.turns = iter([('Where should I visit for X-ray?', {})])

        class Directory(FakeApi):
            async def request(self, path, **kwargs):
                if path == '/directory/locations':
                    return [{'departmentId': 'radiology', 'name': 'Radiology & Imaging Center',
                             'floor': 'First Floor', 'wing': 'South Wing'}]
                return await super().request(path, **kwargs)

        with TestClient(create_app(model, speech, Directory())) as client:
            with client.websocket_connect('/conversation', headers={'origin': 'http://127.0.0.1:5003'}) as ws:
                ws.receive_json()
                ws.send_bytes(PCM)
                ws.receive_json()
                self.assertEqual(receive_turn(ws)['text'], 'Radiology & Imaging Center: First Floor, South Wing.')

    def test_emergency_directory_is_readonly_and_uses_previous_days_night_shift(self):
        model = ScriptedModel()
        speech = ScriptedSpeech(model)
        speech.turns = iter((text, {}) for text in (
            'Where is Emergency?', "Who's on duty?", 'Is it open now?',
            'Can I book an appointment in Emergency?',
        ))
        api = FakeApi()
        clock = lambda: datetime.fromisoformat('2026-12-26T02:00:00+05:30')
        with TestClient(create_app(model, speech, api, clock=clock)) as client:
            with client.websocket_connect('/conversation', headers={'origin': 'http://127.0.0.1:5003'}) as ws:
                ws.receive_json()
                for expected in ('Emergency Entrance', 'Dr. Priya Nair and Dr. Varun Kale', '24/7', 'appointment is unnecessary'):
                    ws.send_bytes(PCM)
                    ws.receive_json()
                    reply = ws.receive_json()
                    self.assertIn(expected, reply['text'])
                    self.assertEqual(reply['state'], 'intent')
        self.assertTrue(all(path == '/directory/emergency' for path, _ in api.calls))
        self.assertEqual(model.calls, [])

    @patch.dict('os.environ', SWAGAT_HOSPITAL_ADDRESS='Example Road, Gate B')
    def test_generated_directions_reach_speaker_without_handoff(self):
        answer = 'Please come to Gate B on Example Road.'
        choice = SimpleNamespace(function=SimpleNamespace(arguments=json.dumps(
            {'action': 'staff', 'language': 'en'})))
        create = AsyncMock(side_effect=[
            SimpleNamespace(choices=[SimpleNamespace(message=message)]) for message in (
                SimpleNamespace(tool_calls=[choice]),
                SimpleNamespace(content=json.dumps({'answer': answer})),
                SimpleNamespace(content=json.dumps({'approved': True})),
            )])
        client = SimpleNamespace(chat=SimpleNamespace(completions=SimpleNamespace(create=create)))
        model = OpenAIConversation(client, 'fake')
        speech = ScriptedSpeech(model)
        speech.turns = iter([('I have to come to the hospital. Where should I come?', {})])
        speech.synthesize = AsyncMock(return_value=PCM)
        api = FakeApi()
        with TestClient(create_app(model, speech, api)) as browser:
            with browser.websocket_connect('/conversation', headers={'origin': 'http://127.0.0.1:5003'}) as ws:
                ws.receive_json()
                ws.send_bytes(PCM)
                ws.receive_json()
                response = receive_turn(ws)
        self.assertEqual(response['text'], answer)
        self.assertEqual(response['state'], 'intent')
        speech.synthesize.assert_awaited_with(answer, 'en')
        self.assertEqual(api.calls, [])
        self.assertIn('Example Road, Gate B', create.await_args_list[1].kwargs['messages'][1]['content'])

    def test_diagnostic_transcript_redaction(self):
        self.assertEqual(diagnostic_transcript('Book an appointment', 'intent'), 'Book an appointment')
        self.assertEqual(diagnostic_transcript('patient 100001', 'id'), '[Patient ID hidden]')
        self.assertNotIn('123456', diagnostic_transcript('code 123456', 'intent'))

    def test_safe_diagnostics_distinguish_authority(self):
        self.assertIn('OpenAI Chat Completions failed (HTTP 403)', safe_error('conversation', OpenAIConversationError(403)))
        self.assertIn('Swagat backend failed (HTTP 403)', safe_error('conversation', ApiError(403, 'FORBIDDEN')))

    def test_first_turn_uses_only_model(self):
        class DeniedModel:
            async def choose(self, *args, **kwargs):
                raise OpenAIConversationError(403)
        api = FakeApi()
        api.service_token = 'mock'
        app = create_app(DeniedModel(), ScriptedSpeech(ScriptedModel()), api)
        with TestClient(app) as client:
            with client.websocket_connect('/conversation', headers={'origin':'http://127.0.0.1:5003'}) as ws:
                ws.receive_json()
                ws.send_bytes(PCM)
                self.assertEqual(ws.receive_json()['type'], 'transcript')
                result = ws.receive_json()
                self.assertIn('OpenAI Chat Completions failed (HTTP 403)', result['message'])
                self.assertEqual(api.calls, [])

    def test_doctor_count_after_local_handoff(self):
        class DirectoryApi(FakeApi):
            service_token = 'mock'

            async def request(self, path, **kwargs):
                if path == '/escalations':
                    return {'caseId': 'example'}
                if path == '/directory/departments':
                    return [{'departmentId': 'cardiology', 'name': 'Cardiology'}]
                if path == '/directory/doctors?departmentId=cardiology':
                    return [{'doctorId': str(i)} for i in range(5)]
                return await super().request(path, **kwargs)

        model = ScriptedModel()
        speech = ScriptedSpeech(model)
        speech.turns = iter([
            ('Speak to staff', {'action': 'staff'}),
            ('How many doctors are there in cardiology department?', {'action': 'clarify'}),
        ])
        with TestClient(create_app(model, speech, DirectoryApi())) as client:
            with client.websocket_connect('/conversation', headers={'origin': 'http://127.0.0.1:5003'}) as ws:
                ws.receive_json()
                for _ in range(2):
                    ws.send_bytes(PCM)
                    ws.receive_json()
                    response = receive_turn(ws)
        self.assertEqual(response['state'], 'handoff')
        self.assertEqual(response['action'], 'doctor_count')
        self.assertEqual(response['text'], 'The Cardiology department lists 5 doctors.')
        self.assertEqual(len(model.calls), 1)

    def test_date_formats_from_screenshots(self):
        today = date(2026, 12, 22)
        for utterance, expected in (
            ('Twenty fifth January twenty twenty seven.', '2027-01-25'),
            ('31stDecember 2026.', '2026-12-31'),
            ('15 January.', '2027-01-15'),
        ):
            self.assertEqual(local_calendar_date(utterance, today).isoformat(), expected)
        self.assertIsNone(local_calendar_date('30 February 2027', today))

    def test_doctor_availability_question_checks_multiple_doctors(self):
        class DirectoryApi:
            async def request(self, path):
                self.path = path
                return [{'slotId': 'S15', 'doctorId': 'D2', 'startsAt': '2027-01-15T11:00:00+05:30'}]

        api = DirectoryApi()
        conversation = Conversation(api, None, 'test', None)
        conversation.state = 'slots'
        conversation.doctors = [{'doctorId': 'D1', 'name': 'Dr. Raman'}, {'doctorId': 'D2', 'name': 'Dr. Narayan'}]
        response = asyncio.run(local_date_reply('15th January 2027 को कौन से doctor available हैं?', conversation, api))
        self.assertEqual(api.path, '/slots')
        self.assertIn('Dr. Narayan', response)
        self.assertNotIn('Dr. Raman', response)

    def test_screenshot_date_turns_and_booking_window(self):
        class RollingApi(FakeApi):
            async def request(self, path, **kwargs):
                if path == '/slots':
                    return self.slots
                return await super().request(path, **kwargs)

        api = RollingApi()
        api.slots = [
            {'slotId': f'S@{day}', 'doctorId': 'D1', 'startsAt': f'{day}T11:00:00+05:30'}
            for day in ('2026-12-22', '2026-12-31', '2027-01-04')
        ]
        model = ScriptedModel()
        speech = ScriptedSpeech(model)
        scenarios = [
            ('Twenty fifth January twenty twenty seven.', 'date_outside_window', '04 January 2027'),
            ('31stDecember 2026.', 'date', '31 December 2026: 11:00 AM'),
            ('15 January.', 'date_outside_window', '04 January 2027'),
            ('15th January को कौन से doctor available हैं?', 'date_outside_window', '04 January 2027'),
            ('22 December 2026', 'date', '22 December 2026: 11:00 AM'),
            ('4 January 2027', 'date', '04 January 2027: 11:00 AM'),
            ('5 January 2027', 'date_outside_window', '04 January 2027'),
            ('21 December 2026', 'date_outside_window', '22 December 2026'),
        ]
        speech.turns = iter([
            ('book', {'action': 'book'}), ('100001', {}),
            ('doctor', {'action': 'doctor', 'doctorId': 'D1'}),
            *((utterance, {'action': 'clarify'}) for utterance, _, _ in scenarios),
        ])
        with patch('local_voice.hospital_today', return_value=date(2026, 12, 22)):
            with TestClient(create_app(model, speech, api)) as client:
                with client.websocket_connect('/conversation', headers={'origin': 'http://127.0.0.1:5003'}) as ws:
                    ws.receive_json()
                    for _ in range(3):
                        ws.send_bytes(PCM)
                        ws.receive_json()
                        receive_turn(ws)
                    for utterance, action, expected in scenarios:
                        with self.subTest(utterance=utterance):
                            ws.send_bytes(PCM)
                            self.assertEqual(ws.receive_json()['type'], 'transcript')
                            response = receive_turn(ws)
                            self.assertEqual(response['action'], action)
                            self.assertIn(expected, response['text'])

    def test_explicit_date_is_checked_against_availability(self):
        api = FakeApi()
        api.slots = [{'slotId': 'S27', 'doctorId': 'D1', 'startsAt': '2026-12-27T11:00:00+05:30'}]
        model = ScriptedModel()
        speech = ScriptedSpeech(model)
        speech.turns = iter([
            ('book', {'action': 'book'}), ('100001', {}),
            ('doctor', {'action': 'doctor', 'doctorId': 'D1'}),
            ('27 December, 2026.', {'action': 'clarify'}),
        ])
        with TestClient(create_app(model, speech, api)) as client:
            with client.websocket_connect('/conversation', headers={'origin': 'http://127.0.0.1:5003'}) as ws:
                ws.receive_json()
                for _ in range(4):
                    ws.send_bytes(PCM)
                    self.assertEqual(ws.receive_json()['type'], 'transcript')
                    response = receive_turn(ws)
        self.assertEqual(response['action'], 'date')
        self.assertEqual(response['state'], 'slots')
        self.assertIn('27 December 2026: 11:00 AM', response['text'])

    def test_orthopedics_request_does_not_select_general_medicine(self):
        api = FakeApi()
        model = ScriptedModel()
        speech = ScriptedSpeech(model)
        speech.turns = iter([
            ('book', {'action': 'book'}), ('100001', {}),
            ('हड्डी के doctor को।', {'action': 'department', 'departmentId': 'general'}),
        ])
        with TestClient(create_app(model, speech, api)) as client:
            with client.websocket_connect('/conversation', headers={'origin': 'http://127.0.0.1:5003'}) as ws:
                ws.receive_json()
                for _ in range(3):
                    ws.send_bytes(PCM)
                    self.assertEqual(ws.receive_json()['type'], 'transcript')
                    response = receive_turn(ws)
        self.assertEqual(response['action'], 'specialty_unavailable')
        self.assertIn('हड्डी के डॉक्टर उपलब्ध नहीं हैं', response['text'])
        self.assertEqual(response['state'], 'doctor')
        self.assertEqual(len(model.calls), 1)

    def test_care_orthopedics_request_lists_its_doctors(self):
        class CareApi(FakeApi):
            async def request(self, path, **kwargs):
                if path == '/directory/departments':
                    return [{'departmentId': 'orthopedics', 'name': 'Orthopedics'}]
                if path == '/directory/doctors?departmentId=orthopedics':
                    return [{'doctorId': 'DOC-005', 'name': 'Dr. Vikram Rao'},
                            {'doctorId': 'DOC-006', 'name': 'Dr. Sneha Iyer'}]
                return await super().request(path, **kwargs)

        model = ScriptedModel()
        speech = ScriptedSpeech(model)
        speech.turns = iter([
            ('book', {'action': 'book'}), ('100001', {}),
            ('हड्डी के doctor को।', {'action': 'clarify'}),
        ])
        with TestClient(create_app(model, speech, CareApi())) as client:
            with client.websocket_connect('/conversation', headers={'origin': 'http://127.0.0.1:5003'}) as ws:
                ws.receive_json()
                for _ in range(3):
                    ws.send_bytes(PCM)
                    ws.receive_json()
                    response = receive_turn(ws)
        self.assertEqual(response['state'], 'doctor_choice')
        self.assertIn('Dr. Vikram Rao, Dr. Sneha Iyer', response['text'])

    def test_microphone_broker_and_interrupted_confirmation(self):
        api = FakeApi()
        api.service_token = 'mock'
        model = ScriptedModel()
        app = create_app(model, ScriptedSpeech(model), api)
        with TestClient(app) as client:
            self.assertIn('Test a conversation', client.get('/').text)
            with client.websocket_connect('/conversation', headers={'origin':'http://127.0.0.1:5003'}) as ws:
                greeting = ws.receive_json()
                self.assertEqual(greeting['type'], 'reply')
                self.assertEqual(base64.b64decode(greeting['audio']), PCM)
                for _ in range(5):
                    ws.send_bytes(PCM)
                    transcript = ws.receive_json()
                    self.assertEqual(transcript['type'], 'transcript')
                    if _ == 1:
                        self.assertEqual(transcript['text'], '[Patient ID hidden]')
                    response = receive_turn(ws)
                    self.assertEqual(response['type'], 'reply')
                self.assertEqual(response['state'], 'confirm')
                ws.send_json({'type':'interrupt'})
                ws.send_json({'type':'played','generation':response['generation']})
                ws.send_bytes(PCM)
                self.assertEqual(ws.receive_json()['type'], 'transcript')
                repeated = ws.receive_json()
                self.assertEqual(repeated['state'], 'confirm')
                self.assertFalse([path for path, _ in api.calls if path == '/appointments'])
                ws.send_json({'type':'played','generation':repeated['generation']})
                ws.send_bytes(PCM)
                self.assertEqual(ws.receive_json()['type'], 'transcript')
                confirmed = ws.receive_json()
                self.assertEqual(confirmed['state'], 'done')
                self.assertEqual(len([path for path, _ in api.calls if path == '/appointments']), 1)
                self.assertTrue(all('100001' not in text for text, _, _ in model.calls))
                self.assertTrue(all('875314' not in text for text, _, _ in model.calls))

    def test_streaming_turns_require_acknowledgement_of_the_current_readback(self):
        api = FakeApi()
        api.service_token = 'mock'
        model = ScriptedModel()
        speech = ScriptedSpeech(model)

        class Stream:
            streaming_stt = streaming_tts = True

            async def recognize(self, queue, _terms):
                chunks = []
                while chunk := await queue.get():
                    chunks.append(chunk)
                return await speech.recognize(b''.join(chunks), 16000)

            async def synthesize(self, _text, _language):
                yield PCM
                yield PCM

        app = create_app(model, speech, api, browser_speech=Stream())
        with TestClient(app) as client:
            with client.websocket_connect('/conversation?stream=1', headers={'origin':'http://127.0.0.1:5003'}) as ws:
                def reply():
                    start = ws.receive_json()
                    if start['type'] == 'pin_required':
                        ws.send_json({'type':'private_pin', 'pin':'875314'})
                        start = ws.receive_json()
                    self.assertEqual(start['type'], 'reply_start')
                    for _ in range(2):
                        self.assertEqual(ws.receive_json()['type'], 'reply_audio')
                    self.assertEqual(ws.receive_json(), {'type':'reply_end', 'replyId':start['replyId']})
                    return start

                def turn():
                    ws.send_json({'type':'speech_start'})
                    ws.send_bytes(PCM)
                    ws.send_json({'type':'speech_end'})
                    self.assertEqual(ws.receive_json()['type'], 'transcript')
                    return reply()

                reply()
                for _ in range(5):
                    proposal = turn()
                self.assertEqual(proposal['state'], 'confirm')
                ws.send_json({'type':'interrupt'})
                ws.send_json({'type':'played', 'replyId':proposal['replyId']})
                repeated = turn()
                self.assertEqual(repeated['state'], 'confirm')
                self.assertFalse([path for path, _ in api.calls if path == '/appointments'])
                ws.send_json({'type':'played', 'replyId':repeated['replyId']})
                self.assertEqual(turn()['state'], 'done')
                self.assertEqual(len([path for path, _ in api.calls if path == '/appointments']), 1)


class QuestionTests(unittest.IsolatedAsyncioTestCase):
    async def test_spoken_followups_reuse_and_update_the_current_concern(self):
        self.api.request = AsyncMock(return_value=[{'departmentId': 'orthopedics', 'name': 'Orthopedics'}])
        await self.ask('I rolled my ankle.', 'medical')
        reply = await self.ask("I don't need staff assistance. Who's the doctor for that?", 'urgent')
        self.assertIn('Orthopedics', reply)
        reply = await self.ask("I can't put any weight on it.", 'book')
        self.assertIn('urgent care service promptly', reply)
        reply = await self.ask("No staff assistance. I have chest pain. Which doctor should I see?", 'staff')
        self.assertIn('emergency physician', reply)
        reply = await self.ask('It has stopped now.', 'urgent')
        self.assertIn('primary care clinician', reply)
        self.staff.assert_not_awaited()

    async def test_plain_spoken_doctor_questions_use_the_new_complaint(self):
        self.api.request = AsyncMock(return_value=[{'departmentId': 'general', 'name': 'General Medicine'}])
        self.call.state = 'handoff'
        self.call.case_requested = True
        reply = await self.ask('I have food poisoning. Who is the doctor for that?', 'urgent')
        self.assertEqual(reply, 'See a doctor in General Medicine.')
        self.assertEqual(self.call.state, 'intent')
        reply = await self.ask('I got a fracture on my elbow. Who is the doctor for that?', 'clarify')
        self.assertTrue(reply.startswith('An orthopedic doctor'))
        self.staff.assert_not_awaited()

    async def test_urgency_separates_routine_prompt_and_emergency_navigation(self):
        self.api.request = AsyncMock(return_value=[{'departmentId': 'orthopedics', 'name': 'Orthopedics'}])
        self.assertIn('Orthopedics', await self.ask('I sprained my ankle. Which doctor should I see?', 'urgent'))
        reply = await self.ask('I sprained my ankle and cannot put weight on it. Which doctor should I see?', 'urgent')
        self.assertIn('urgent care service promptly', reply)
        reply = await self.ask('My chest pain went away. Which doctor should I see?', 'urgent')
        self.assertIn('primary care clinician', reply)
        reply = await self.ask('No need for staff assistance. I have severe pain in my stomach. Where should I go?', 'clarify')
        self.assertIn('emergency services immediately', reply)
        self.staff.assert_not_awaited()

    async def test_visit_navigation_clarifies_conflicting_or_unclear_symptoms(self):
        self.api.request = AsyncMock(return_value=[
            {'departmentId': 'dermatology', 'name': 'Dermatology'},
            {'departmentId': 'orthopedics', 'name': 'Orthopedics'},
        ])
        reply = await self.ask('I have a rash and knee pain. Which doctor should I visit?', 'urgent')
        self.assertIn('Which symptom', reply)
        reply = await self.ask("I don't need staff assistance. Just the knee pain.", 'urgent')
        self.assertIn('Orthopedics', reply)
        reply = await self.ask('I have discomfort. Which doctor should I see?', 'urgent')
        self.assertIn('main symptom', reply)
        reply = await self.ask('My child has no fever, but I have a rash. Which doctor should I see?', 'urgent')
        self.assertIn('Dermatology', reply)
        reply = await self.ask('I do not have shortness of breath, but I have knee pain. Which doctor should I visit?', 'urgent')
        self.assertIn('Orthopedics', reply)
        self.staff.assert_not_awaited()

    async def test_new_complaint_replaces_specialty_and_answers_after_handoff(self):
        self.api.request = AsyncMock(return_value=[
            {'departmentId': 'orthopedics', 'name': 'Orthopedics'},
            {'departmentId': 'general', 'name': 'General Medicine'},
        ])
        self.assertIn('Dentistry', await self.ask('Which doctor should I see for toothache?', 'urgent'))
        self.assertIn('Orthopedics', await self.ask('I have a sprain on my leg. Which doctor should I see?', 'urgent'))
        self.call.state = 'handoff'
        self.call.case_requested = True
        self.assertIn('General Medicine', await self.ask('I have pain in my stomach. What should I do?', 'urgent'))
        self.assertIn('cancelled', await self.ask('Cancel my staff request.', 'clarify'))
        self.api.request.assert_awaited_with('/escalations/browser-call-cancel',
                                           body={'callId': self.call.call_id}, token=self.api.service_token)
        self.assertEqual(self.call.state, 'intent')
        self.assertFalse(self.call.case_requested)
        self.assertIn('If it has stopped', await self.ask('I have minimal chest pain, which doctor should I visit?', 'urgent'))
        self.staff.assert_not_awaited()

    async def test_visit_guidance_keeps_context_across_staff_refusal(self):
        departments = [{'departmentId': name.lower(), 'name': name}
                       for name in ('Dermatology', 'Orthopedics', 'Pediatrics')]
        self.api.request = AsyncMock(return_value=departments)
        await self.ask('I have a skin rash.', 'medical')
        await self.ask("I don't need staff assistance.", 'urgent')
        reply = await self.ask('Which doctor should I visit?', 'urgent')
        self.assertIn('start with Dermatology', reply)
        self.assertEqual(self.call.questions.pending_availability, {'departmentId': 'dermatology'})
        for question, expected in [
                ('No need for assistance. I have knee pain. Which doctor should I visit?', 'Orthopedics'),
                ('Which doctor should I see for my child with a fever?', 'Pediatrics'),
                ('I don’t need staff assistance. Which doctor should I visit for toothache?', 'Dentistry'),
                ('Which specialist should I see for a rash and difficulty breathing?', 'emergency physician')]:
            with self.subTest(question=question):
                self.assertIn(expected, await self.ask(question, 'urgent'))
        self.assertIsNone(self.call.questions.pending_availability)
        self.staff.assert_not_awaited()

    async def test_incomplete_question_and_missing_date(self):
        self.assertIn('what would you like to ask', await self.ask('Could you…', 'staff'))
        self.staff.assert_not_awaited()
        self.model.decision = {'action': 'info_availability', 'doctorId': 'D1'}
        self.assertEqual(await self.call.handle('When is Dr. Test available?'), 'Which date should I check?')
        async def request(path, **kwargs):
            if path == '/slots':
                return self.api.slots
            return await FakeApi.request(self.api, path, **kwargs)
        self.api.request = request
        self.model.decision = {'action': 'info_availability', 'date': '2030-01-15', 'doctorId': None}
        self.assertIn('Dr. Test', await self.call.handle('January 15'))
        self.assertEqual(self.call.state, 'intent')
        self.assertIsNone(self.call.questions.pending_availability)

    async def test_availability_followup_keeps_date_and_doctor(self):
        async def request(path, **kwargs):
            if path == '/slots':
                return [*self.api.slots, {'doctorId': 'D2', 'startsAt': '2030-01-15T10:00:00+05:30'}]
            return await FakeApi.request(self.api, path, **kwargs)
        self.api.request = request
        self.api.doctors.append({'doctorId': 'D2', 'name': 'Dr. Other', 'departmentId': 'general'})
        self.model.decision = {'action': 'info_availability', 'date': '2030-01-15', 'doctorId': 'D1'}
        await self.call.handle('Is Dr. Test available on January 15?')
        reply = await self.ask('What are their times?', 'info_availability')
        self.assertIn('2030-01-15', reply)
        self.assertIn('Dr. Test, 09:00, 09:30', reply)
        self.assertNotIn('Dr. Other', reply)
        self.assertIn('years of experience', await self.ask('Who is the most experienced?', 'info_experience'))
        self.staff.assert_not_awaited()

    async def test_explicit_booking_after_handoff_when_model_asks_to_clarify(self):
        for phrase in ('I want to book an appointment.', 'Can you book an appointment for me?'):
            with self.subTest(phrase=phrase):
                self.call.state = 'handoff'
                self.call.case_requested = True
                self.assertEqual(await self.ask(phrase, 'clarify'), 'Please say your numeric patient ID.')
                self.assertEqual(self.call.state, 'id')
                self.assertEqual(self.call.last_action, 'book')
                self.assertTrue(self.call.case_requested)
        self.staff.assert_not_awaited()
        self.assertEqual(self.api.calls, [])

    def setUp(self):
        self.model = ScriptedModel()
        self.staff = AsyncMock()
        self.api = FakeApi()
        self.call = Conversation(self.api, self.model, 'test', self.staff, questions=HospitalQuestions())

    def writer(self, *results):
        def response(result):
            if isinstance(result, Exception):
                return result
            return SimpleNamespace(choices=[SimpleNamespace(message=SimpleNamespace(content=json.dumps(result)))])
        create = AsyncMock(side_effect=[response(result) for result in results])
        client = SimpleNamespace(chat=SimpleNamespace(completions=SimpleNamespace(create=create)))
        self.call.questions.writer = GroundedAnswers(client, 'fake')
        return create

    async def test_grounded_followup(self):
        first = 'General Medicine currently lists 1 doctor.'
        second = 'Dr. Test is the 1 doctor listed in General Medicine.'
        create = self.writer({'answer': first}, {'approved': True}, {'answer': second}, {'approved': True})
        self.call.token = 'private-token'
        self.assertEqual(await self.ask('How many in General Medicine?', 'info_count'), first)
        self.assertEqual(await self.ask('Who are they?', 'info_doctors'), second)
        args = create.await_args_list[2].kwargs
        self.assertNotIn('tools', args)
        self.assertFalse(args['store'])
        data = json.loads(args['messages'][1]['content'])
        self.assertIn('Dr. Test', data['verified_information'])
        self.assertEqual(data['prior_topics'], [{'department': 'General Medicine', 'topic': 'count'}])
        self.assertNotIn('private-token', str(create.await_args_list))
        self.assertNotIn(first, str(data))

    async def test_false_or_failed_generation_uses_directory(self):
        for result in [{'answer': 'General Medicine has 6 doctors.'}, {'answer': 'General Medicine booked 1 visit.'},
                       {'answer': 'General Medicine has 1 surgeon.'}, {}, TimeoutError()]:
            self.writer(result, {'approved': False})
            self.assertEqual(await self.ask('How many in General Medicine?', 'info_count'),
                             'The General Medicine department lists 1 doctor.')
        self.staff.assert_not_awaited()

    async def test_readonly_availability(self):
        async def directory(path, **kwargs):
            if path == '/slots':
                return [*self.api.slots, dict(doctorId='D2', startsAt='2030-01-15T15:00:00+05:30')]
            return await FakeApi.request(self.api, path, **kwargs)
        self.api.request = directory
        self.api.doctors.append(dict(doctorId='D2', departmentId='general', name='Dr. Afternoon'))
        answer = 'On 2030-01-15, doctors with matching openings include Dr. Test.'
        create = self.writer()
        self.model.decision = dict(action='info_availability', date='2030-01-15')
        self.assertEqual(await self.call.handle('Who is available tomorrow morning?'), answer)
        create.assert_not_awaited()
        self.assertEqual(self.call.state, 'intent')

    async def test_no_writer_for_sensitive_or_transactional_turns(self):
        create = self.writer()
        await self.ask('What should I take?', 'medical')
        await self.ask('My records', 'info_private_records')
        await self.ask('Book an appointment', 'book')
        await self.call.handle('100001')
        await self.ask('100001 where should I come?', 'info_address')
        create.assert_not_awaited()

    async def test_local_language_and_unverified_answer(self):
        reply = 'मेरे पास अस्पताल का सत्यापित पता नहीं है। क्या आपको स्टाफ की मदद चाहिए?'
        create = self.writer({'answer': reply}, {'approved': True})
        with patch.dict('os.environ', SWAGAT_HOSPITAL_ADDRESS=''):
            self.assertEqual(await self.ask('अस्पताल कहाँ है?', 'info_address', 'hi'), reply)
        self.assertEqual(json.loads(create.await_args_list[0].kwargs['messages'][1]['content'])['language'], 'hi')
        self.staff.assert_not_awaited()

    async def ask(self, text, action, language='en'):
        self.model.decision = dict(action=action, language=language)
        return await self.call.handle(text)

    @patch.dict('os.environ', SWAGAT_HOSPITAL_ADDRESS='')
    async def test_directions_misclassified_as_staff(self):
        text = 'I have to come to the hospital. Where should I come?'
        first = await self.ask(text, 'staff')
        self.assertIn('address', first)
        self.assertNotEqual(first, await self.ask(text, 'staff'))
        self.staff.assert_not_awaited()
        self.assertEqual(self.call.state, 'intent')
        await self.ask('Speak to reception', 'staff')
        self.staff.assert_awaited_once_with('ROUTINE')
        self.assertIn('address', await self.ask(text, 'staff'))
        self.staff.assert_awaited_once()

    @patch.dict('os.environ', SWAGAT_HOSPITAL_ADDRESS='Demo Road, Gate B', SWAGAT_FAQ_WHEELCHAIR_ACCESS='Use ramp B.')
    async def test_public_facts(self):
        self.call.questions = HospitalQuestions()
        self.assertEqual(await self.ask('How do I get there?', 'info_address'), 'Demo Road, Gate B')
        self.assertEqual(await self.ask('Is the entrance accessible?', 'info_wheelchair_access'), 'Use ramp B.')
        self.assertIn('info_wheelchair_access', self.model.calls[-1][2])
        self.assertEqual(self.api.calls, [])

    @patch.dict('os.environ', SWAGAT_HOSPITAL_FEES='')
    async def test_offer_requires_consent(self):
        self.assertIn('शुल्क', await self.ask('फीस कितनी है?', 'info_fees', 'hi'))
        self.staff.assert_not_awaited()
        await self.ask('हाँ', 'clarify', 'hi')
        self.staff.assert_awaited_once_with('ROUTINE')

    async def test_followup_and_confirmation(self):
        self.call.state = 'confirm'
        self.call.selected = self.api.slots[0]
        self.call.readback_complete = True
        self.assertIn('General Medicine', await self.ask('How many in General Medicine?', 'info_count'))
        self.assertEqual(self.call.state, 'slots')
        self.call.speech_complete(self.call.generation)
        self.assertFalse(self.call.readback_complete)
        self.assertIn('Dr. Test', await self.ask('Who are they?', 'info_doctors'))
        self.assertEqual(self.api.calls[-1][0], '/directory/doctors?departmentId=general')
        await self.ask('yes', 'confirm')
        self.assertFalse(any(path == '/appointments' for path, _ in self.api.calls))

    async def test_boundaries(self):
        self.assertIn('clinician', await self.ask('What medicine should I take?', 'medical'))
        self.assertIn('private', await self.ask('Read another patient’s file', 'info_private_records'))
        self.assertIn('staff', await self.ask('Cancel my visit', 'info_change_booking'))
        self.assertIn('patient ID', await self.ask('How does booking work?', 'info_booking_process'))
        self.staff.assert_not_awaited()
        await self.ask('I need emergency help', 'urgent')
        self.staff.assert_awaited_once_with('EMERGENCY')


if __name__ == '__main__':
    unittest.main()
