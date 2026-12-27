"""Replay combined booking turns and floor questions through the browser socket."""
import csv
from datetime import datetime
from pathlib import Path
import unittest

from local_voice_test import FakeApi, ScriptedModel, ScriptedSpeech, create_app, TestClient, PCM, receive_turn, HOSPITAL_TIME

FIXTURES = Path(__file__).resolve().parents[1] / 'fixtures'


class CareApi(FakeApi):
    def __init__(self):
        super().__init__()
        with (FIXTURES/'doctor-availability.csv').open(encoding='utf-8-sig') as f:
            roster = list(csv.DictReader(f))
        self.doctors = list({r['doctor_id']: dict(name=r['doctor_name'], doctorId=r['doctor_id'],
                            departmentId=r['department_slug']) for r in roster}.values())
        self.slots = [dict(slotId=r['slot_id'], doctorId=r['doctor_id'], startsAt=r['start_iso'])
                      for r in roster if r['doctor_id']=='DOC-001' and r['is_available']=='TRUE']
        with (FIXTURES/'hospital-directory.csv').open(encoding='utf-8-sig') as f:
            self.locations = [dict(name=r['name'], departmentId=r['department_slug'],
                                   floor=r['floor_label'], wing=r['zone_wing']) for r in csv.DictReader(f)]

    async def request(self, path, **kwargs):
        if path == '/directory/locations':
            return self.locations
        if path == '/directory/departments':
            return [dict(name='Radiology', departmentId='radiology'), dict(name='General Medicine', departmentId='general-medicine')]
        return await super().request(path, **kwargs)


class CombinedRequests(unittest.TestCase):
    def replay(self, lines, api=None):
        api, model = api or CareApi(), ScriptedModel()
        speech = ScriptedSpeech(model)
        speech.turns = iter((text, {'action': 'book' if text == 'Book' else 'clarify'}) for text in lines)
        clock = lambda: datetime(2026,12,27,tzinfo=HOSPITAL_TIME)
        with TestClient(create_app(model,speech,api,clock=clock)) as client:
            with client.websocket_connect('/conversation',headers={'origin':'http://localhost:5003'}) as ws:
                ws.receive_json()
                responses = []
                for _ in lines:
                    ws.send_bytes(PCM)
                    ws.receive_json()
                    result = receive_turn(ws)
                    self.assertEqual(result['type'],'reply',result)
                    responses.append(result)
        self.assertFalse(any(p == '/appointments' for p, _ in api.calls))
        return responses

    def test_all_fields_at_once_before_and_after_identity(self):
        full = 'मुझे सर में दर्द है Dr. Ananya Sharma से 30 December दोपहर 12 बजे book कर दीजिए।'
        for lines in ([full,'100001'], ['Book','100001',full],
                      ['Book','100001','Dr. Ananya Sharma','मुझे 30 December दोपहर 12 बजे booking करनी है।'],
                      ['Book Dr Ananya on December 30 at noon','100001'],
                      ['Book','100001','Dr Ananya Sharma 30 दिसंबर दोपहर १२ बजे'],
                      ['Book','100001','Dr Ananya Sharma 30 December 2026 at 12:00 PM'],
                      ['Book','100001','30 December at noon','Dr. Ananya Sharma']):
            with self.subTest(lines=lines):
                result = self.replay(lines)[-1]
                self.assertEqual(result['state'],'confirm',result)
                self.assertIn('Dr. Ananya Sharma, 30 December 2026, 12:00 PM',result['text'])

    def test_reserved_time_cannot_be_confirmed(self):
        api = CareApi()
        api.slots = [r for r in api.slots if r['slotId'] != 'DOC-001-2026-12-30-1200']
        result = self.replay(['Book','100001','Dr Ananya Sharma 30 December at noon'],api)[-1]
        self.assertEqual(result['state'],'slots')
        self.assertIn('12:00',result['text'])
        self.assertIn('9:00 AM',result['text'])

    def test_floor_question_instead_of_scan_or_department_list(self):
        for text in ['मुझे radiology department में जाना है, कौन से floor पे है?', 'Which floor is Radiology on?',
                     'Radiology kis floor pe hai?', 'रेडियोलॉजी किस मंजिल पर है?']:
            response = self.replay([text])[-1]
            self.assertIn('First Floor, South Wing',response['text'])
            self.assertEqual(response['state'],'intent')
            self.assertNotIn('Cardiology',response['text'])
