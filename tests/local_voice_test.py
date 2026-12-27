"""Credential-free local microphone harness tests using a simulated browser."""
# /// script
# requires-python = ">=3.11"
# dependencies = ["fastapi", "httpx", "uvicorn"]
# ///
import base64
import asyncio
from datetime import date, datetime
import sys
from pathlib import Path
import unittest
from unittest.mock import patch
from fastapi.testclient import TestClient

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / 'apps' / 'phone-agent'))
from local_voice import create_app, safe_error, diagnostic_transcript, local_calendar_date, local_date_reply, HOSPITAL_TIME, named_availability_reply
from openai_voice import OpenAIConversation, OpenAIConversationError
from conversation import ApiError, Conversation
from hospital_questions import HospitalQuestions
from unittest.mock import AsyncMock
from types import SimpleNamespace
import json
from grounded_answers import GroundedAnswers
from conversation_test import FakeApi, ScriptedModel
from local_voice import previous_appointment, same_call_booking_detail

PCM = b'\x01\x00' * 80


class BookingContextTests(unittest.TestCase):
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


class QuestionTests(unittest.IsolatedAsyncioTestCase):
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
        answer = 'Dr. Test has openings on 2030-01-15.'
        create = self.writer({'answer': answer}, {'approved': True})
        self.model.decision = dict(action='info_availability', date='2030-01-15')
        self.assertEqual(await self.call.handle('Who is available tomorrow morning?'), answer)
        self.assertNotIn('Afternoon', str(create.await_args_list))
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
