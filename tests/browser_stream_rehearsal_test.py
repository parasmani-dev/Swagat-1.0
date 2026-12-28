"""Unseen multilingual follow-ups over the browser streaming protocol."""
from datetime import datetime
import unittest

from local_voice_test import FakeApi, PCM, ScriptedModel, ScriptedSpeech, TestClient, create_app
from local_voice import HOSPITAL_TIME


class BrowserStreamRehearsal(unittest.TestCase):
    scenarios = (
        ('English', 'Tomorrow', 'No, make that 9:30 AM', 'Yes',
         'Who did you book me with?', 'And when exactly?', 'What time again?'),
        ('Hindi', 'कल', 'नहीं, सुबह 9:30 बजे', 'हाँ',
         'मेरी बुकिंग किसके साथ हुई?', 'और तारीख कौन सी?', 'समय फिर से?'),
        ('Hinglish', 'kal', 'nahi, 9:30 AM kar do', 'haan ji',
         'Meri booking kis doctor ke saath hai?', 'Aur date kaunsi?', 'Timing kya hai?'),
    )

    def test_short_public_followups_after_directions(self):
        class Directory(FakeApi):
            async def request(self, path, **kwargs):
                if path == '/directory/departments':
                    return [{'departmentId':'cardiology', 'name':'Cardiology'},
                            {'departmentId':'radiology', 'name':'Radiology'}]
                if path == '/directory/locations':
                    return [{'departmentId':'cardiology', 'name':'Cardiology', 'floor':'Second Floor', 'wing':'North Wing'}]
                if path == '/directory/doctors?departmentId=cardiology':
                    return [{'doctorId':'C1', 'departmentId':'cardiology', 'name':'Dr. Rohan Kulkarni'}]
                if path == '/directory/doctors?departmentId=radiology':
                    return [{'doctorId':'R1', 'departmentId':'radiology', 'name':'Dr. Pooja Malhotra'}]
                return await super().request(path, **kwargs)

        scenarios = [
            ('English', 'Where is Cardiology?', 'Which wing is it in?', 'Who works there?', 'How about Radiology?'),
            ('Hindi', 'कार्डियोलॉजी कहाँ है?', 'किस फ्लोर पर?', 'उनके नाम?', 'और रेडियोलॉजी?'),
            ('Hinglish', 'Cardio kidhar hai?', 'Aur kaunse wing mein?', 'Unke naam?', 'Aur radiology?'),
        ]
        for lang, location, wing, names, other in scenarios:
            model, api = ScriptedModel(), Directory()
            speech = ScriptedSpeech(model)
            with (self.subTest(language=lang),
                  TestClient(create_app(model, speech, api)) as client,
                  client.websocket_connect('/conversation?stream=1', headers={'origin':'http://127.0.0.1:5003'}) as ws):
                for _ in range(3):
                    ws.receive_json()
                for text, expected in zip((location, wing, names, other), (
                        'Second Floor', 'North Wing', 'Dr. Rohan Kulkarni', 'Dr. Pooja Malhotra')):
                    speech.turns = iter([(text, {'action':'clarify'})])
                    ws.send_json({'type':'speech_start'})
                    ws.send_bytes(PCM)
                    ws.send_json({'type':'speech_end'})
                    self.assertEqual(ws.receive_json()['type'], 'transcript')
                    reply = ws.receive_json()
                    self.assertIn(expected, reply['text'])
                    ws.receive_json()
                    ws.receive_json()
                    ws.send_json({'type':'played', 'replyId':reply['replyId']})
                self.assertFalse(any(path.startswith(('/appointments', '/escalations')) for path, _ in api.calls))

    def test_corrected_booking_and_private_recall(self):
        for language, day, correction, yes, doctor_question, date_question, time_question in self.scenarios:
            with self.subTest(language=language):
                api, model = FakeApi(), ScriptedModel()
                api.doctors = [{'doctorId':'D1', 'departmentId':'general', 'name':'Dr. Ishita Rao'}]
                stored = []
                original = api.request

                async def request(path, **kwargs):
                    if path == '/appointments':
                        self.assertEqual(kwargs.get('token'), 'secret-token')
                        self.assertEqual(kwargs.get('voice_call'), 'fake-context')
                        if 'body' not in kwargs:
                            return list(stored)
                        slot = next(s for s in api.slots if s['slotId'] == kwargs['body']['slotId'])
                        stored.append({'slot': slot, 'status': 'CONFIRMED'})
                    return await original(path, **kwargs)

                api.request = request
                speech = ScriptedSpeech(model)
                app = create_app(model, speech, api, clock=lambda: datetime(2030, 1, 14, tzinfo=HOSPITAL_TIME))
                with TestClient(app) as client:
                    def reply(ws, *, acknowledge=True):
                        event = ws.receive_json()
                        if event['type'] == 'pin_required':
                            ws.send_json({'type':'private_pin', 'pin':'875314'})
                            event = ws.receive_json()
                        self.assertEqual(event['type'], 'reply_start', event)
                        self.assertEqual(ws.receive_json()['type'], 'reply_audio')
                        self.assertEqual(ws.receive_json(), {'type':'reply_end', 'replyId':event['replyId']})
                        if acknowledge:
                            ws.send_json({'type':'played', 'replyId':event['replyId']})
                        return event

                    def say(ws, text, action='clarify', *, acknowledge=True):
                        speech.turns = iter([(text, {'action':action})])
                        ws.send_json({'type':'speech_start'})
                        ws.send_bytes(PCM)
                        ws.send_json({'type':'speech_end'})
                        self.assertEqual(ws.receive_json()['type'], 'transcript')
                        return reply(ws, acknowledge=acknowledge)

                    origin = {'origin':'http://127.0.0.1:5003'}
                    with client.websocket_connect('/conversation?stream=1', headers=origin) as ws:
                        reply(ws)
                        say(ws, 'I need a visit', 'book')
                        say(ws, '100001')
                        say(ws, 'Dr. Ishita Rao')
                        say(ws, day)
                        old = say(ws, 'First', acknowledge=False)
                        self.assertEqual(old['state'], 'confirm')
                        ws.send_json({'type':'interrupt'})
                        updated = say(ws, correction, acknowledge=False)
                        self.assertIn('9:30', updated['text'])
                        ws.send_json({'type':'played', 'replyId':old['replyId']})
                        repeated = say(ws, yes)
                        self.assertEqual(repeated['state'], 'confirm')
                        self.assertFalse(stored)
                        self.assertEqual(say(ws, yes)['state'], 'done')
                        self.assertEqual([row['slot']['slotId'] for row in stored], ['S2'])
                        self.assertIn('Dr. Ishita Rao', say(ws, doctor_question)['text'])
                        self.assertIn('15 January 2030', say(ws, date_question)['text'])
                        self.assertIn('09:30 AM IST', say(ws, time_question)['text'])
                    with client.websocket_connect('/conversation?stream=1', headers=origin) as ws:
                        reply(ws)
                        self.assertEqual(say(ws, doctor_question)['state'], 'id')
                        self.assertIn('Dr. Ishita Rao', say(ws, '100001')['text'])
                        self.assertIn('09:30 AM IST', say(ws, time_question)['text'])
                    self.assertEqual([row['slot']['slotId'] for row in stored], ['S2'])
