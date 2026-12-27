# /// script
# requires-python = ">=3.11"
# dependencies = ["fastapi", "uvicorn[standard]", "openai>=1.75,<3"]
# ///
"""Loopback-only microphone harness for the existing conversation and speech adapters."""
import asyncio
import base64
import json
import logging
import os
import re
from collections import deque
from call_memory import CallMemory, followup_field
from browser_requests import BOOK, EXCLUDE, location_reply, named_doctor, schedule_parts
from datetime import date, datetime, timedelta, timezone
from pathlib import Path
from uuid import uuid4

from fastapi import FastAPI, WebSocket, WebSocketDisconnect
from fastapi.responses import FileResponse
import uvicorn

from conversation import ApiError, Conversation, SwagatApi, DIGITS, parse_digits, normalized, requested_time
from hospital_vocabulary import department_for, keyterms_for
from hospital_questions import HospitalQuestions
from grounded_answers import GroundedAnswers
from emergency_directory import emergency_reply
from openai_voice import OpenAIConversation, OpenAIConversationError, create_openai_adapters


SAMPLE_RATE = 16000
MAX_AUDIO_BYTES = SAMPLE_RATE * 2 * 20
logger = logging.getLogger("uvicorn.error")


def safe_error(stage, error):
    # Provider bodies can include private input. Report only a validated status and error type.
    from sarvam_voice import SarvamSpeechError
    status = getattr(error, 'status_code', None)
    if isinstance(error, OpenAIConversationError):
        stage = 'OpenAI Chat Completions'
    elif isinstance(error, ApiError):
        stage = 'Swagat backend'
        status = error.status
    if isinstance(error, SarvamSpeechError):
        match = __import__('re').fullmatch(r'Sarvam HTTP (\d{3})', str(error))
        status = int(match.group(1)) if match else None
    if isinstance(status, int) and 400 <= status <= 599:
        detail = f'HTTP {status}'
        hint = {401: 'Check the API key.', 402: 'Check available provider credits.', 403: 'Check key permissions and model access.', 429: 'Check rate limits or provider credits.', 400: 'Check the configured model and request compatibility.', 404: 'Check model availability.'}.get(status, 'Check provider availability.')
    else:
        detail = type(error).__name__
        hint = 'Check the provider connection and configuration.'
    if isinstance(error, OpenAIConversationError) and status == 403:
        hint = 'Allow Chat completions requests and the configured conversation model in the OpenAI project.'
    elif isinstance(error, ApiError) and status == 403:
        hint = 'Check the local backend service or patient authorization.'
    logger.warning('%s failed (%s)', stage, detail)
    return f'{stage} failed ({detail}). {hint}'


def diagnostic_transcript(text, state):
    if state == 'id':
        return '[Patient ID hidden]'
    # Hide digit sequences and spoken digit words even when volunteered outside verification.
    if state in {'date', 'slots', 'confirm'}:
        # Short clock numbers are useful for local STT diagnostics; still remove long identifiers.
        return re.sub(r'(?<!\d)\d{5,}(?!\d)', '[number]', text)
    words = text.split()
    return ' '.join('[number]' if any(char.isnumeric() for char in word) or normalized(word) in DIGITS else word for word in words)


def unavailable_orthopedics_reply(text, conversation):
    if conversation.state not in {'doctor', 'doctor_choice', 'date', 'slots', 'confirm'}:
        return None
    if department_for('orthopedics', conversation.departments):
        return None
    phrase = normalized(text)
    alternatives = r'orthop(?:a?edics?|a?edist|ologist)|bone doctor|bone specialist|हड्डी के (?:doctor|डॉक्टर)|हड्डी का (?:doctor|डॉक्टर)|haddi (?:ke|ka) doctor|ऑर्थोपेडिक(?: डॉक्टर)?'
    if not re.fullmatch(r'(?:(?:i want to see|i need|मुझे|mujhe) )?(?:' + alternatives + r')(?: (?:को|चाहिए|chahiye|please))?', phrase):
        return None
    if re.search(r'[\u0900-\u097f]', phrase):
        conversation.language = 'hi'
    conversation.last_action = 'specialty_unavailable'
    conversation.interrupt()
    return {
        'en': 'Orthopedics is unavailable in this demo. Would you like to choose another department or speak to staff?',
        'hi': 'इस डेमो में हड्डी के डॉक्टर उपलब्ध नहीं हैं। क्या आप कोई दूसरा विभाग चुनना चाहेंगे या स्टाफ से बात करना चाहेंगे?',
        'hinglish': 'Is demo mein haddi ke doctor available nahi hain. Aap koi aur department choose karna chahenge ya staff se baat karenge?',
    }[conversation.language]


HOSPITAL_TIME = timezone(timedelta(hours=5, minutes=30))
MONTHS = 'January February March April May June July August September October November December'.split()
MONTH_PATTERN = '|'.join(name.lower() + '|' + name[:3].lower() for name in MONTHS)
ORDINALS = {'first': 'one', 'second': 'two', 'third': 'three', 'fourth': 'four',
            'fifth': 'five', 'eighth': 'eight', 'ninth': 'nine', 'twelfth': 'twelve',
            'twentieth': 'twenty', 'thirtieth': 'thirty'}


def hospital_today():
    return datetime.now(HOSPITAL_TIME).date()


def local_calendar_date(text, today):
    candidate = ' '.join(re.sub(r'(?<=[a-z])-(?=[a-z])', ' ', text.casefold())
                         .strip().rstrip('.!?।').replace(',', ' ').split())
    try:
        return date.fromisoformat(candidate)
    except ValueError:
        pass
    match = re.fullmatch(rf'(.+?)\s*({MONTH_PATTERN})(?:\s+(.+))?', candidate)
    if match:
        day_text, month_text, year_text = match.groups()
    else:
        match = re.fullmatch(rf'({MONTH_PATTERN})\s+(.+?)(?:\s+(\d{{4}}|twenty .+|two thousand .+))?', candidate)
        if not match:
            return None
        month_text, day_text, year_text = match.groups()
    day_text = re.sub(r'(?<=\d)(?:st|nd|rd|th)$', '', day_text.strip())
    day_text = ' '.join(ORDINALS.get(word, word.removesuffix('th')) for word in day_text.replace('-', ' ').split())
    day = parse_digits(day_text)
    if not day or len(day) > 2:
        return None
    month = next(i for i, name in enumerate(MONTHS, 1) if name.lower().startswith(month_text))
    year = today.year
    if year_text:
        if year_text.startswith('twenty '):
            remainder = parse_digits(year_text.removeprefix('twenty '))
            year_text = f'20{int(remainder):02d}' if remainder and len(remainder) <= 2 else year_text
        year_digits = parse_digits(year_text)
        if not year_digits or len(year_digits) != 4:
            return None
        year = int(year_digits)
    try:
        requested = date(year, month, int(day))
        if not year_text and requested < today:
            requested = date(year + 1, month, int(day))
        return requested
    except ValueError:
        return None


class LocalDateModel:
    def __init__(self, model, questions, clock=lambda: datetime.now(HOSPITAL_TIME)):
        self.model = model
        self.questions = questions
        self.clock = clock
        self.conversation = None
        self.last_booking_prompt = None
        self.recent_turns = deque(maxlen=10)
        self.pending_day = self.pending_time = self.pending_doctor = None

    async def choose(self, text, state, language, actions, doctors, slots, departments=None):
        phrase = normalized(text)
        if (state in {'doctor', 'doctor_choice', 'date', 'slots', 'confirm'}
                and not EXCLUDE.search(phrase) and not self.questions.pending_availability
                and not getattr(self.conversation, 'diagnostic_order', None)):
            today = self.clock().astimezone(HOSPITAL_TIME).date()
            day, time = schedule_parts(text, today, MONTHS, local_calendar_date)
            if day and (time or BOOK.search(phrase)) and not re.search(r'available|availability|उपलब्ध', phrase):
                doctor = named_doctor(phrase, doctors)
                lang = 'hi' if re.search(r'[ऀ-ॿ]', text) else language
                if doctor:
                    self.pending_day, self.pending_time = day, time
                    return {'action': 'doctor', 'doctorId': doctor['doctorId'], 'language': lang}
                if 'date' in actions and not re.search(r'\b(?:dr|doctor)\b|डॉक्टर', phrase):
                    return {'action': 'date', 'date': day, 'preferredTime': time, 'language': lang}
                if state in {'doctor', 'doctor_choice'}:
                    self.pending_day, self.pending_time = day, time
        decision = await self._choose(text, state, language, actions, doctors, slots, departments)
        if (state in {'intent', 'handoff', 'done'} and 'book' in actions and BOOK.search(phrase)
                and decision.get('action') in {'clarify', 'info_availability', 'info_booking_process'}
                and not EXCLUDE.search(phrase) and re.search(r'\b(?:book|booking|schedule)\b|बुक', phrase)
                and not re.search(r'\b(?:how|available|availability)\b|कैसे|उपलब्ध', phrase)):
            day, time = schedule_parts(text, self.clock().astimezone(HOSPITAL_TIME).date(), MONTHS, local_calendar_date)
            if day and time:
                return {'action': 'book', 'language': decision.get('language', language)}
        return decision

    async def _choose(self, text, state, language, actions, doctors, slots, departments=None):
        today = self.clock().astimezone(HOSPITAL_TIME).date()
        phrase = normalized(text)
        call = self.conversation
        if re.search(r'[ऀ-ॿ]', text):
            language = 'hi'
        if call and call.token and isinstance(self.questions, BrowserQuestions):
            saved = self.questions.memory.saved
            if state in {'doctor', 'doctor_choice'} and phrase in {
                    'same doctor', 'the same doctor', 'same doctor as last time', 'वही डॉक्टर', 'वही doctor', 'wahi doctor'}:
                doctor_id = call.doctor_id or saved.get('doctorId')
                if doctor_id and any(d['doctorId'] == doctor_id for d in doctors):
                    return {'action': 'doctor', 'doctorId': doctor_id, 'language': language}
                return {'action': 'clarify', 'language': language}
            if state == 'date' and phrase in {'same date', 'same day', 'उसी दिन', 'वही तारीख', 'wahi din'}:
                day = saved.get('day')
                if day and day >= today.isoformat() and any(s['startsAt'].startswith(day) for s in slots):
                    return {'action': 'date', 'date': day, 'language': language}
                return {'action': 'clarify', 'language': language}
        if state in {'intent', 'handoff'} and 'book' in actions and re.fullmatch(
                r'(?:hello )?मुझे booking करनी है मेरा (?:सर|सिर) दर्द हो रहा है', phrase):
            return {'action': 'book', 'language': language}
        if state == 'doctor_choice' and phrase in {'yeah', 'yep', 'yes', 'हाँ', 'हां', 'haan', 'ji', 'जी'}:
            return {'action': 'clarify_doctor_reference', 'language': language}
        relative = {'today': 0, 'aaj': 0, 'आज': 0, 'tomorrow': 1, 'day after tomorrow': 2,
                    'परसों': 2, 'परसो': 2, 'parso': 2, 'parson': 2}
        date_phrase = re.sub(r' (?:की|को|के लिए|ki|ko)$', '', phrase)
        same_time = re.fullmatch(r'(?:same time (?:on )?|उसी समय |usi time )(.+)', date_phrase)
        if same_time and call and 'date' in actions:
            previous_time = call.selected['startsAt'][11:16] if call.selected else call.preferred_time
            target = same_time[1]
            day = (today + timedelta(days=relative[target]) if target in relative
                   else local_calendar_date(target, today))
            if day and previous_time:
                return {'action': 'date', 'date': day.isoformat(), 'preferredTime': previous_time,
                        'language': language}
        if call and call.doctor_id and 'doctor' in actions and phrase in {
            'the other doctor', 'other doctor', 'the other one', 'दूसरे डॉक्टर', 'dusre doctor',
        }:
            alternatives = [d for d in doctors if d['doctorId'] != call.doctor_id]
            if len(alternatives) == 1:
                return {'action': 'doctor', 'doctorId': alternatives[0]['doctorId'], 'language': language}
            return {'action': 'clarify_doctor_reference', 'language': language}
        if date_phrase in relative:
            day = (today + timedelta(days=relative[date_phrase])).isoformat()
            pending = self.questions.pending_availability
            if pending and 'info_availability' in actions:
                return {**pending, 'action': 'info_availability', 'date': day, 'language': language}
            if 'date' in actions and state in {'date', 'slots', 'confirm'}:
                return {'action': 'date', 'date': day, 'language': language}
        named = re.fullmatch(r'(?:dr|doctor) (.+)', phrase)
        if named and 'doctor' in actions:
            matches = [d for d in doctors if named[1] in {
                normalized(d['name']).removeprefix('dr '),
                normalized(d['name']).removeprefix('dr ').split()[0],
            }]
            if len(matches) == 1:
                return {'action': 'doctor', 'doctorId': matches[0]['doctorId'], 'language': language}
        department = department_for(text, departments or [])
        if ('department' in actions and department and department['departmentId'] == 'orthopedics'
                and not re.search(r'\b(?:not|instead of|where|when|how many|available|open|hours)\b|नहीं|कहाँ|कितने|उपलब्ध|क्या', phrase)):
            return {'action': 'department', 'departmentId': department['departmentId'], 'language': language}
        ordinal = {'first': 0, 'पहला': 0, 'पहली': 0, 'pehla': 0, 'pehli': 0,
                   'second': 1, 'दूसरा': 1, 'दूसरी': 1, 'doosra': 1, 'dusra': 1,
                   'third': 2, 'तीसरा': 2, 'तीसरी': 2, 'teesra': 2}
        choice = ordinal.get(re.sub(r' (?:one|doctor|slot|वाला|वाली)$', '', phrase.removeprefix('the ')))
        if state == 'doctor_choice' and choice is not None and choice < len(doctors):
            return {'action': 'doctor', 'doctorId': doctors[choice]['doctorId'], 'language': language}
        if state in {'slots', 'confirm'} and choice is not None:
            if choice < len(slots):
                return {'action': 'slot', 'slotId': slots[choice]['slotId'], 'language': language}
            return {'action': 'list_slots', 'language': language}
        corrected = re.sub(r'^(?:(?:no|नहीं|nahi|nahin)[,\s]+)+', '', text.strip(), flags=re.I)
        if state in {'slots', 'confirm'} and requested_time(corrected, [slot['startsAt'][11:16] for slot in slots]):
            # The booking flow checks the time against all of the selected doctor's slots.
            return {'action': 'clarify', 'language': language, 'requestedTimeText': corrected}
        if state in {'date', 'slots', 'confirm'}:
            candidate = corrected.casefold().replace(',', ' ').strip()
            candidate = re.sub(r'^(?:(?:can|could) you book(?: my appointment)? (?:on|for) |(?:on|for) )', '', candidate)
            weekday = re.fullmatch(r'(?:(?:next|this|agla|agale|अगले|अगला)\s+)?(monday|tuesday|wednesday|thursday|friday|saturday|sunday|सोमवार|मंगलवार|बुधवार|गुरुवार|शुक्रवार|शनिवार|रविवार)(?:\s+(.+))?', normalized(candidate))
            if weekday:
                names = 'monday tuesday wednesday thursday friday saturday sunday सोमवार मंगलवार बुधवार गुरुवार शुक्रवार शनिवार रविवार'.split()
                offset = (names.index(weekday[1]) % 7 - today.weekday()) % 7
                if not offset and phrase.startswith(('next ', 'agla ', 'agale ', 'अगले ', 'अगला ')):
                    offset = 7
                time = weekday[2]
                if time:
                    time = re.sub(r'(\d) (\d{2})(?!\d)', r'\1:\2', time)
                if time is None or requested_time(time) or re.fullmatch(r'\d{1,2}:\d{2}', time):
                    return {'action': 'date', 'date': (today + timedelta(days=offset)).isoformat(),
                            'preferredTime': time, 'language': 'hi' if re.search(r'[ऀ-ॿ]', text) else language}
            if requested := local_calendar_date(candidate, today):
                pending = self.questions.pending_availability
                if pending and 'info_availability' in actions:
                    return {**pending, 'action': 'info_availability', 'date': requested.isoformat(),
                            'language': language}
                return {'action': 'date', 'date': requested.isoformat(), 'language': language}
        if state in {'doctor', 'doctor_choice', 'date', 'slots'}:
            name, separator, time = phrase.partition(' at ')
            time_text = text.casefold().partition(' at ')[2].strip()
            if not separator:
                time_text = re.sub(r'^(?:can|could) you book(?: my appointment)? at ', '', text.casefold())
            if (requested_time(time_text, ['09:00']) or
                    re.fullmatch(r'\d{1,2}:\d{2}[.!?]?', time_text)):
                if separator:
                    name = name.removeprefix('dr ').removeprefix('doctor ')
                    matches = [d for d in doctors if name and (
                        normalized(d['name']).removeprefix('dr ') == name or
                        normalized(d['name']).removeprefix('dr ').split()[0] == name)]
                    if len(matches) == 1:
                        return {'action': 'doctor', 'doctorId': matches[0]['doctorId'], 'preferredTime': time_text}
                if state == 'date' and (not separator or name.startswith(('can you book', 'could you book'))):
                    return {'action': 'preferred_time', 'preferredTime': time_text}
        if 'date' in actions and not self.questions.pending_availability:
            if normalized(text) in {'earliest', 'earliest available', 'earliest available date', 'the earliest available date'}:
                return {'action': 'date', 'date': 'earliest', 'language': language}
            requested = local_calendar_date(text, today)
            if requested:
                return {'action': 'date', 'date': requested.isoformat(), 'language': language}
        options = {}
        if isinstance(self.model, OpenAIConversation):
            options['context'] = {'topic': self.questions.previous,
                                  'focus': getattr(self.questions, 'focus', None),
                                  'confirmed_this_call': bool(call and call.last_confirmed_slot_ids),
                                  'previous_public_questions': self.questions.history[-3:],
                                  'availability_date': self.questions.availability_date,
                                  'availability_doctor_id': self.questions.availability_doctor,
                                  'awaiting_availability_date': bool(self.questions.pending_availability),
                                  'department': (self.questions.department or {}).get('name'),
                                  'offered_staff': self.questions.offer}
            if isinstance(self.questions, BrowserQuestions):
                options['context']['memory'] = self.questions.memory.context(call)
            if self.recent_turns:
                options['context']['recent_turns'] = list(self.recent_turns)
            if call and state in {'doctor', 'doctor_choice', 'date', 'slots', 'confirm', 'done'}:
                options['context']['booking'] = {
                    'stage': state,
                    'selected_doctor_id': call.doctor_id,
                    'selected_department_id': call.department_id,
                    'selected_date': call.selected_date,
                    'preferred_time': call.preferred_time,
                    'slot_under_confirmation': call.selected if state == 'confirm' else None,
                    'last_booking_prompt': self.last_booking_prompt,
                }
        if state not in {'intent', 'doctor'}:
            actions = [action for action in actions if action != 'resume_previous_booking']
        return await self.model.choose(text, state, language, actions, doctors, slots, departments=departments, **options)

    async def carry_booking(self, call, text, reply):
        """Carry supplied fields across identity and doctor selection without confirming."""
        if call.last_action == 'book' and call.state in {'id', 'doctor'}:
            self.pending_day = self.pending_time = self.pending_doctor = None
            if not EXCLUDE.search(normalized(text)) and not call.diagnostic_order:
                today = self.clock().astimezone(HOSPITAL_TIME).date()
                self.pending_day, self.pending_time = schedule_parts(text, today, MONTHS, local_calendar_date)
                if self.pending_day or self.pending_time or re.search(r'\bdr\b|डॉक्टर', normalized(text)):
                    doctors = await call.api.request('/directory/doctors')
                    self.pending_doctor = named_doctor(normalized(text), doctors)
        if call.state == 'doctor' and call.token and self.pending_doctor:
            doctor, self.pending_doctor = self.pending_doctor, None
            if any(d['doctorId'] == doctor['doctorId'] for d in call.doctors):
                reply = await call.handle(doctor['name'])
        if call.state == 'date' and call.last_action == 'doctor' and call.doctor_id:
            day, time = self.pending_day, self.pending_time
            self.pending_day = self.pending_time = None
            if time:
                call.preferred_time = time
            if day:
                reply = await call.handle(day)
        return reply


def booking_clarification(call):
    if call.state == 'confirm' and call.selected:
        call.interrupt()
        return call.readback()
    doctor = next((row['name'] for row in call.doctors if row['doctorId'] == call.doctor_id), None)
    if call.state == 'date' and doctor:
        return {
            'en': f'Which date should I check for {doctor}?',
            'hi': f'{doctor} के लिए कौन सी तारीख देखूँ?',
            'hinglish': f'{doctor} ke liye kaunsi date check karun?',
        }[call.language]
    if call.state == 'slots' and call.offered_slots:
        return call.slot_options(call.selected_date)
    if call.state == 'doctor_choice' and call.doctors:
        names = ', '.join(row['name'] for row in call.doctors)
        question = {'en': 'Which doctor would you prefer?', 'hi': 'आप किस डॉक्टर को चुनना चाहेंगे?',
                    'hinglish': 'Aap kaun se doctor ko prefer karenge?'}[call.language]
        return f'{names}. {question}'
    if call.state == 'doctor':
        return call.say('verified')
    return None


def asks_for_appointment_history(text):
    phrase = normalized(text)
    if personal_booking_detail(phrase):
        return True
    return bool(re.search(r'appointment|booking|अपॉइंटमेंट|अपॉइंटमेन्ट|बुकिंग', phrase)
                and re.search(r'last|previous|history|just booked|did i book|पिछल|पहले|अभी|pichl|abhi', phrase))


def personal_booking_detail(phrase):
    if re.search(r'\b(?:cancel|reschedule|change|available|availability|can i|should i|new booking|can you book|could you book|want to book|staff|nurse)\b|बदल|रद्द|उपलब्ध|स्टाफ|नर्स', phrase):
        return None
    appointment = re.search(r'\b(?:appointment|booking|booked)\b|अपॉइंटमेंट|अपॉइंटमेन्ट|बुकिंग', phrase)
    owner = re.search(r'\b(?:my|i|meri|mera|mere|maine)\b|मेरी|मेरा|मेरे|मैंने', phrase)
    if not appointment or not owner:
        return None
    fields = {
        'doctor': r'\b(?:which doctor|who did i book|kis doctor|kaun se doctor)\b|किस (?:doctor|डॉक्टर|चिकित्सक)|कौन से (?:doctor|डॉक्टर)',
        'date': r'\b(?:what date|which date|what day|which day|kis din)\b|किस तारीख|कौन सी तारीख|किस दिन',
        'time': r'\b(?:what time|which time|kitne baje)\b|कितने बजे|किस समय',
    }
    fields['doctor'] += r'|who (?:am i seeing|am i booked with|is my doctor|is my appointment with)|doctor (?:kaun|ka naam)|डॉक्टर का नाम'
    fields['time'] += r'|kis time|किस टाइम'
    fields['date'] += r'|kaunsi date|किस दिनांक'
    found = [field for field, pattern in fields.items() if re.search(pattern, phrase)]
    if found:
        return found[0] if len(found) == 1 else 'summary'
    if re.search(r'\b(?:when|details|confirmed|remind|status|kab|batao)\b|कब|जानकारी|बताइए|बताओ', phrase):
        return 'summary'
    return None


def same_call_booking_detail(text):
    phrase = normalized(text)
    if detail := personal_booking_detail(phrase):
        return detail
    if re.search(r'\b(?:for which doctor (?:i have|did i|have i) book(?:ed)?|which doctor (?:did i book|is my appointment with))\b', phrase):
        return 'doctor'
    if (re.search(r'(?:मेरे|मेरी|मेरा|meri|mera) (?:appointment|अपॉइंटमेंट|booking|बुकिंग)', phrase)
            and re.search(r'किस (?:doctor|डॉक्टर) से|kis doctor se', phrase)):
        return 'doctor'
    patterns = {
        'doctor': r'which doctor(?: was (?:that|it))?|who (?:did i book with|was that)|कौन से डॉक्टर|किस डॉक्टर के साथ',
        'date': r'(?:what|which) (?:day|date)(?: (?:was (?:that|it)|again))?|कौन सी तारीख|किस दिन',
        'time': r'(?:what|which) time(?: (?:was (?:that|it)|again))?|कितने बजे|किस समय|kitne baje',
        'summary': r'repeat (?:that|the booking|my appointment)|what did i (?:just )?book|फिर से बताइए|dobara batao',
    }
    if field := followup_field(text):
        return field
    return next((detail for detail, pattern in patterns.items() if re.fullmatch(pattern, phrase)), None)


async def previous_appointment(call, api, *, detail=None):
    rows = await api.request('/appointments', token=call.token, voice_call=call.voice_call)
    scheduled = [row for row in rows if (row.get('slot') or {}).get('startsAt')]
    if not scheduled:
        return {'en': 'I found no appointments in your records.',
                'hi': 'आपके रिकॉर्ड में कोई अपॉइंटमेंट नहीं मिली।',
                'hinglish': 'Aapke records mein koi appointment nahi mili.'}[call.language]
    memory = getattr(call.questions, 'memory', None)
    remembered = call.last_confirmed_slot_ids or getattr(call.questions, 'prior_booking', ()) or (memory and memory.record) or ()
    if not remembered and memory and len(scheduled) > 1:
        recent = sorted(scheduled, key=lambda row: datetime.fromisoformat(row['slot']['startsAt']), reverse=True)[:3]
        memory.options = tuple(row['slot']['slotId'] for row in recent)
        labels = [datetime.fromisoformat(row['slot']['startsAt']).astimezone(HOSPITAL_TIME).strftime('%d %b %Y, %I:%M %p')
                  for row in recent]
        return {'en': 'Which appointment? ', 'hi': 'कौन सी अपॉइंटमेंट? ', 'hinglish': 'Kaunsi appointment? '}[call.language] + '. '.join(
            f'{i}. {label}' for i, label in enumerate(labels, 1))
    matched = [row for row in scheduled if row['slot'].get('slotId') in remembered]
    if remembered and (len(matched) != len(remembered) or {row['slot']['slotId'] for row in matched} != set(remembered)):
        if not call.last_confirmed_slot_ids:
            return {'en': 'I couldn’t verify the earlier appointment.',
                    'hi': 'पिछली अपॉइंटमेंट की पुष्टि नहीं हो सकी।',
                    'hinglish': 'Pichhli appointment verify nahi ho paayi.'}[call.language]
        return {'en': 'I couldn’t verify the booking from this call.',
                'hi': 'इस कॉल की बुकिंग की पुष्टि नहीं हो सकी।',
                'hinglish': 'Is call ki booking verify nahi ho paayi.'}[call.language]
    chosen = matched or [max(scheduled, key=lambda item: datetime.fromisoformat(item['slot']['startsAt']))]
    doctors = await api.request('/directory/doctors') if detail not in {'time', 'date'} or len(chosen) > 1 else []
    prefix = {
        'en': ('You booked on this call', 'Your previous call booking', 'Your appointment'),
        'hi': ('इस कॉल में आपने बुक किया', 'पिछली कॉल की बुकिंग', 'आपकी अपॉइंटमेंट'),
        'hinglish': ('Is call mein aapne book kiya', 'Pichhli call ki booking', 'Aapki appointment'),
    }[call.language][0 if call.last_confirmed_slot_ids else 1 if getattr(call.questions, 'prior_booking', ()) else 2]
    descriptions = []
    for row in chosen:
        slot = row['slot']
        name = next((d['name'] for d in doctors if d['doctorId'] == slot['doctorId']), '')
        starts = datetime.fromisoformat(slot['startsAt']).astimezone(HOSPITAL_TIME)
        status = row['status']
        if len(chosen) == 1 and detail in {'doctor', 'date', 'time'} and status == 'CONFIRMED':
            value = {'doctor': name, 'date': f'{starts:%d %B %Y}', 'time': f'{starts:%I:%M %p} IST'}[detail]
            if value:
                descriptions.append(value)
                continue
        if call.language == 'hi':
            status = {'CONFIRMED': 'पुष्टि हुई', 'CANCELLED': 'रद्द', 'PENDING': 'लंबित'}.get(status, status)
        descriptions.append(f"{name + ', ' if name else ''}{starts:%d %B %Y, %I:%M %p} IST ({status.lower()})")
    if len(chosen) == 1 and detail in {'doctor', 'date', 'time'} and chosen[0]['status'] == 'CONFIRMED':
        return descriptions[0] + '.'
    return f"{prefix}: {'. '.join(descriptions)}."


class BrowserQuestions(HospitalQuestions):
    """Keep the active subject separate from the verified booking reference."""
    recall = {f'recall_{key}': key for key in ('doctor', 'date', 'time', 'summary')}

    def __init__(self, writer, clock=lambda: datetime.now(HOSPITAL_TIME)):
        super().__init__(writer)
        self.clock = clock
        self.actions.extend(self.recall)
        self.actions.append('resume_previous_booking')
        self.focus = None
        self.pending_detail = None
        self.prior_booking = ()
        self.memory = CallMemory()

    async def answer(self, call, text, decision, *, directory=None):
        if decision.get('action') == 'resume_previous_booking' and call.state in {'intent', 'doctor'}:
            return await self.memory.resume(call, self.clock().astimezone(HOSPITAL_TIME).date())
        detail = self.recall.get(decision.get('action'))
        if detail:
            return await self.lookup(call, detail)
        return await super().answer(call, text, decision, directory=directory)

    async def lookup(self, call, detail):
        self.offer = False
        self.pending_availability = None
        call.last_action = 'appointment_history'
        if not call.token:
            self.pending_detail = detail
            call.state = 'id'
            return call.say('id')
        if call.state == 'confirm':
            # Playback of an unrelated answer must never count as a slot readback.
            call.interrupt()
            call.selected = None
            call.state = 'slots'
        self.memory.last_field = detail
        return await previous_appointment(call, call.api, detail=detail)


async def named_availability_reply(text, call, api, today):
    if call.state in {'id', 'pin'}:
        return None
    phrase = normalized(text)
    if BOOK.search(phrase) and not re.search(r'available|availability|उपलब्ध', phrase):
        return None
    match = re.match(r'^(?:is |does |can i see )?(?:dr|doctor|डॉक्टर) (.+)', phrase)
    previous_doctor = call.questions.availability_doctor
    followup = re.fullmatch(
        r'(?:what about |how about |और )(?:(?:at |around |in the |on )?)(.+)', phrase)
    followup_time = None
    if followup:
        tail = re.sub(r'(?<=\d) (?=\d{2}(?: |$))', ':', followup[1])
        if (requested_time(tail) or re.fullmatch(r'\d{1,2}(?::\d{2})?', tail)
                or tail in {'morning', 'afternoon', 'evening', 'सुबह', 'दोपहर', 'शाम'}):
            followup_time = tail
    is_followup = bool(not match and previous_doctor and followup_time)
    if not is_followup and (not match or not re.search(
            r'\b(?:available|free|working|on duty)\b|क्या|उपलब्ध|\?\s*$', text.casefold())):
        return None
    doctors = await api.request('/directory/doctors')
    ranked = []
    for doctor in doctors:
        if is_followup:
            if doctor['doctorId'] == previous_doctor:
                ranked.append((1, doctor))
            continue
        name = normalized(doctor['name']).removeprefix('dr ')
        for alias in (name, name.split()[0]):
            if re.match(re.escape(alias) + r'(?: |$)', match[1]):
                ranked.append((len(alias), doctor))
                break
    best = max((length for length, _ in ranked), default=0)
    matches = [doctor for length, doctor in ranked if length == best]
    lang = 'hi' if re.search(r'[ऀ-ॿ]', text) else call.language
    if len(matches) != 1:
        return {'en': 'Which doctor do you mean? Please say their full name.',
                'hi': 'किस डॉक्टर के बारे में पूछ रहे हैं? कृपया उनका पूरा नाम बताइए।',
                'hinglish': 'Kaun se doctor? Unka poora naam batayenge?'}[lang]
    doctor = matches[0]
    weekdays = 'monday tuesday wednesday thursday friday saturday sunday सोमवार मंगलवार बुधवार गुरुवार शुक्रवार शनिवार रविवार'.split()
    weekday = next((day for day in weekdays if day in phrase.split()), None)
    day = None
    if weekday:
        offset = (weekdays.index(weekday) % 7 - today.weekday()) % 7
        day = (today + timedelta(days=offset)).isoformat()
    explicit = re.search(rf'\b(?:\d{{4}}-\d{{2}}-\d{{2}}|\d{{1,2}}(?:st|nd|rd|th)?\s+(?:{MONTH_PATTERN})(?:\s*,?\s+\d{{4}})?)\b', text, re.I)
    if not explicit:
        explicit = re.search(rf'\b(?:on|for)\s+((?:{MONTH_PATTERN})\s+[^?।]+)[?।]?$', text, re.I)
        if explicit and (requested := local_calendar_date(explicit[1], today)):
            day = requested.isoformat()
        explicit = None
    if explicit and (requested := local_calendar_date(explicit[0], today)):
        day = requested.isoformat()
    elif re.search(r'\btomorrow\b', phrase):
        day = (today + timedelta(days=1)).isoformat()
    elif re.search(r'\btoday\b|आज', phrase):
        day = today.isoformat()
    if not day:
        day = (call.questions.availability_date if is_followup else call.selected_date) or call.questions.availability_date
    clock_text = re.search(r'(?:(?:सुबह|दोपहर|शाम|रात|subah|shaam)\s+)?\b\d{1,2}(?::\d{2})?\s*(?:am|pm|बजे)', text, re.I)
    if not clock_text:
        clock_text = re.search(r'\b\d{1,2}:\d{2}\b', text)
    clock_value = clock_text[0] if clock_text else None
    if is_followup and followup_time not in {'morning', 'afternoon', 'evening', 'सुबह', 'दोपहर', 'शाम'}:
        clock_value = followup_time
    call.language = lang
    call.last_action = 'info_availability'
    if not day:
        if call.questions:
            call.questions.pending_availability = {'doctorId': doctor['doctorId'],
                                                   'doctorRecord': doctor,
                                                   'clockText': clock_value}
        return {'en': f'Which date should I check for {doctor["name"]}?',
                'hi': f'{doctor["name"]} के लिए कौन सी तारीख देखूँ?',
                'hinglish': f'{doctor["name"]} ke liye kaunsi date check karun?'}[lang]
    return await call.questions.availability(call, text, {
        'date': day, 'doctorId': doctor['doctorId'], 'clockText': clock_value,
        'doctorRecord': doctor,
    })


async def local_doctor_count_reply(text, conversation, api):
    if conversation.state == 'id':
        return None
    phrase = normalized(text)
    if not re.search(r'\bhow many doctors\b|\bdoctors? kitne\b|\bkitne doctors?\b|कितने (?:डॉक्टर|doctor|doctors)|डॉक्टर कितने', phrase):
        return None
    if re.search(r'\b(?:available|today|tomorrow|on duty|currently|today s|kal|aaj)\b|उपलब्ध|आज|कल|\d', phrase):
        return None
    departments = await api.request('/directory/departments')
    department = department_for(phrase, departments)
    if not department:
        return None
    conversation.language = 'hi' if re.search(r'[ऀ-ॿ]', phrase) else 'hinglish' if 'kitne' in phrase else 'en'
    conversation.last_action = 'doctor_count'
    conversation.questions.offer = False
    return await conversation.questions.answer(conversation, text, {
        'action': 'info_count', 'departmentId': department['departmentId']}, directory=departments)


async def local_date_reply(text, conversation, api):
    if conversation.state not in {'doctor', 'doctor_choice', 'date', 'slots', 'confirm'}:
        return None
    today = hospital_today()
    phrase = normalized(text)
    asks_for_doctors = bool(re.search(r'\b(?:doctor|doctors|डॉक्टर)\b', phrase) and
                            re.search(r'\b(?:which|what|available|kaun)\b|कौन|उपलब्ध', phrase))
    date_text = text
    if asks_for_doctors:
        match = re.search(rf'\b[0-9]{{1,2}}(?:st|nd|rd|th)?\s*(?:{MONTH_PATTERN})(?:\s+\d{{4}})?\b', text, re.IGNORECASE)
        if not match:
            return None
        date_text = match.group()
    requested = local_calendar_date(date_text, today)
    if not requested:
        return None
    slots = await api.request('/slots') if asks_for_doctors else conversation.slots
    if asks_for_doctors and conversation.department_id:
        doctor_ids = {doctor['doctorId'] for doctor in conversation.doctors}
        slots = [slot for slot in slots if slot['doctorId'] in doctor_ids]
    rolling_demo = any('@' in slot['slotId'] for slot in slots)
    last_day = today + timedelta(days=13)
    if rolling_demo and not today <= requested <= last_day:
        conversation.interrupt()
        if conversation.state == 'confirm':
            conversation.selected = None
            conversation.state = 'date'
        conversation.last_action = 'date_outside_window'
        date_range = f'{today:%d %B %Y} – {last_day:%d %B %Y}'
        return {
            'en': f'That date is outside the demo booking window. Please choose a date from {date_range}.',
            'hi': f'यह तारीख डेमो की बुकिंग अवधि से बाहर है। कृपया {date_range} के बीच कोई तारीख चुनें।',
            'hinglish': f'Ye date demo booking window ke bahar hai. Please {date_range} ke beech ki date choose karein.',
        }[conversation.language]
    if asks_for_doctors:
        conversation.interrupt()
        conversation.last_action = 'doctors_on_date'
        available = {slot['doctorId'] for slot in slots if slot['startsAt'][:10] == requested.isoformat()}
        names = ', '.join(doctor['name'] for doctor in conversation.doctors if doctor['doctorId'] in available)
        if not names:
            return {
                'en': f'No doctors have a slot on {requested:%d %B %Y}. Would you like another date?',
                'hi': f'{requested:%d %B %Y} को कोई डॉक्टर उपलब्ध नहीं हैं। क्या आप दूसरी तारीख चाहेंगे?',
                'hinglish': f'{requested:%d %B %Y} ko koi doctor available nahi hai. Koi aur date chahiye?',
            }[conversation.language]
        return f'{requested:%d %B %Y}: {names}. ' + {
            'en': 'Which doctor would you prefer?', 'hi': 'आप किस डॉक्टर को चुनना चाहेंगे?',
            'hinglish': 'Kaun se doctor ko choose karenge?',
        }[conversation.language]
    return None


def browser_handoff_reply(language, urgent):
    if urgent:
        return {
            'en': 'I’ve asked our staff to help right away.',
            'hi': 'मैंने स्टाफ से तुरंत मदद करने को कहा है।',
            'hinglish': 'Maine staff se turant madad ke liye kaha hai.',
        }[language]
    return {
        'en': 'Of course. I’ve asked our staff to help.',
        'hi': 'ज़रूर। मैंने स्टाफ से आपकी मदद करने को कहा है।',
        'hinglish': 'Bilkul. Maine staff se aapki madad ke liye kaha hai.',
    }[language]


def create_app(model, speech, api, *, clock=lambda: datetime.now(HOSPITAL_TIME), port=5003):
    app = FastAPI()
    @app.get('/')
    async def page():
        return FileResponse(Path(__file__).with_name('local_voice.html'))

    @app.websocket('/conversation')
    async def socket(ws: WebSocket):
        origin = ws.headers.get('origin')
        if origin not in {f'http://127.0.0.1:{port}', f'http://localhost:{port}'}:
            await ws.close(code=1008)
            return
        await ws.accept()
        call_id = 'local-' + str(uuid4())
        started_at = clock().isoformat(timespec='seconds')
        handoff_task = None
        task = None
        connected = True
        emergency_context = False
        async def handoff(priority):
            nonlocal handoff_task
            body = {'callId': call_id, 'priority': priority, 'browserStartedAt': started_at,
                    'summary': 'Browser caller requested staff assistance.'}
            if conversation.department_id:
                body['departmentId'] = conversation.department_id
            else:
                departments = await api.request('/directory/departments')
                primary = next((row for row in departments if row['departmentId'] in {'general-medicine', 'general'}), None)
                if primary:
                    body['departmentId'] = primary['departmentId']
            handoff_task = asyncio.create_task(api.request('/escalations', body=body, token=api.service_token))
            return await asyncio.shield(handoff_task)
        writer = GroundedAnswers(model.client, model.model) if isinstance(model, OpenAIConversation) else None
        questions = BrowserQuestions(writer, clock)
        booking_model = LocalDateModel(model, questions, clock)
        conversation = Conversation(api, booking_model, call_id, handoff, questions=questions,
                                    queued_handoff_reply=browser_handoff_reply)
        booking_model.conversation = conversation
        memory = questions.memory

        async def send_reply(text):
            if conversation.state == 'pin':
                await ws.send_json({'type': 'pin_required', 'text': text})
                return
            if conversation.state == 'doctor' and text == conversation.say('verified'):
                booking_model.last_booking_prompt = text
            generation = conversation.generation
            audio = await speech.synthesize(text, conversation.language)
            if connected and generation == conversation.generation:
                await ws.send_json({'type': 'reply', 'text': text, 'generation': generation,
                                    'audio': base64.b64encode(audio).decode(), 'state': conversation.state, 'action': conversation.last_action})

        async def greet():
            try:
                await send_reply(conversation.say('greet'))
            except Exception as error:
                if connected:
                    await ws.send_json({'type': 'error', 'message': safe_error("Greeting synthesis", error)})

        async def respond(audio):
            nonlocal emergency_context
            stage = "Speech recognition"
            try:
                text = await speech.recognize(audio, SAMPLE_RATE, keyterms=keyterms_for(conversation))
                if not text.strip():
                    await ws.send_json({'type': 'transcript', 'text': '[No speech recognized]'})
                    await ws.send_json({'type': 'error', 'message': 'No speech was recognized. Speak clearly and try again.'})
                    return
                prior_state = conversation.state
                await ws.send_json({"type": "transcript", "text": diagnostic_transcript(text, conversation.state)})
                stage = "Conversation or backend"
                urgent = re.search(r'\b(?:emergency|urgent|ambulance)\b|आपातकाल|तुरंत मदद', text, re.I)
                reply = None
                enquiry = text
                if emergency_context:
                    followups = {'who s on duty': 'Who is on duty in Emergency?',
                                 'who is on duty': 'Who is on duty in Emergency?',
                                 'is it open': 'Is Emergency open?',
                                 'is it open now': 'Is Emergency open now?'}
                    enquiry = followups.get(normalized(text), text)
                result = None
                phrase = normalized(text)
                booking_detail = personal_booking_detail(phrase)
                if not booking_detail and questions.focus == 'appointment_history':
                    if memory.select_record(phrase):
                        booking_detail = memory.last_field or 'summary'
                    else:
                        booking_detail = same_call_booking_detail(text)
                if emergency_reply(enquiry, None, clock()):
                    emergency = await api.request('/directory/emergency')
                    result = emergency_reply(enquiry, emergency, clock())
                emergency_context = result is not None
                if not result and not urgent and prior_state not in {'id', 'pin'}:
                    reply = await location_reply(text, conversation, api)
                if reply is not None:
                    questions.offer = False
                elif result:
                    conversation.language, reply = result
                    conversation.last_action = 'emergency_information'
                    questions.offer = False
                    questions.pending_availability = None
                    if conversation.state == 'confirm':
                        conversation.interrupt()
                        conversation.selected = None
                        conversation.state = 'slots'
                elif prior_state in {'doctor', 'intent'} and phrase in {
                        'continue booking', 'resume booking', 'continue my booking', 'pick up where we left off',
                        'पिछली बुकिंग जारी रखें', 'अधूरी बुकिंग', 'booking continue karo', 'pichli booking continue karo'}:
                    if re.search(r'[ऀ-ॿ]', text):
                        conversation.language = 'hi'
                    reply = await memory.resume(conversation, clock().astimezone(HOSPITAL_TIME).date())
                elif not urgent and prior_state not in {'id', 'pin'} and (booking_detail or asks_for_appointment_history(text)):
                    if re.search(r'[ऀ-ॿ]', text):
                        conversation.language = 'hi'
                    reply = await questions.lookup(conversation, booking_detail or 'summary')
                elif (prior_state in {'date', 'slots', 'confirm'} and conversation.doctor_id
                      and not questions.pending_availability
                      and not conversation.diagnostic_order and followup_field(text) in {'doctor', 'date', 'time'}):
                    field = followup_field(text)
                    conversation.last_action = 'resume_booking'
                    if prior_state == 'confirm':
                        reply = booking_clarification(conversation)
                    elif field == 'doctor':
                        reply = next((d['name'] for d in conversation.doctors
                                      if d['doctorId'] == conversation.doctor_id), None)
                    elif field == 'date' and conversation.selected_date:
                        reply = date.fromisoformat(conversation.selected_date).strftime('%d %B %Y')
                    else:
                        reply = booking_clarification(conversation)
                elif prior_state in {'doctor', 'doctor_choice', 'date', 'slots', 'confirm'} and phrase in {
                        'where were we', 'back to booking', 'continue booking', 'what did you ask',
                        'हम कहाँ थे', 'बुकिंग जारी रखें', 'booking continue karo', 'क्या पूछा था'}:
                    questions.pending_availability = None
                    conversation.last_action = 'resume_booking'
                    reply = booking_clarification(conversation)
                elif (phrase in {'repeat', 'repeat that', 'say that again', 'please repeat', 'फिर से बताइए',
                                 'दोहराइए', 'dobara batao'} and booking_model.recent_turns
                      and prior_state not in {'id', 'pin', 'confirm'} and questions.focus
                      and questions.focus.startswith('info_')):
                    reply = booking_model.recent_turns[-1]['assistant']
                elif not urgent:
                    reply = await named_availability_reply(text, conversation, api, clock().astimezone(HOSPITAL_TIME).date())
                    if reply is None:
                        reply = await local_doctor_count_reply(text, conversation, api)
                    if reply is None:
                        reply = unavailable_orthopedics_reply(text, conversation)
                    if reply is None and not questions.pending_availability:
                        reply = await local_date_reply(text, conversation, api)
                if reply is None:
                    reply = await conversation.handle(text)
                    reply = await booking_model.carry_booking(conversation, text, reply)
                elif conversation.last_action != 'info_availability':
                    questions.offer = False
                if conversation.state == 'confirm' and conversation.last_action in {
                        'clarify_help', 'specialty_unavailable', 'doctors_on_date', 'info_availability'}:
                    conversation.interrupt()
                    conversation.selected = None
                    conversation.state = 'slots'
                if conversation.last_action == 'clarify_help':
                    questions.offer = False
                if reply == conversation.say('repeat'):
                    reply = booking_clarification(conversation) or reply
                    if questions.focus == 'appointment_history' and conversation.state in {'intent', 'done'}:
                        reply = {'en': 'Do you mean the doctor, date or time of your appointment?',
                                 'hi': 'अपॉइंटमेंट के डॉक्टर, तारीख या समय में से क्या जानना है?',
                                 'hinglish': 'Appointment ka doctor, date ya time jaanna hai?'}[conversation.language]
                if conversation.state in {'doctor', 'doctor_choice', 'date', 'slots', 'confirm'} and (
                        conversation.last_action in {'doctor', 'department', 'date', 'slot', 'list_slots', 'clarify', 'resume_booking'}
                        or reply == conversation.say('verified')):
                    booking_model.last_booking_prompt = reply
                elif conversation.state not in {'doctor', 'doctor_choice', 'date', 'slots', 'confirm'}:
                    booking_model.last_booking_prompt = None
                if reply and connected:
                    recalled = conversation.last_action == 'appointment_history'
                    booked = (conversation.state == 'done' and conversation.last_confirmed_slot_ids
                              and reply == conversation.last_booking_reply and reply != conversation.say('unknown'))
                    if conversation.state in {'doctor', 'doctor_choice', 'date', 'slots', 'confirm'}:
                        memory.pending_prompt = conversation.state
                    elif booked:
                        memory.pending_prompt = None
                    save = not recalled and conversation.last_action not in {'staff', 'urgent'}
                    if conversation.state not in {'id', 'pin'}:
                        questions.pending_detail = None
                        memory.resume_requested = False
                    if recalled or booked:
                        questions.focus = 'appointment_history'
                    elif conversation.last_action not in {'clarify', 'info_incomplete', None}:
                        questions.focus = conversation.last_action
                        memory.options = ()
                    stage = "Speech synthesis"
                    if save:
                        await asyncio.gather(send_reply(reply), memory.checkpoint(conversation, booked))
                    else:
                        await send_reply(reply)
                    # Keep only a short, per-call history. Private entry and identity
                    # turns never enter model context.
                    if prior_state not in {'id', 'pin'} and conversation.state not in {'id', 'pin'} and not recalled:
                        booking_model.recent_turns.append({
                            'caller': diagnostic_transcript(text, 'history')[:300],
                            'assistant': reply[:450],
                        })
                elif connected:
                    await ws.send_json({'type': 'ready'})
            except asyncio.CancelledError:
                raise
            except Exception as error:
                if connected:
                    await ws.send_json({'type': 'error', 'message': safe_error(stage, error)})

        try:
            task = asyncio.create_task(greet())
            while True:
                message = await ws.receive()
                if message['type'] == 'websocket.disconnect':
                    break
                if message.get('bytes') is not None:
                    if conversation.state == 'pin':
                        continue
                    audio = message['bytes']
                    if not 0 < len(audio) <= MAX_AUDIO_BYTES or len(audio) % 2:
                        await ws.send_json({'type': 'error', 'message': 'Record at most 20 seconds of speech.'})
                        continue
                    if task and not task.done():
                        await asyncio.gather(task, return_exceptions=True)
                    task = asyncio.create_task(respond(audio))
                elif message.get('text'):
                    event = json.loads(message['text'])
                    if event.get('type') == 'private_pin' and conversation.state == 'pin':
                        pin = event.pop('pin', None)
                        if isinstance(pin, str):
                            try:
                                reply = await conversation.verify_private_pin(pin)
                                if conversation.token and conversation.state == 'doctor':
                                    await memory.load(conversation)
                                    if memory.resume_requested:
                                        reply = await memory.resume(conversation, clock().astimezone(HOSPITAL_TIME).date())
                                        booking_model.last_booking_prompt = reply
                                    elif questions.pending_detail:
                                        detail, questions.pending_detail = questions.pending_detail, None
                                        conversation.state = 'intent'
                                        reply = await questions.lookup(conversation, detail)
                                        questions.focus = 'appointment_history'
                                    else:
                                        reply = await booking_model.carry_booking(conversation, '', reply)
                                        booking_model.last_booking_prompt = reply
                                        await memory.checkpoint(conversation, False)
                                await send_reply(reply)
                            except Exception:
                                await ws.send_json({'type': 'pin_required', 'text': 'Private verification is temporarily unavailable.'})
                            finally:
                                del pin
                    elif event.get('type') == 'interrupt':
                        if not task or task.done() or conversation.state == 'confirm':
                            conversation.interrupt()
                    elif event.get('type') == 'played' and isinstance(event.get('generation'), int):
                        conversation.speech_complete(event['generation'])
        except (WebSocketDisconnect, ValueError):
            pass
        finally:
            connected = False
            conversation.disconnect()
            if task and not task.done():
                task.cancel()
                await asyncio.gather(task, return_exceptions=True)
            try:
                await conversation.revoke_voice_call()
            except (ApiError, OSError):
                logger.warning('Voice call revocation failed. The server expiry still applies.')
            if handoff_task:
                await asyncio.gather(handoff_task, return_exceptions=True)
                try:
                    await api.request('/escalations/browser-call-ended', body={'callId': call_id}, token=api.service_token)
                except (ApiError, OSError, ValueError):
                    logger.warning('Could not record browser call end.')

    return app


if __name__ == '__main__':
    model, speech = create_openai_adapters()
    api = SwagatApi(os.environ.get('SWAGAT_API_URL', 'http://127.0.0.1:4100/v1'),
                    os.environ.get('SWAGAT_SERVICE_TOKEN') or 'mock-service')
    port = int(os.environ.get('SWAGAT_LOCAL_VOICE_PORT', '5003'))
    uvicorn.run(create_app(model, speech, api, port=port), host='127.0.0.1', port=port, access_log=False, ws_max_size=MAX_AUDIO_BYTES + 1024)
