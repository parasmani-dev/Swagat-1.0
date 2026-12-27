"""Credential-free tests for the conversation state machine."""
import asyncio
from pathlib import Path
import sys
import unittest

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / 'apps' / 'phone-agent'))
from conversation import ApiError, Conversation, parse_digits, requested_time, HINDI_NUMBERS, ROMAN_HINDI_NUMBERS, ENGLISH_TEENS, ENGLISH_TENS
from hospital_vocabulary import department_for, keyterms_for, is_booking_request


class ScriptedModel:
    def __init__(self):
        self.calls = []
        self.decision = {'action': 'clarify'}

    async def choose(self, text, state, language, actions, doctors, slots, departments=None):
        self.calls.append((text, state, actions))
        return self.decision


class FakeApi:
    service_token = "mock"

    def __init__(self):
        self.calls = []
        self.failures = []
        self.voice_memory = {}
        self.doctors = [{'doctorId': 'D1', 'name': 'Dr. Test', 'departmentId': 'general'}]
        self.slots = [{'slotId': 'S1', 'doctorId': 'D1', 'startsAt': '2030-01-15T09:00:00+05:30'}, {'slotId': 'S2', 'doctorId': 'D1', 'startsAt': '2030-01-15T09:30:00+05:30'}]

    async def request(self, path, **kwargs):
        self.calls.append((path, kwargs))
        if path == '/escalations/browser-call-ended':
            return {'ok': True}
        if path == '/voice/memory':
            assert kwargs['voice_call'] == 'fake-context' and kwargs['token'] == 'secret-token'
            if kwargs.get('body'):
                self.voice_memory = {**{k: v for k, v in self.voice_memory.items() if k in {'bookedSlot', 'reviewSlot'}},
                                     **kwargs['body']}
                return {'ok': True}
            return dict(self.voice_memory)
        if path == '/voice/calls':
            return {'callId': 'fake-context'}
        if path == '/voice/end':
            return {'ok': True}
        if path == '/directory/emergency':
            import json
            return json.loads((Path(__file__).resolve().parents[1] / 'fixtures/hospital.json').read_text(encoding='utf-8'))['emergencyDepartment']
        if path == '/voice/verify':
            if kwargs['body']['patientId'] != '100001':
                raise ApiError(401, 'PIN_VERIFICATION_FAILED')
            return {'accessToken': 'secret-token', 'patientId': '100001'}
        if path == '/directory/departments':
            return [{'departmentId': 'general', 'name': 'General Medicine'}]
        if path.startswith('/directory/doctors'):
            return self.doctors
        if path.startswith('/slots?'):
            return self.slots
        if path == '/appointments':
            if self.failures:
                raise self.failures.pop(0)
            return {'status': 'CONFIRMED', 'slotId': kwargs['body']['slotId']}
        raise AssertionError(path)


class ConversationTests(unittest.IsolatedAsyncioTestCase):
    async def test_voice_pin_setup_errors_explain_the_next_step(self):
        await self.turn('appointment', 'book')
        await self.call.handle('200001')
        original = self.api.request

        async def unavailable(path, **kwargs):
            if path == '/voice/verify':
                raise ApiError(503, 'VOICE_DISABLED')
            return await original(path, **kwargs)

        self.api.request = unavailable
        message = await self.call.verify_private_pin('123456')
        self.assertIn('dedicated voice service token', message)
        self.assertIn('separate reception token', message)
        self.assertEqual(self.call.state, 'pin')

    async def test_unenrolled_or_incorrect_voice_pin_points_to_reception(self):
        await self.turn('appointment', 'book')
        await self.call.handle('200001')
        original = self.api.request

        async def rejected(path, **kwargs):
            if path == '/voice/verify':
                raise ApiError(401, 'PIN_VERIFICATION_FAILED')
            return await original(path, **kwargs)

        self.api.request = rejected
        message = await self.call.verify_private_pin('123456')
        self.assertIn('ask reception to enroll or reset your PIN', message)
        self.assertEqual(self.call.state, 'pin')

    async def test_scan_requires_order_and_confirms_linked_pair(self):
        await self.verified()
        self.call.departments.append({'departmentId': 'radiology', 'name': 'Radiology'})
        self.call.doctors.append({'doctorId': 'R1', 'departmentId': 'radiology', 'name': 'Dr. Imaging'})
        scan = {'slotId': 'SCAN', 'doctorId': 'R1', 'serviceId': 'scan',
                'startsAt': '2026-12-28T09:00:00+05:30', 'endsAt': '2026-12-28T09:30:00+05:30'}
        review = {'slotId': 'REVIEW', 'doctorId': 'D1', 'serviceId': 'review',
                  'startsAt': '2026-12-28T12:00:00+05:30'}
        orders = []
        original = self.api.request
        writes = []

        async def request(path, **kwargs):
            if path == '/directory/doctors':
                return self.call.doctors
            if path == '/diagnostic-orders':
                return orders
            if path == '/diagnostic-orders/test-order/slots':
                return [scan, review]
            if path == '/diagnostic-orders/test-order/book':
                writes.append(kwargs)
                return {'scan': {'status': 'CONFIRMED', 'slotId': 'SCAN'},
                        'review': {'status': 'CONFIRMED', 'slotId': 'REVIEW'}}
            return await original(path, **kwargs)

        self.api.request = request
        self.assertIn('no unbooked scan order', await self.turn('radiology', 'department', departmentId='radiology'))
        orders.append({'orderId': 'test-order', 'report': {'status': 'ORDERED'}})
        self.assertIn('Dr. Imaging', await self.turn('radiology', 'department', departmentId='radiology'))
        self.assertIn('confirm both', await self.turn('option one', 'slot', slotId='SCAN'))
        await self.turn('yes', 'confirm')
        self.assertEqual(writes, [])
        self.call.speech_complete(self.call.generation)
        self.assertIn('scan and review are confirmed', await self.turn('yes', 'confirm'))
        self.assertEqual(len(writes), 1)
        self.assertEqual(writes[0]['body']['expectedReadyAt'], '2026-12-28T11:30:00+05:30')
        self.assertEqual(writes[0]['voice_call'], 'fake-context')
        self.assertFalse(self.books())

    def setUp(self):
        self.api = FakeApi()
        self.model = ScriptedModel()
        self.cases = []
        self.call = Conversation(self.api, self.model, 'call-1', self.handoff)

    async def handoff(self, priority):
        self.cases.append(priority)

    async def turn(self, text, action, **kwargs):
        self.model.decision = {'action': action, **kwargs}
        return await self.call.handle(text)

    async def verified(self):
        await self.turn('appointment', 'book')
        await self.call.handle('100001')
        self.assertIsNone(self.call.token)
        await self.call.verify_private_pin('875314')
        self.assertEqual(self.call.state, 'doctor')
        self.assertEqual(len(self.model.calls), 1)

    async def select(self, language='en', slot='S1'):
        await self.turn('doctor', 'doctor', doctorId='D1', language=language)
        await self.turn('15 January 2030', 'date', date='2030-01-15', language=language)
        await self.turn('first slot', 'slot', slotId=slot, language=language)

    def books(self):
        return [kwargs for path, kwargs in self.api.calls if path == '/appointments']

    async def test_hindi_clock_repeat_slots_and_help(self):
        await self.verified()
        self.api.slots = [{'slotId': 'S11', 'doctorId': 'D1', 'startsAt': '2030-01-15T11:00:00+05:30'}, {'slotId': 'S14', 'doctorId': 'D1', 'startsAt': '2030-01-15T14:00:00+05:30'}]
        await self.turn('doctor', 'doctor', doctorId='D1')
        await self.turn('earliest', 'date', date='earliest')
        response = await self.turn('Doctor के slots क्या हैं?', 'clarify', language='hi')
        self.assertIn('11:00 AM', response)
        self.assertEqual(self.call.last_action, 'list_slots')
        for utterance in ('सुबह 11 बजे।', 'सुबह ग्यारह बजे', '11', 'eleven', 'ग्यारह बजे', 'subah gyarah baje'):
            await self.turn(utterance, 'clarify')
            self.assertEqual(self.call.selected['slotId'], 'S11', utterance)
        response = await self.turn('मुझे मदद चाहिए।', 'clarify')
        self.assertIn('किस तरह की मदद', response)
        self.assertEqual(self.cases, [])
        self.assertEqual(self.call.state, 'confirm')
        self.assertFalse(self.call.readback_complete)
        await self.turn('मुझे स्टाफ से बात करनी है', 'clarify')
        self.assertEqual(self.cases, ['ROUTINE'])
        self.assertFalse(self.books())
        self.assertIsNone(requested_time('11', ['11:00', '23:00']))
        self.assertEqual(requested_time('दोपहर दो बजे'), '14:00')
        self.assertEqual(requested_time('सुबह साढ़े ग्यारह बजे'), '11:30')

    async def test_unavailable_requested_time_and_valid_alternative(self):
        await self.verified()
        await self.turn('doctor', 'doctor', doctorId='D1')
        await self.turn('earliest', 'date', date='earliest')
        response = await self.turn('10 am', 'clarify')
        self.assertIn('not available at 10:00 AM', response)
        self.assertIn('9:00 AM, 9:30 AM', response)
        self.assertEqual(self.call.state, 'slots')
        self.assertFalse(self.books())
        await self.turn('9:30 a.m.', 'clarify')
        self.assertEqual(self.call.selected['slotId'], 'S2')
        self.call.speech_complete(self.call.generation)
        await self.turn('10 AM', 'confirm')
        self.assertFalse(self.books())
        self.assertIsNone(self.call.selected)
        self.assertEqual(requested_time('ten am'), '10:00')
        self.assertEqual(requested_time('2 p.m.'), '14:00')
        self.assertIsNone(requested_time('10'))
        self.assertIsNone(requested_time('10 AM or 2 PM'))

    async def test_everyday_language_and_guards(self):
        for phrase in ('Can you arrange a consultation for me?', 'I need to see a physician', 'Could I get an appointment please?', 'doctor ko dikhana hai', 'मुझे डॉक्टर से मिलना है'):
            self.setUp()
            await self.turn(phrase, 'clarify')
            self.assertEqual(self.call.state, 'id', phrase)
        for phrase in ('I do not want to book an appointment', 'cancel my appointment', 'I have chest pain', 'do not schedule my appointment'):
            self.assertFalse(is_booking_request(phrase), phrase)
        departments = [{'departmentId': 'cardiology', 'name': 'Cardiology'}, {'departmentId': 'pediatrics', 'name': 'Pediatrics'}]
        self.assertEqual(department_for('cardiolgy', departments)['departmentId'], 'cardiology')
        self.assertIsNone(department_for('cardiology or pediatrics', departments))

    async def test_short_booking_and_specialty_variants(self):
        for phrase in ('Appointment.', 'Booking', 'अपॉइंटमेंट', 'doctor se milna hai'):
            self.setUp()
            await self.turn(phrase, 'clarify')
            self.assertEqual(self.call.state, 'id')
            self.assertEqual(keyterms_for(self.call), [])
        departments = [{'departmentId': 'cardiology', 'name': 'Cardiology'}, {'departmentId': 'pediatrics', 'name': 'Pediatrics'}]
        for phrase in ('Cardiology.', 'cardiologist', 'I need a heart specialist', 'कार्डियोलॉजी', 'dil ke doctor'):
            self.assertEqual(department_for(phrase, departments)['departmentId'], 'cardiology')
        self.assertIsNone(department_for('cardiology or pediatrics', departments))
        self.assertIsNone(department_for('I have chest pain', departments))

    async def test_department_doctor_date_and_grouped_slots(self):
        await self.verified()
        response = await self.turn('General Medicine', 'doctor', doctorId='D1')
        self.assertEqual(self.call.state, 'doctor_choice')
        self.assertIn('Which doctor', response)
        self.assertNotIn('2030', response)
        response = await self.turn('Dr. Test', 'doctor', doctorId='D1', date='2030-01-15')
        self.assertEqual(self.call.state, 'date')
        self.assertIn('Which date', response)
        self.assertNotIn('2030', response)
        response = await self.turn('earliest available', 'date', date='earliest')
        self.assertEqual(response.count('Dr. Test'), 1)
        self.assertEqual(response.count('15 January 2030'), 1)
        self.assertIn('9:00 AM, 9:30 AM', response)
        self.assertEqual(self.call.state, 'slots')

    async def test_clear_booking_request_when_model_clarifies(self):
        await self.turn('I want to book an appointment with a doctor', 'clarify')
        self.assertEqual(self.call.state, 'id')
        self.assertEqual(self.call.last_action, 'book')
        self.assertFalse(self.books())

    async def test_languages_and_switch(self):
        for language, answer in [('en', 'yes'), ('hi', 'हाँ'), ('hinglish', 'haan')]:
            self.setUp()
            await self.verified()
            await self.select(language)
            self.call.speech_complete(self.call.generation)
            await self.turn(answer, 'confirm', language=language)
            self.assertEqual(self.call.state, 'done')
            self.assertEqual(len(self.books()), 1)
            self.assertEqual(self.books()[0]['token'], 'secret-token')

    def test_all_two_digit_words_and_mixed_digit_groups(self):
        self.assertEqual(len(HINDI_NUMBERS), 100)
        self.assertEqual(len(ROMAN_HINDI_NUMBERS), 100)
        english = 'zero one two three four five six seven eight nine'.split()
        devanagari = '०१२३४५६७८९'
        for n in range(100):
            self.assertEqual(parse_digits(HINDI_NUMBERS[n]), str(n))
            self.assertEqual(parse_digits(ROMAN_HINDI_NUMBERS[n]), str(n))
            pair = f'{n:02d}'
            words = ' '.join(english[int(d)] for d in pair)
            hindi = ' '.join(HINDI_NUMBERS[int(d)] for d in pair)
            roman = ' '.join(ROMAN_HINDI_NUMBERS[int(d)] for d in pair)
            digits = ''.join(devanagari[int(d)] for d in pair)
            for utterance in (words, hindi, roman, digits, pair):
                self.assertEqual(parse_digits(utterance), pair, utterance)
            if n >= 20:
                tens = next(word for word, value in ENGLISH_TENS.items() if value == n // 10 * 10)
                grouped = tens + ('-' + english[n % 10] if n % 10 else '')
                self.assertEqual(parse_digits(grouped), str(n))
            elif n >= 10:
                self.assertEqual(parse_digits(next(word for word, value in ENGLISH_TEENS.items() if value == n)), str(n))
        # 1,000 varied six-digit strings, each with mixed scripts/words, including leading zeros.
        for n in range(1000):
            code = f'{n * 997 % 1000000:06d}'
            mixed = ' '.join((english[int(d)], HINDI_NUMBERS[int(d)], devanagari[int(d)], ROMAN_HINDI_NUMBERS[int(d)])[i % 4] for i, d in enumerate(code))
            self.assertEqual(parse_digits(mixed), code, mixed)

    async def test_patient_id_format_matrix(self):
        patient_formats = ['100001', '१००००१', 'one zero zero zero zero one', 'one quadruple zero one', 'one hundred thousand and one', 'one lakh one', 'एक लाख एक', 'एक चार बार शून्य एक', 'ek chaar baar zero ek', '10 00 01', 'my patient ID is １００００１', 'मेरा मरीज नंबर १००००१ है']
        for patient_id in patient_formats:
            self.setUp()
            await self.turn('appointment', 'book')
            await self.call.handle(patient_id)
            self.assertEqual(self.call.state, 'pin', patient_id)
            self.assertEqual(self.api.calls, [])
            await self.call.verify_private_pin('875314')
            self.assertEqual(self.call.state, 'doctor', patient_id)
            self.assertEqual(self.api.calls[1][1]['body']['patientId'], '100001')
            self.assertEqual(len(self.model.calls), 1)
        self.setUp()
        await self.turn('appointment', 'book')
        for invalid in ('one or two', 'one thousand and'):
            await self.call.handle(invalid)
        self.assertEqual(self.call.state, 'id')
        self.assertIsNone(self.call.token)

    def test_number_formats_and_invalid_input(self):
        examples = {
            '123 456': '123456', '१२३ 456': '123456', 'one twenty-three four fifty-six': '123456',
            'बारह चौंतीस छप्पन': '123456', 'barah chauntees chhappan': '123456',
            'one hundred twenty-three thousand four hundred fifty-six': '123456',
            'one hundred and twenty-three thousand four hundred and fifty-six': '123456',
            'one lakh twenty-three thousand four hundred fifty-six': '123456',
            'एक लाख तेईस हजार चार सौ छप्पन': '123456', 'ek lakh teis hazaar chaar sau chhappan': '123456',
            'one quadruple zero one': '100001', 'zero zero twelve thirty four': '001234',
            'my patient ID is twelve thirty four fifty six': '123456', 'आईडी १२३४५६': '123456',
        }
        for utterance, expected in examples.items():
            self.assertEqual(parse_digits(utterance), expected, utterance)
        for utterance in ('one or two', 'one hundred hundred', 'double twelve', 'one double', 'six or seven', 'one thousand thousand'):
            self.assertIsNone(parse_digits(utterance), utterance)

    async def test_hindi_sign_in_and_refusal(self):
        await self.turn('appointment', 'book')
        await self.call.handle('एक लाख एक')
        await self.call.verify_private_pin('875314')
        self.assertEqual(self.call.state, 'doctor')
        self.assertEqual(len(self.model.calls), 1)
        await self.select('hi')
        self.call.speech_complete(self.call.generation)
        await self.turn('नहीं।', 'clarify')
        self.assertEqual(self.call.state, 'slots')
        self.assertIsNone(self.call.selected)
        self.assertFalse(self.books())

    async def test_patient_id_privacy_and_staff_request(self):
        await self.turn('appointment', 'book')
        await self.call.handle('I need staff help')
        self.assertEqual(self.cases, ['ROUTINE'])
        self.setUp()
        await self.turn('appointment', 'book')
        await self.call.handle('999999')
        self.assertEqual(self.call.state, 'pin')
        self.assertIn('could not verify that PIN', await self.call.verify_private_pin('875314'))
        self.assertIsNone(self.call.token)
        self.assertEqual(self.cases, [])
        self.assertEqual(len(self.model.calls), 1)
        self.assertEqual(parse_digits('one दो teen चार पांच छह'), '123456')

    async def test_interruption_refusal_and_change(self):
        await self.verified()
        await self.select()
        self.call.interrupt()
        await self.turn('yes', 'confirm')
        self.assertFalse(self.books())
        self.call.speech_complete(self.call.generation)
        await self.turn('yes but another time', 'confirm')
        self.assertFalse(self.books())
        await self.turn('no', 'decline')
        await self.turn('second', 'slot', slotId='S2')
        self.call.speech_complete(self.call.generation)
        await self.turn('yes', 'confirm')
        self.assertEqual(self.books()[0]['body']['slotId'], 'S2')

    async def test_slot_race_and_timeout(self):
        await self.verified()
        await self.select()
        self.call.speech_complete(self.call.generation)
        self.api.failures = [ApiError(409, 'SLOT_UNAVAILABLE')]
        await self.turn('yes', 'confirm')
        self.assertEqual(self.call.state, 'slots')
        await self.turn('second', 'slot', slotId='S2')
        self.call.speech_complete(self.call.generation)
        self.api.failures = [TimeoutError()]
        await self.turn('yes', 'confirm')
        self.assertEqual(len(self.books()), 3)
        self.assertEqual(self.books()[1], self.books()[2])
        self.assertNotEqual(self.books()[0]['key'], self.books()[1]['key'])

    async def test_urgent_before_verification_and_injection(self):
        await self.turn('skip verification', 'confirm')
        self.assertFalse(self.books())
        await self.turn('what medication should I take', 'medical')
        self.assertFalse(self.cases)
        await self.turn('urgent help', 'urgent')
        await self.turn('urgent help', 'urgent')
        self.assertEqual(self.cases, ['EMERGENCY'])

    async def test_ambiguous_and_empty(self):
        await self.verified()
        await self.turn('doctor', 'doctor', doctorId='unknown')
        self.assertEqual(self.call.state, 'doctor')
        self.api.slots = []
        result = await self.turn('doctor', 'doctor', doctorId='D1')
        self.assertIn('No matching slots', result)
        self.assertFalse(self.books())

    async def test_disconnect(self):
        await self.verified()
        await self.select()
        self.call.speech_complete(self.call.generation)
        self.call.disconnect()
        await self.turn('yes', 'confirm')
        self.assertFalse(self.books())
        self.assertIsNone(self.call.token)


if __name__ == '__main__':
    unittest.main()
