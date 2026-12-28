"""Browser-only call context. Persist allowlisted booking facts, never verbatim turns."""
import asyncio
import logging
import re
from urllib.parse import urlencode

from conversation import ApiError, normalized, requested_time

logger = logging.getLogger(__name__)


class CallMemory:
    def __init__(self):
        self.saved = {}
        self.unavailable = False
        self.last_sent = None
        self.last_field = None
        self.pending_prompt = None
        self.resume_requested = False
        self.options = ()
        self.record = ()

    async def exchange(self, call, body=None):
        if not call.token or not call.voice_call:
            return None
        try:
            return await asyncio.wait_for(call.api.request(
                '/voice/memory', body=body, token=call.token, voice_call=call.voice_call), timeout=2)
        except (ApiError, OSError, ValueError):
            # Failure to save a preference must never change the booking outcome.
            logger.warning('Voice memory unavailable')
            return None

    async def load(self, call):
        result = await self.exchange(call)
        self.unavailable = result is None
        self.saved = result or {}
        call.questions.prior_booking = tuple(self.saved[k] for k in ('bookedSlot', 'reviewSlot') if self.saved.get(k))

    async def checkpoint(self, call, booked):
        if not call.token or call.state not in {'doctor_choice', 'date', 'slots', 'confirm', 'done'}:
            return
        if not booked and (call.state == 'done' or call.diagnostic_order):
            return
        data = {'stage': call.state}
        if not call.diagnostic_order:
            if call.doctor_id:
                data['doctorId'] = call.doctor_id
            if call.department_id:
                data['departmentId'] = call.department_id
            if call.selected_date:
                data['day'] = call.selected_date
            if call.selected and call.state in {'confirm', 'done'}:
                data['time'] = call.selected['startsAt'][11:16]
            elif call.preferred_time and (time := requested_time(call.preferred_time)):
                data['time'] = time
        if booked:
            data.update(zip(('bookedSlot', 'reviewSlot'), call.last_confirmed_slot_ids))
        if data != self.last_sent and await self.exchange(call, data):
            self.last_sent = data

    async def resume(self, call, today):
        """Rebuild an unfinished consultation using fresh directory and slot data."""
        self.resume_requested = not call.token
        if self.resume_requested:
            call.state = 'id'
            return call.say('id')
        call.last_action = 'resume_booking'
        if self.unavailable:
            return call.say('failed')
        if not self.saved or self.saved.get('stage') == 'done':
            return {'en': 'No unfinished booking found. Which doctor or department?',
                    'hi': 'कोई अधूरी बुकिंग नहीं मिली। कौन सा डॉक्टर या विभाग चाहिए?',
                    'hinglish': 'Koi adhuri booking nahi mili. Kaun sa doctor ya department?'}[call.language]
        doctors = await call.api.request('/directory/doctors')
        doctor = next((d for d in doctors if d['doctorId'] == self.saved.get('doctorId')), None)
        if not doctor:
            group = [d for d in doctors if d['departmentId'] == self.saved.get('departmentId')]
            if not group:
                return call.say('verified')
            call.doctors, call.department_id, call.state = group, group[0]['departmentId'], 'doctor_choice'
            return ', '.join(d['name'] for d in group) + '. ' + {
                'en': 'Which doctor?', 'hi': 'कौन से डॉक्टर?', 'hinglish': 'Kaun se doctor?'}[call.language]
        if doctor['departmentId'] in {'radiology', 'emergency', 'emergency-doctors'}:
            return call.say('verified')
        slots = await call.api.request('/slots?' + urlencode({'doctorId': doctor['doctorId']}))
        call.doctors, call.doctor_id, call.department_id = doctors, doctor['doctorId'], doctor['departmentId']
        call.slots, call.offered_slots, call.selected = slots, [], None
        call.state, call.selected_date = 'date', None
        call.interrupt()
        day, time = self.saved.get('day'), self.saved.get('time')
        if not day or day < today.isoformat():
            call.preferred_time = time
            return doctor['name'] + (f' ({time})' if time else '') + '. ' + {
                'en': 'Which date?', 'hi': 'कौन सी तारीख?', 'hinglish': 'Kaunsi date?'}[call.language]
        call.state, call.selected_date = 'slots', day
        options = call.slot_options(day)
        matches = [s for s in slots if s['startsAt'].startswith(day) and s['startsAt'][11:16] == time]
        if time and len(matches) == 1:
            call.state, call.selected = 'confirm', matches[0]
            return call.readback()
        return (call.say('unavailable') + ' ' if time else '') + options

    def select_record(self, phrase):
        if not self.options:
            return False
        choices = (('one', 'first', 'पहली', 'पहला', 'pehli', 'pehla', '1'),
                   ('two', 'second', 'दूसरी', 'दूसरा', 'dusri', 'dusra', '2'),
                   ('three', 'third', 'तीसरी', 'तीसरा', 'teesri', 'teesra', '3'))
        for index, words in enumerate(choices[:len(self.options)]):
            if phrase.removeprefix('the ').removesuffix(' one') in words:
                self.record = (self.options[index],)
                self.options = ()
                return True
        return False

    def context(self, call):
        # Keep slot identifiers and private answers out of the conversational model.
        return {
            'previous_call': {k: v for k, v in self.saved.items()
                              if k in {'stage', 'doctorId', 'departmentId', 'day', 'time'}},
            'last_requested_field': self.last_field,
            'unanswered_booking_step': self.pending_prompt,
            'awaiting_confirmation': call.state == 'confirm' and bool(call.selected),
        }


def followup_field(text):
    """Resolve short fragments only under a personal appointment topic."""
    phrase = normalized(text)
    filler = (r'for the record|sorry|please|remind me|one more thing|tell me|and|also|the|'
              r'ज़रा बताइए|जरा बताइए|एक बार फिर|अच्छा|जी|और|मेरी|मेरा|'
              r'achha|accha|ek baar|haan toh|aur|mujhe|mera|meri')
    phrase = re.sub(r'^(?:(?:' + filler + r') )+', '', phrase)
    phrase = re.sub(r'(?: (?:please|again|batao|bata do|बताइए|फिर से|था|थी|है|hai|was it|was that))+$', '', phrase)
    fields = {
        'doctor': r'who am i (?:seeing|booked with)|who is my appointment with|which doctor|doctor(?: s)? name|with whom|'
                  r'(?:किस|kis) (?:doctor|डॉक्टर)(?: के पास(?: जाना)?| ke paas| से| se)?|'
                  r'(?:doctor|डॉक्टर) (?:का नाम|कौन|ka naam|kaun)|किससे(?: मिलना)?|कौन सा डॉक्टर',
        'date': r'(?:(?:which|what) )?(?:day|date)|तारीख(?: क्या| कौन सी| कौनसी)?|किस तारीख(?: को)?|किस दिन|'
                r'(?:kaunsi date|date kaunsi)|kis din|date kya',
        'time': r'(?:(?:which|what) )?time|kitne baje|कितने बजे|किस समय|समय|टाइम क्या|(?:time|timing) kya|kis time(?: pe)?',
        'summary': r'when (?:is it|exactly)|कब|kab|is it confirmed|पक्का हो गया|repeat|दोहराइए',
    }
    return next((field for field, pattern in fields.items() if re.fullmatch(pattern, phrase)), None)
