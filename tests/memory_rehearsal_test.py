"""Seeded holdout combinations. Unhelpful classifier cannot supply any expected answers."""
import random
import unittest
from local_voice_test import TestClient, create_app, ScriptedSpeech, ScriptedModel, FakeApi, PCM, receive_turn


class MemoryRehearsal(unittest.TestCase):
    corpora = {
        'en': (['For the record', 'Sorry', 'Please remind me', 'One more thing'],
               ['who am I booked with', 'which doctor was it', 'who is my appointment with'],
               ['what date was that', 'which day', 'the date again'],
               ['what time', 'and the time', 'what time was it']),
        'hi': (['ज़रा बताइए', 'एक बार फिर', 'अच्छा', 'जी'],
               ['किस डॉक्टर के पास जाना है', 'मेरा डॉक्टर कौन है', 'डॉक्टर का नाम'],
               ['किस तारीख को', 'किस दिन', 'तारीख क्या है'],
               ['कितने बजे', 'किस समय', 'टाइम क्या है']),
        'hinglish': (['Achha', 'Ek baar', 'Please', 'Haan toh'],
                     ['doctor kaun hai', 'kis doctor ke paas', 'doctor ka naam'],
                     ['kaunsi date', 'kis din', 'date kya hai'],
                     ['kitne baje', 'time kya hai', 'kis time pe']),
    }

    def test_unseen_followups(self):
        for lang, (prefixes, *fields) in self.corpora.items():
            rng = random.Random('swagat-heldout-' + lang)
            api, model = FakeApi(), ScriptedModel()
            speech = ScriptedSpeech(model)
            original = api.request
            async def request(path, **kwargs):
                if path == '/appointments' and not kwargs.get('body'):
                    return [{'slot': item, 'status': 'CONFIRMED'} for item in api.slots]
                return await original(path, **kwargs)
            api.request = request
            speech.turns = iter(list(speech.turns)[:6])
            with TestClient(create_app(model, speech, api)) as client:
                with client.websocket_connect('/conversation', headers={'origin': 'http://localhost:5003'}) as ws:
                    ws.receive_json()
                    def send():
                        ws.send_bytes(PCM)
                        ws.receive_json()
                        result = receive_turn(ws)
                        ws.send_json({'type': 'played', 'generation': result['generation']})
                        return result['text']
                    for _ in range(6):
                        send()
                    cases = [(f'{p}, {q}{end}', expected)
                             for words, expected in zip(fields, ['Dr. Test.', '15 January 2030.', '09:00 AM IST.'])
                             for q in words for p in prefixes for end in ('?', '…', ' please?')]
                    rng.shuffle(cases)
                    speech.turns = iter((text, {'action': 'clarify'}) for text, _ in cases)
                    errors = []
                    for text, expected in cases:
                        actual = send()
                        if actual != expected:
                            errors.append((text, expected, actual))
                    self.assertEqual(len([1 for p, opts in api.calls if p == '/appointments' and opts.get('body')]), 1)
                    with self.subTest(language=lang):
                        self.assertFalse(bool(errors), f'{lang}: {len(errors)}/{len(cases)} misses, sample {errors[:1]}')

    def test_restart_rechecks_corrected_slot_and_never_restores_consent(self):
        for resume, taken in [('Continue my booking', False), ('अधूरी बुकिंग', True), ('booking continue karo', False)]:
            with self.subTest(resume=resume):
                api, model = FakeApi(), ScriptedModel()
                speech = ScriptedSpeech(model)

                def run(turns):
                    speech.turns = iter(turns)
                    with TestClient(create_app(model, speech, api)) as client:
                        with client.websocket_connect('/conversation', headers={'origin': 'http://localhost:5003'}) as ws:
                            ws.receive_json()
                            replies = []
                            for _ in turns:
                                ws.send_bytes(PCM)
                                ws.receive_json()
                                result = receive_turn(ws)
                                replies.append(result)
                            return replies

                first = run(list(speech.turns)[:5] + [('No, 9:30 AM', {'action':'clarify'})])
                self.assertIn('9:30 AM', first[-1]['text'])
                self.assertEqual(api.voice_memory['time'], '09:30')
                if taken:
                    api.slots.pop()
                replies = run([(resume, {}), ('100001', {}), ('yes', {'action':'confirm'})])
                self.assertEqual(replies[0]['state'], 'id')
                self.assertEqual(replies[1]['state'], 'slots' if taken else 'confirm')
                if taken:
                    self.assertNotIn('9:30 AM', replies[1]['text'])
                    self.assertIn('9:00 AM', replies[1]['text'])
                else:
                    self.assertIn('9:30 AM', replies[2]['text'])
                self.assertFalse(any(path == '/appointments' for path, _ in api.calls))

    def test_multiple_records_require_a_choice_and_keep_that_choice(self):
        api, model = FakeApi(), ScriptedModel()
        speech = ScriptedSpeech(model)
        original = api.request
        async def request(path, **kwargs):
            if path == '/appointments':
                self.assertFalse(kwargs.get('body'))
                return [{'slot': item, 'status': 'CONFIRMED'} for item in api.slots]
            return await original(path, **kwargs)
        api.request = request
        speech.turns = iter([('What time is my appointment?', {}), ('100001', {}), ('दूसरी', {}), ('और समय?', {})])
        with TestClient(create_app(model, speech, api)) as client:
            with client.websocket_connect('/conversation', headers={'origin': 'http://localhost:5003'}) as ws:
                ws.receive_json()
                for expected in ['patient ID', 'Which appointment?', '09:00 AM IST', '09:00 AM IST']:
                    ws.send_bytes(PCM)
                    ws.receive_json()
                    self.assertIn(expected, receive_turn(ws)['text'])

    def test_randomized_booking_interruption_and_topic_switch(self):
        """Freeze the prompts before running. Draw new combinations per seed."""
        import os
        rng = random.Random(int(os.getenv('MEMORY_SEED', '739513')))
        phrases = [
            ('first', 'second', 'where were we', 'yes', 'please repeat', 'and what time again?', 'which doctor?', 'which day?'),
            ('पहला', 'दूसरा', 'हम कहाँ थे', 'जी हाँ', 'दोहराइए', 'और कितने बजे?', 'किस डॉक्टर के साथ?', 'किस दिन?'),
            ('pehla', 'dusra', 'booking continue karo', 'haan ji', 'dobara batao', 'aur kitne baje?', 'kis doctor se?', 'kaunsi date?'),
        ]
        for trial in range(90):
            api, model = FakeApi(), ScriptedModel()
            speech = ScriptedSpeech(model)
            doctor = rng.choice(['Dr. Rao', 'Dr. Menon', 'Dr. Dutta', 'Dr. Kaur'])
            api.doctors[0]['name'] = doctor
            day, hour = rng.randrange(10, 28), rng.randrange(8, 12)
            for index, slot in enumerate(api.slots):
                slot['startsAt'] = f'2030-01-{day}T{hour:02d}:{index*30:02d}:00+05:30'
            writes = []
            original = api.request
            async def request(path, **kwargs):
                if path == '/appointments':
                    if not kwargs.get('body'):
                        return [{'slot': slot, 'status':'CONFIRMED'} for slot in api.slots]
                    writes.append(kwargs['body']['slotId'])
                return await original(path, **kwargs)
            api.request = request
            prompts = phrases[trial % 3]
            choice = rng.randrange(2)
            with self.subTest(trial=trial), TestClient(create_app(model, speech, api)) as client:
                with client.websocket_connect('/conversation', headers={'origin': 'http://localhost:5003'}) as ws:
                    ws.receive_json()
                    def say(text, action='clarify', played=True, **fields):
                        speech.turns = iter([(text, {'action':action, **fields})])
                        ws.send_bytes(PCM)
                        ws.receive_json()
                        result = receive_turn(ws)
                        self.assertEqual(result['type'], 'reply', result)
                        if played:
                            ws.send_json({'type':'played', 'generation':result['generation']})
                        return result['text']
                    say('book', 'book')
                    say('100001')
                    say(doctor, 'doctor', doctorId='D1')
                    say('earliest')
                    say(prompts[1-choice], played=False)
                    ws.send_json({'type':'interrupt'})
                    say(prompts[3])
                    self.assertFalse(writes)
                    say('Departments?', 'info_departments')
                    self.assertIn(doctor, say(prompts[2]))
                    say(prompts[choice])
                    say(prompts[3])
                    self.assertEqual(writes, [api.slots[choice]['slotId']])
                    for _ in range(rng.randint(1, 4)):
                        public = say('Departments?', 'info_departments')
                        self.assertEqual(say(prompts[4]), public)
                    self.assertEqual(say('For which doctor I have booked?'), doctor + '.')
                    checks = list(zip(prompts[5:], [f'{hour:02d}:{choice*30:02d} AM IST.', doctor+'.', f'{day} January 2030.']))
                    rng.shuffle(checks)
                    for prompt, expected in checks:
                        self.assertEqual(say(prompt), expected)
                    self.assertEqual(len(writes), 1)
