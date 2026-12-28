from local_voice_test import FakeApi, PCM, ScriptedModel, ScriptedSpeech, TestClient, create_app, receive_turn
from conversation import ApiError
import unittest


class ReviewApi(FakeApi):
    def __init__(self, mode):
        super().__init__()
        self.mode = mode
        self.writes = []
        self.order = dict(orderId='one', scan=dict(status='CONFIRMED', slotId='scan'),
                          review=dict(status='CONFIRMED', slotId='old'),
                          report=dict(status='DELAYED', expectedReadyAt='2026-12-28T15:00:00+05:30'),
                          reviewApproval=dict(status='AWAITING_PATIENT', approvalId='fresh', originalSlotId='old'))

    async def request(self, path, **kwargs):
        if not path.startswith('/diagnostic-orders'):
            return await super().request(path, **kwargs)
        assert kwargs['token'] and kwargs['voice_call']
        if path == '/diagnostic-orders':
            if self.mode == 'blocked':
                self.order['requiresStaffFollowUp'] = True
            if self.mode == 'safe':
                self.order['reviewApproval'] = None
            if self.mode == 'multiple':
                return [self.order, self.order]
            return [] if self.mode == 'missing' else [self.order]
        if path.endswith('/visit-options'):
            if self.mode == 'empty' or self.mode == 'race' and self.writes:
                return []
            return [dict(scan=self.order['scan'], approvalId='fresh',
                         originalReview=dict(slotId='old', startsAt='2026-12-28T14:00:00+05:30'),
                         review=dict(slotId=str(h), startsAt=f'2026-12-28T{h}:00:00+05:30')) for h in (17,15,16)]
        assert path == '/diagnostic-orders/one/review/reschedule'
        assert kwargs['body'] == dict(slotId='16', approvalId='fresh', confirmedByPatient=True)
        self.writes.append(kwargs['key'])
        if self.mode == 'race':
            raise ApiError(409, 'SLOT_UNAVAILABLE')
        if self.mode == 'timeout' and len(self.writes) == 1:
            raise TimeoutError()
        return dict(self.order, review=dict(status='CONFIRMED', slotId='16'))


class ReviewTests(unittest.TestCase):
    def test_browser_review(self):
        for mode in ('approve', 'decline', 'interrupt', 'race', 'timeout', 'empty', 'hindi', 'hinglish', 'missing', 'multiple', 'safe', 'blocked'):
            with self.subTest(mode=mode):
                api = ReviewApi(mode)
                model = ScriptedModel()
                speech = ScriptedSpeech(model)
                speech.turns = iter((s,{}) for s in [
                    'रिपोर्ट लेट है' if mode=='hindi' else 'report late hai review shift karo' if mode=='hinglish' else 'My scan report is delayed', '100001',
                    'No' if mode=='decline' else 'हाँ' if mode=='hindi' else 'haan ji' if mode=='hinglish' else 'Yes'])
                with TestClient(create_app(model, speech, api)) as client:
                    with client.websocket_connect('/conversation', headers={'origin':'http://127.0.0.1:5003'}) as ws:
                        ws.receive_json()
                        def turn():
                            ws.send_bytes(PCM)
                            ws.receive_json()
                            return receive_turn(ws)
                        self.assertEqual(turn()['state'], 'id')
                        offer = turn()
                        self.assertFalse(api.writes)
                        if mode in ('missing', 'multiple', 'safe', 'blocked'):
                            self.assertEqual(offer['state'], 'done')
                            continue
                        if mode == 'empty':
                            self.assertIn('No replacement', offer['text'])
                            continue
                        self.assertIn('04:00 PM', offer['text'])
                        ws.send_json({'type':'interrupt'} if mode=='interrupt' else {'type':'played','generation':offer['generation']})
                        reply = turn()
                        if mode in ('interrupt','decline'):
                            self.assertFalse(api.writes)
                        elif mode == 'race':
                            self.assertIn('kept', reply['text'])
                        else:
                            self.assertEqual(len(set(api.writes)), 1)
                            self.assertIn('04:00 PM', reply['text'])
                            self.assertEqual(reply['state'], 'done')
