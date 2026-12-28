"""Per-call conversation state and guarded Swagat API operations."""
import asyncio
import json
import re
import unicodedata
from urllib.error import HTTPError
from urllib.request import Request, urlopen
from urllib.parse import quote, urlencode
from uuid import uuid4
from datetime import datetime, timedelta
from hospital_vocabulary import department_for, is_booking_request
from visit_navigation import asks_which_doctor_to_visit, describes_concern, refers_to_previous_concern, visit_category


class ApiError(Exception):
    def __init__(self, status, code):
        super().__init__(code)
        self.status = status
        self.code = code


class SwagatApi:
    def __init__(self, base_url, service_token):
        self.base_url = base_url.rstrip('/')
        self.service_token = service_token

    async def request(self, path, *, body=None, token=None, key=None, voice_call=None):
        def send():
            headers = {'Accept': 'application/json'}
            if token:
                headers['Authorization'] = 'Bearer ' + token
            if voice_call:
                headers['X-Swagat-Voice-Call'] = voice_call
            if key:
                headers['Idempotency-Key'] = key
            data = None if body is None else json.dumps(body).encode()
            if data is not None:
                headers['Content-Type'] = 'application/json'
            try:
                method = 'POST' if data is not None or path == '/voice/calls' else 'GET'
                with urlopen(Request(self.base_url + path, data=data, headers=headers, method=method), timeout=8) as response:
                    return json.load(response)
            except HTTPError as error:
                with error:
                    raise ApiError(error.code, json.load(error).get('code', 'HTTP_ERROR')) from None
        return await asyncio.to_thread(send)


DIGITS = dict(zip('zero one two three four five six seven eight nine'.split(), '0123456789'))
DIGITS.update(zip('शून्य एक दो तीन चार पांच छह सात आठ नौ'.split(), '0123456789'))
DIGITS.update(zip('zero ek do teen char paanch chhe saat aath nau'.split(), '0123456789'))
DIGITS.update({'पाँच': '5', 'छः': '6', 'छह': '6', 'छे': '6', 'शुन्य': '0', 'जीरो': '0', 'ज़ीरो': '0', 'जिरो': '0', 'सिफर': '0', 'sifar': '0', 'oh': '0', 'chaar': '4', 'panch': '5', 'chhah': '6', 'che': '6', 'chheh': '6', 'sath': '7', 'sat': '7', 'aat': '8', 'ath': '8', 'nao': '9', 'shunya': '0', 'शून्य': '0', 'nil': '0', 'nought': '0', 'o': '0', 'शून्यं': '0', 'जीरो': '0', 'char': '4', 'paanch': '5', 'chhe': '6'})
HINDI_NUMBERS = ('शून्य एक दो तीन चार पाँच छह सात आठ नौ दस ग्यारह बारह तेरह चौदह पंद्रह सोलह सत्रह अठारह उन्नीस बीस इक्कीस बाईस तेईस चौबीस पच्चीस छब्बीस सत्ताईस अट्ठाईस उनतीस तीस इकतीस बत्तीस तैंतीस चौंतीस पैंतीस छत्तीस सैंतीस अड़तीस उनतालीस चालीस इकतालीस बयालीस तैंतालीस चवालीस पैंतालीस छियालीस सैंतालीस अड़तालीस उनचास पचास इक्यावन बावन तिरपन चौवन पचपन छप्पन सत्तावन अट्ठावन उनसठ साठ इकसठ बासठ तिरसठ चौंसठ पैंसठ छियासठ सड़सठ अड़सठ उनहत्तर सत्तर इकहत्तर बहत्तर तिहत्तर चौहत्तर पचहत्तर छिहत्तर सतहत्तर अठहत्तर उनासी अस्सी इक्यासी बयासी तिरासी चौरासी पचासी छियासी सतासी अट्ठासी नवासी नब्बे इक्यानवे बानवे तिरानवे चौरानवे पचानवे छियानवे सत्तानवे अट्ठानवे निन्यानवे').split()
NUMBER_WORDS = {word: value for value, word in enumerate(HINDI_NUMBERS)}
NUMBER_WORDS.update({word: int(value) for word, value in DIGITS.items()})
ROMAN_HINDI_NUMBERS = ('shunya ek do teen chaar paanch chhah saat aath nau das gyarah barah terah chaudah pandrah solah satrah atharah unnees bees ikkees baees teis chaubees pachchees chhabbees sattais atthais untees tees iktees battees taintees chauntees paintees chhattees saintees adtees untalees chalees iktalees bayalees taintalees chawalees paintalees chhiyalees saintalees adtalees unchaas pachas ikyavan bavan tirpan chauvan pachpan chhappan sattavan atthavan unsath saath iksath baasath tirsath chaunsath painsath chhiyasath sadsath adsath unhattar sattar ikhattar bahattar tihattar chauhattar pachhattar chhihattar satahattar athahattar unasi assi ikyasi bayasi tirasi chaurasi pachasi chhiyasi satasi atthasi navasi nabbe ikyanve banve tiranve chauranve pachanve chhiyanve sattanve atthanve ninyanve').split()
NUMBER_WORDS.update({word: value for value, word in enumerate(ROMAN_HINDI_NUMBERS)})
NUMBER_WORDS.update({'तेइस': 23, 'छप्पन': 56, 'पन्द्रह': 15, 'तीस': 30, 'दस': 10, 'teis': 23, 'teyis': 23, 'teees': 23, 'chappan': 56, 'chhappan': 56, 'das': 10, 'gyarah': 11, 'barah': 12})
ENGLISH_TEENS = dict(zip('ten eleven twelve thirteen fourteen fifteen sixteen seventeen eighteen nineteen'.split(), range(10, 20)))
ENGLISH_TENS = dict(zip('twenty thirty forty fifty sixty seventy eighty ninety'.split(), range(20, 100, 10)))
ENGLISH_TENS['thrity'] = 30
NUMBER_WORDS.update(ENGLISH_TEENS)
NUMBER_WORDS.update(ENGLISH_TENS)
SCALES = {'सौ': 100, 'sau': 100, 'hundred': 100, 'हजार': 1000, 'हज़ार': 1000, 'hazar': 1000, 'hazaar': 1000, 'thousand': 1000, 'लाख': 100000, 'lakh': 100000, 'lac': 100000, 'लक्ष': 100000, 'million': 1000000, 'मिलियन': 1000000, 'crore': 10000000, 'करोड़': 10000000, 'करोड': 10000000, 'karod': 10000000}
REPEATS = {'double': 2, 'डबल': 2, 'triple': 3, 'ट्रिपल': 3, 'quadruple': 4, 'quad': 4, 'क्वाड्रुपल': 4, 'चारबार': 4}


def parse_digits(text):
    phrase = unicodedata.normalize('NFKC', text).casefold().strip()
    # Remove only a leading/trailing identity phrase, never arbitrary words.
    phrase = re.sub(r'^(?:(?:my|the|mera|meri|मेरा|मेरी)\s+)?(?:patient\s+(?:id|number)|पेशेंट\s+(?:आईडी|आई डी|नंबर)|मरीज\s+(?:आईडी|नंबर))\s*(?:is|hai|है)?\s*[:,-]?\s*', '', phrase)
    phrase = re.sub(r'\s+(?:hai|है|please|thank you)[.!?।]*$', '', phrase)
    phrase = re.sub(r'^\s*(?:please\s+)?(?:my\s+)?(?:id|आईडी|आई डी|patient identifier|patient number|patient id)\s*(?:is|hai|है)?\s*[:,-]?\s*', '', phrase)
    phrase = re.sub(r'\b(?:दो बार|do baar|two times)\b', 'double', phrase)
    phrase = re.sub(r'\b(?:तीन बार|teen baar|three times)\b', 'triple', phrase)
    phrase = re.sub(r'\b(?:चार बार|chaar baar|four times)\b', 'quadruple', phrase)
    parts = [word for word in re.split(r'[\s,.:;!?।\-–—]+', phrase) if word]
    if not parts or len(parts) > 128:
        return None
    # Merge spoken English tens plus a following single digit before processing
    # the resulting groups as either a whole number or concatenated digits.
    grouped = []
    index = 0
    while index < len(parts):
        word = parts[index]
        if word in ENGLISH_TENS and index + 1 < len(parts) and parts[index + 1] in DIGITS and DIGITS[parts[index + 1]] != '0':
            grouped.append(str(ENGLISH_TENS[word] + int(DIGITS[parts[index + 1]])))
            index += 2
        else:
            grouped.append(word)
            index += 1
    parts = grouped
    if any(word in SCALES for word in parts):
        total = 0
        group = 0
        pending = None
        last_large = 10**12
        hundred_seen = False
        conjunction = False
        for word in parts:
            if word in {'and', 'और', 'aur'}:
                if pending is not None or not (group or total) or conjunction:
                    return None
                conjunction = True
                continue
            if word in SCALES:
                if conjunction:
                    return None
                scale = SCALES[word]
                if scale == 100:
                    if pending is None or not 1 <= pending <= 9 or hundred_seen:
                        return None
                    group = pending * 100
                    pending = None
                    hundred_seen = True
                else:
                    amount = group + (pending or 0)
                    if not 0 < amount < scale or scale >= last_large:
                        return None
                    total += amount * scale
                    group = 0
                    pending = None
                    hundred_seen = False
                    last_large = scale
            else:
                value = int(word) if word.isdecimal() else NUMBER_WORDS.get(word)
                if value is None or pending is not None or value >= last_large or (hundred_seen and value >= 100):
                    return None
                pending = value
                conjunction = False
        if conjunction:
            return None
        return str(total + group + (pending or 0))
    result = []
    repeat = 1
    for part in parts:
        if part in REPEATS and repeat == 1:
            repeat = REPEATS[part]
            continue
        if part in DIGITS:
            value = DIGITS[part]
        elif part.isdecimal():
            value = ''.join(str(unicodedata.decimal(char)) for char in part)
        elif part in NUMBER_WORDS:
            value = str(NUMBER_WORDS[part])
        else:
            return None
        if repeat > 1 and len(value) != 1:
            return None
        result.append(value * repeat)
        repeat = 1
    return ''.join(result) if result and repeat == 1 else None


def requested_time(text, available=()):
    """Resolve common clock expressions; bare hours require a unique available AM/PM."""
    phrase = unicodedata.normalize('NFKC', text).casefold().strip()
    phrase = ''.join(str(unicodedata.decimal(char)) if char.isdecimal() else char for char in phrase)
    phrase = re.sub(r'\b([ap])\s*\.\s*m\.?', r'\1m', phrase)
    phrase = re.sub(r'\b([ap])\s+m\b', r'\1m', phrase)
    phrase = phrase.strip(' .!?।')
    morning = r'सुबह|सवेरे|subah|savere|morning'
    afternoon = r'दोपहर|शाम|रात|dopahar|shaam|raat|afternoon|evening|night'
    periods = set()
    if re.search(r'(?<!\w)(?:am|' + morning + r')(?!\w)', phrase):
        periods.add('am')
    if re.search(r'(?<!\w)(?:pm|' + afternoon + r')(?!\w)', phrase):
        periods.add('pm')
    if len(periods) > 1:
        return None
    # Strip only ordinary time-request words, so a sentence with several
    # competing times or unrelated numbers is left for clarification.
    phrase = re.sub(r'(?<!\w)(?:am|pm|' + morning + '|' + afternoon + r'|at|around|about|please|baje|bajey|बजे|बजकर|बजके|ko|को|o clock)(?!\w)', ' ', phrase)
    phrase = ' '.join(phrase.split())
    quarter = re.match(r'^(साढ़े|साढ़े|सवा|पौने|saadhe|sadhe|sava|sawa|paune|pauney)\s+(.+)$', phrase)
    minute = 0
    if quarter:
        modifier, phrase = quarter.groups()
        minute = 30 if modifier in {'साढ़े','साढ़े','saadhe','sadhe'} else 15 if modifier in {'सवा','sava','sawa'} else 45
    match = re.fullmatch(r'(\d{1,2})(?::(\d{2}))?', phrase)
    if match:
        hour = int(match.group(1))
        if match.group(2) is not None:
            if quarter:
                return None
            minute = int(match.group(2))
    else:
        hour = NUMBER_WORDS.get(phrase)
        if hour is None:
            return None
    if not 0 <= hour <= 23 or not 0 <= minute < 60:
        return None
    if quarter and minute == 45:
        hour = (hour - 1) % 24
    if periods:
        if not 1 <= hour <= 12:
            return None
        return f'{hour % 12 + (12 if "pm" in periods else 0):02d}:{minute:02d}'
    if hour == 0 or hour > 12 or (match and match.group(2) is not None):
        return f'{hour:02d}:{minute:02d}'
    candidates = {f'{hour % 12:02d}:{minute:02d}', f'{hour % 12 + 12:02d}:{minute:02d}'}
    matches = candidates.intersection(available)
    return next(iter(matches)) if len(matches) == 1 else None


AFFIRMATIVE = {'yes', 'yes please', 'confirm', 'yes confirm', 'haan', 'han', 'ji haan', 'haan ji', 'हाँ', 'हां', 'जी हाँ', 'जी हां', 'हाँ जी', 'हां जी', 'confirm kar do', 'book kar do', 'बुक कर दीजिए', 'yes i confirm', 'yes book it', 'yes go ahead', 'yes that works', 'that works for me', 'please book it', 'please confirm', 'haan confirm kar do', 'ji bilkul', 'बिल्कुल', 'जी बिल्कुल', 'हाँ बुक कर दीजिए', 'हाँ कर दीजिए'}


def normalized(text):
    return ' '.join(''.join(char if unicodedata.category(char)[0] in {'L', 'M', 'N'} else ' ' for char in text.casefold()).split())

def reports_urgent_symptoms(text):
    category = visit_category(text)
    if category == 'emergency':
        return describes_concern(text)
    return category == 'chest_review' and bool(re.search(
        r'\b(?:i (?:have|am having|m having|am experiencing|m experiencing|feel) '
        r'(?:a |some |sudden |severe )*chest pain|my chest hurts)\b',
        normalized(text),
    ))


def is_staff_cancellation(text):
    return bool(re.fullmatch(
        r'(?:please )?(?:cancel|withdraw) (?:my |the |this )?(?:staff (?:assistance )?request|handoff)(?: please)?',
        normalized(text),
    ))


def staff_decline_followup(text, *, after_handoff=False):
    """Return the command after an explicit staff refusal, or None for other turns."""
    refusal = re.match(
        r"^\s*(?:no(?:\s*[,.:;!]\s*|\s+))?"
        r"(?:(?:(?:i|we)\s+)?(?:don['’]?t|do not)\s+(?:need|want)\s+|"
        r"no\s+need\s+(?:(?:for|of)\s+)?|no\s+(?=(?:staff|assistance)\b))"
        r"(?:(?:a|any|the|this|that|your)\s+)?(?:urgent\s+)?"
        r"(?:staff(?:\s+(?:assistance|help))?|(?:assistance|help)(?:\s+from\s+staff)?)"
        r"(?=\s*[,.:;!?—–]|\s+(?:but|instead|just|please|i|we|can|could|book|show|tell|which|who|where|when|what|how|thanks)\b|\s*$)",
        text, re.I,
    )
    if refusal is None and after_handoff:
        refusal = re.match(r'^\s*no(?:\s*,?\s*(?:thanks|thank you))?(?=\s*[,.:;!?—–]|\s*$)', text, re.I)
    if refusal is None:
        return None
    followup = text[refusal.end():].strip(' ,.:;!?—–')
    followup = re.sub(r'^(?:(?:thanks|thank you|but|instead)\b[\s,.:;]*)+', '', followup, flags=re.I)
    return followup


MESSAGES = {
    'en': {'greet': 'Hello, welcome to Swagat. How can I help?', 'id': 'Please say your numeric patient ID.', 'verified': 'Thank you. Which doctor or department would you like?', 'staff': 'I will request help from a staff member.', 'urgent': 'I will request urgent staff assistance now.', 'repeat': 'Could you please clarify?', 'unavailable': 'That slot is no longer available. Please choose another.', 'booked': 'Your appointment is confirmed.', 'unknown': 'I could not confirm the result. Please contact staff for assistance.', 'none': 'No matching slots are available. Would you like another doctor or date?', 'declined': 'Understood. Which slot would you prefer?', 'failed': 'The service is temporarily unavailable. Would you like staff help?'},
    'hi': {'greet': 'नमस्ते, स्वागत में आपका स्वागत है। मैं आपकी क्या मदद करूँ?', 'id': 'कृपया अपना संख्यात्मक मरीज आईडी बताइए।', 'verified': 'धन्यवाद। आप किस डॉक्टर या विभाग को चुनना चाहते हैं?', 'staff': 'मैं स्टाफ से मदद का अनुरोध करूँगा।', 'urgent': 'मैं तुरंत स्टाफ से सहायता का अनुरोध करूँगा।', 'repeat': 'कृपया स्पष्ट बताइए।', 'unavailable': 'यह समय अब उपलब्ध नहीं है। कृपया दूसरा चुनें।', 'booked': 'आपकी अपॉइंटमेंट बुक हो गई है।', 'unknown': 'बुकिंग की पुष्टि नहीं हो पाई। कृपया स्टाफ से सहायता लें।', 'none': 'कोई समय उपलब्ध नहीं है। क्या आप दूसरा डॉक्टर या तारीख चाहते हैं?', 'declined': 'ठीक है। आप कौन सा समय चाहते हैं?', 'failed': 'सेवा अभी उपलब्ध नहीं है। क्या आप स्टाफ से मदद चाहते हैं?'},
    'hinglish': {'greet': 'Namaste, Swagat mein welcome. Main aapki kya help kar sakta hoon?', 'id': 'Please apna numeric patient ID batayein.', 'verified': 'Thank you. Kaun se doctor ya department mein appointment chahiye?', 'staff': 'Main staff se help request karunga.', 'urgent': 'Main abhi urgent staff assistance request karunga.', 'repeat': 'Please thoda clearly batayein.', 'unavailable': 'Ye slot ab available nahi hai. Please doosra choose karein.', 'booked': 'Aapki appointment confirm ho gayi hai.', 'unknown': 'Booking ka result confirm nahi hua. Please staff se help lein.', 'none': 'Matching slots available nahi hain. Koi aur doctor ya date chahiye?', 'declined': 'Theek hai. Kaunsa slot chahiye?', 'failed': 'Service abhi available nahi hai. Staff se help chahiye?'}
}


class Conversation:
    def __init__(self, api, model, call_id, handoff, *, questions=None, queued_handoff_reply=None):
        self.queued_handoff_reply = queued_handoff_reply
        self.questions = questions
        self.api, self.model, self.call_id, self.handoff = api, model, call_id, handoff
        self.state = 'intent'
        self.language = 'en'
        self.token = None
        self.patient_id = None
        self.voice_call = None
        self.diagnostic_order = None
        self.preferred_time = None
        self.last_booking_reply = None
        self.last_confirmed_slot_ids = ()
        self.diagnostic_pairs = {}
        self.doctors = []
        self.departments = []
        self.department_id = None
        self.doctor_id = None
        self.selected_date = None
        self.offered_slots = []
        self.slots = []
        self.selected = None
        self.readback_complete = False
        self.generation = 0
        self.closed = False
        self.case_requested = False
        self.handoff_priority = None
        self.handoff_queued = False
        self.visit_context = None
        self.lock = asyncio.Lock()
        self.last_action = None

    def say(self, key):
        return MESSAGES[self.language][key]

    def interrupt(self):
        self.generation += 1
        self.readback_complete = False

    def speech_complete(self, generation):
        if self.state == 'confirm' and generation == self.generation:
            self.readback_complete = True

    def disconnect(self):
        self.closed = True
        self.token = None
        self.interrupt()

    async def escalate(self, urgent=False):
        priority = 'EMERGENCY' if urgent else 'ROUTINE'
        if self.closed:
            return None
        if not self.case_requested or (urgent and self.handoff_priority != priority):
            result = await self.handoff(priority)
            self.case_requested = True
            self.handoff_priority = priority
            self.handoff_queued = isinstance(result, dict) and result.get('status') == 'OPEN'
            self.state = 'handoff'
            self.selected = None
            if self.handoff_queued:
                if self.queued_handoff_reply:
                    return self.queued_handoff_reply(self.language, urgent)
                return {'en': 'Your request is in the staff queue.', 'hi': 'आपका अनुरोध स्टाफ की कतार में दर्ज है।',
                        'hinglish': 'Aapki request staff ki queue mein darj ho gayi hai.'}[self.language]
            return self.say('urgent' if urgent else 'staff')
        self.state = 'handoff'
        self.selected = None
        if self.handoff_queued:
            return {'en': 'Your request is already in the staff queue.',
                    'hi': 'आपका अनुरोध पहले से स्टाफ की कतार में है।',
                    'hinglish': 'Aapki request pehle se staff ki queue mein hai.'}[self.language]
        return {'en': 'A staff request was already made.',
                'hi': 'स्टाफ से मदद का अनुरोध पहले ही किया जा चुका है।',
                'hinglish': 'Staff se help ki request pehle hi ki gayi thi.'}[self.language]

    async def handle(self, text):
        async with self.lock:
            if self.closed or not text.strip():
                return None
            self.last_action = None
            try:
                return await self._handle(text)
            except (ApiError, OSError, TimeoutError, ValueError):
                return self.say('failed')

    async def verify_private_pin(self, pin):
        async with self.lock:
            if self.closed or self.state != 'pin' or not re.fullmatch(r'[0-9]{6}', pin):
                return 'Enter your six-digit private PIN using the keypad.'
            try:
                if not self.voice_call:
                    result = await self.api.request('/voice/calls', token=self.api.service_token)
                    self.voice_call = result['callId']
                result = await self.api.request('/voice/verify', token=self.api.service_token,
                                                body={'callId': self.voice_call, 'patientId': self.patient_id, 'pin': pin})
                self.departments = await self.api.request('/directory/departments')
                self.doctors = await self.api.request('/directory/doctors')
            except ApiError as error:
                if error.status == 429:
                    return 'Too many attempts. Contact reception or try again after the cooldown.'
                if error.status == 401:
                    return 'I could not verify that PIN. Check the six digits, or ask reception to enroll or reset your PIN.'
                if error.status == 503 and error.code == 'VOICE_DISABLED':
                    return ('Private PIN verification is not enabled. Configure a dedicated voice service token '
                            'and a separate reception token. PostgreSQL mode is required for durable PINs.')
                return self.say('failed')
            self.token = result['accessToken']
            self.last_confirmed_slot_ids = ()
            self.patient_id = None
            self.state = 'doctor'
            return self.say('verified')

    async def revoke_voice_call(self):
        if self.voice_call:
            await self.api.request('/voice/end', body={'callId': self.voice_call}, token=self.api.service_token)

    async def _handle(self, text):
        if self.state == 'pin':
            return 'Enter your private PIN using the keypad.'
        if self.questions and is_staff_cancellation(text):
            self.last_action = 'cancel_staff_request'
            if not self.case_requested:
                return 'There’s no staff request from this call to cancel.'
            try:
                await self.api.request('/escalations/browser-call-cancel',
                                       body={'callId': self.call_id}, token=self.api.service_token)
            except ApiError as error:
                if error.status == 409:
                    return 'There’s no open staff request to cancel. Staff may already be handling it.'
                raise
            self.case_requested = self.handoff_queued = False
            self.handoff_priority = None
            if self.state == 'handoff':
                self.state = 'intent'
            self.questions.offer = False
            return 'I cancelled the staff request waiting in the queue. What else can I help you with?'
        followup = staff_decline_followup(text, after_handoff=self.state == 'handoff')
        if followup is not None:
            if self.state == 'handoff':
                self.state = 'intent'
            if self.questions:
                self.questions.offer = False
            if not followup:
                if self.state == 'id':
                    return self.say('id')
                self.last_action = 'clarify_help'
                return {'en': 'Understood. I can check doctor availability, give hospital directions, or help you book. What would you like to do?',
                        'hi': 'ठीक है। आपको किस काम में मदद चाहिए?',
                        'hinglish': 'Theek hai. Aapko kis kaam mein help chahiye?'}[self.language]
            text = followup
        phrase = normalized(text)
        category = visit_category(text, previous=self.visit_context)
        navigation = asks_which_doctor_to_visit(text, allow_implicit=bool(self.visit_context or self.case_requested))
        if self.questions and self.questions.awaiting_visit_concern and category:
            navigation = True
        if self.questions:
            self.questions.awaiting_visit_concern = False
        if category or not refers_to_previous_concern(text):
            self.visit_context = category
        if reports_urgent_symptoms(text) and followup is None:
            self.last_action = 'urgent'
            guidance = await self.questions.answer(self, text, {'action': 'info_visit_navigation'}) if self.questions else None
            try:
                reply = await self.escalate(True)
            except (ApiError, OSError, TimeoutError):
                if guidance:
                    return guidance
                raise
            if guidance and reply:
                return f'{guidance} {reply}'
            return reply
        if self.questions and (navigation or category in {'emergency', 'prompt_care', 'fracture'}) and not re.search(r'\b(?:call an ambulance|urgent help|send help)\b', phrase):
            if re.search(r'[\u0900-\u097f]', text):
                self.language = 'hi'
            elif re.search(r'\b(?:kis|kaun|konsa|konse)\b', phrase):
                self.language = 'hinglish'
            self.last_action = 'info_visit_navigation'
            if self.state == 'handoff' and category not in {'emergency', 'chest_review'}:
                self.state = 'intent'
            decision = self.questions.resolve(text, {'action': self.last_action})
            return await self.questions.answer(self, text, decision)
        general_help = {'help', 'i need help', 'i want help', 'can you help me', 'help me', 'मुझे मदद चाहिए', 'मदद चाहिए', 'मुझे सहायता चाहिए', 'मदद करो', 'mujhe madad chahiye', 'madad chahiye', 'mujhe help chahiye', 'help chahiye'}
        if phrase in general_help:
            self.last_action = 'clarify_help'
            if re.search(r'[\u0900-\u097f]', text):
                self.language = 'hi'
            elif any(word in phrase.split() for word in ('mujhe', 'madad', 'chahiye')):
                self.language = 'hinglish'
            if self.state == 'confirm':
                self.readback_complete = False
                self.generation += 1
            return {'en': 'What kind of help do you need?', 'hi': 'आपको किस तरह की मदद चाहिए?', 'hinglish': 'Aapko kis tarah ki help chahiye?'}[self.language]
        if self.state == 'id':
            digits = parse_digits(text)
            if digits:
                if re.search(r'[\u0900-\u097f]', text):
                    self.language = 'hi'
                self.patient_id = digits
                self.state = 'pin'
                return {'en': 'Enter your private PIN using the keypad.', 'hi': 'अपना निजी पिन कीपैड से दर्ज करें।', 'hinglish': 'Apna private PIN keypad se enter karein.'}[self.language]
            phrase = normalized(text)
            if re.search(r'\b(?:emergency|urgent help|ambulance|urgent assistance)\b|आपातकाल|तुरंत मदद', phrase):
                return await self.escalate(True)
            if re.search(r'\b(?:staff|human|person|reception|nurse|help|speak to someone)\b|मदद|स्टाफ|कर्मचारी', phrase):
                return await self.escalate()
            return self.say('id')
        safe = text
        explicit_confirmation = normalized(text) in AFFIRMATIVE | {
            'yes confirm my appointment', 'yes please confirm my appointment',
            'confirm my appointment', 'yes book my appointment',
            'yeah', 'yep', 'जी हां', 'ji han',
        }
        if self.state == 'done' and explicit_confirmation and self.last_booking_reply:
            return self.last_booking_reply
        actions = ['clarify', 'staff', 'urgent', 'medical', 'unsupported']
        actions += {'intent': ['book'], 'doctor': ['department', 'doctor'], 'doctor_choice': ['department', 'doctor'], 'date': ['date', 'department', 'doctor'], 'slots': ['date', 'slot', 'list_slots', 'doctor', 'department'], 'confirm': ['confirm', 'decline', 'slot', 'list_slots', 'doctor', 'date', 'department'], 'done': ['book'], 'id': [], 'handoff': []}.get(self.state, [])
        if self.questions:
            actions += self.questions.actions
        if self.state == 'handoff':
            actions.append('book')
        if followup is not None and 'book' in actions and re.fullmatch(
            r'(?:(?:please|just) )?(?:(?:can|could) you |'
            r'(?:(?:i|we) )?(?:(?:need|want|would like|have) (?:to )?)?)'
            r'(?:(?:book|schedule|make) )?(?:a |an |my )?appointment(?: please)?',
            phrase,
        ):
            decision = {'action': 'book'}
        elif self.state == 'confirm' and explicit_confirmation:
            decision = {'action': 'confirm'}
        else:
            decision = await self.model.choose(safe, self.state, self.language, actions, self.doctors, self.offered_slots if self.state in {'slots', 'confirm'} else self.slots, departments=self.departments)
        language = decision.get('language')
        if language in MESSAGES:
            self.language = language
        action = decision.get('action')
        if action == 'clarify_doctor_reference' and 'doctor' in actions:
            self.interrupt()
            self.selected = None
            self.state = 'doctor_choice'
            self.last_action = 'clarify'
            return self.say('repeat')
        if self.state == 'date' and action == 'preferred_time' and self.doctor_id:
            self.preferred_time = decision['preferredTime']
            doctor = next(d['name'] for d in self.doctors if d['doctorId'] == self.doctor_id)
            return {'en': f'Which date should I check for {doctor} at {self.preferred_time}?',
                    'hi': f'{doctor} के लिए {self.preferred_time} पर कौन सी तारीख देखूँ?',
                    'hinglish': f'{doctor} ke liye {self.preferred_time} par kaunsi date check karun?'}[self.language]
        if self.questions and not self.closed:
            decision = self.questions.resolve(text, decision)
            action = decision.get('action')
            if action in self.questions.actions or action in {'medical', 'unsupported'}:
                self.last_action = action
                return await self.questions.answer(self, text, decision)
        phrase = normalized(safe)
        if action in {'clarify', 'staff'} and phrase in {'किसी से बात करनी है', 'मुझे स्टाफ से बात करनी है', 'speak to staff', 'staff se baat karni hai'}:
            action = 'staff'
        if self.state in {'slots', 'confirm'} and action in {'clarify', 'slot', 'list_slots'}:
            if re.search(r'\b(?:slots?|times?|availability|available)\b|समय|स्लॉट|उपलब्ध', phrase) and re.search(r'\b(?:what|which|when|tell|repeat|again|list|show|kya|kaun|batao|batayein)\b|क्या|कौन|बताइए|बताओ|दोबारा|फिर', phrase):
                action = 'list_slots'
        if self.state == 'confirm' and action not in {'staff', 'urgent', 'medical', 'unsupported'} and normalized(safe) in {'no', 'no thanks', 'no thank you', 'not now', 'no please', 'decline', 'cancel', 'nahi', 'nahin', 'na', 'ji nahi', 'nahi chahiye', 'नहीं', 'नही', 'ना', 'जी नहीं', 'नहीं चाहिए', 'नहीं करना', 'मत करो', 'नहीं धन्यवाद'}:
            action = 'decline'
        if self.state in {'doctor', 'doctor_choice'} and action in {'doctor', 'department', 'clarify'}:
            department = department_for(safe, self.departments)
            if department:
                action = 'department'
                decision['departmentId'] = department['departmentId']
        if self.state in {'slots', 'confirm'} and action in {'clarify', 'slot', 'confirm', 'decline'}:
            available_on_date = [slot['startsAt'][11:16] for slot in self.slots if slot['doctorId'] == self.doctor_id and slot['startsAt'].startswith(self.selected_date or '')]
            time = requested_time(decision.get('requestedTimeText', safe), available_on_date)
            # Resolve exact clock times against all availability for the chosen
            # date. A model cannot substitute a different displayed slot.
            if time and self.selected_date and self.doctor_id:
                matches = [slot for slot in self.slots if slot['doctorId'] == self.doctor_id and slot['startsAt'].startswith(self.selected_date) and slot['startsAt'][11:16] == time]
                self.readback_complete = False
                self.selected = None
                self.state = 'slots'
                if len(matches) == 1:
                    slot = matches[0]
                    if slot not in self.offered_slots:
                        self.offered_slots.append(slot)
                    action = 'slot'
                    decision['slotId'] = slot['slotId']
                else:
                    self.last_action = 'time_unavailable'
                    clock = datetime.strptime(time, '%H:%M').strftime('%I:%M %p').lstrip('0')
                    message = {'en': f'The doctor is not available at {clock} on that date.', 'hi': f'उस तारीख को {clock} पर डॉक्टर उपलब्ध नहीं हैं।', 'hinglish': f'Us date par {clock} pe doctor available nahi hain.'}[self.language]
                    return message + ' ' + self.slot_options(self.selected_date)
        if action == 'clarify' and 'book' in actions and is_booking_request(safe):
            action = 'book'
        self.last_action = action if action in actions else 'invalid'
        if self.closed:
            return None
        if action not in actions:
            return self.say('repeat')
        if action in {'staff', 'urgent'}:
            return await self.escalate(action == 'urgent')
        if action in {'medical', 'unsupported'}:
            return {'en': 'I can help with appointment booking. Would you like to speak to staff?', 'hi': 'मैं अपॉइंटमेंट बुक करने में मदद कर सकता हूँ। क्या आप स्टाफ से बात करना चाहेंगे?', 'hinglish': 'Main appointment booking mein help kar sakta hoon. Kya aap staff se baat karna chahenge?'}[self.language]
        if action == 'book':
            self.diagnostic_order = None
            self.diagnostic_pairs.clear()
            self.state = 'id' if not self.token else 'doctor'
            return self.say('id' if not self.token else 'verified')
        if action == 'department':
            department = next((d for d in self.departments if d['departmentId'] == decision.get('departmentId')), None)
            if not department:
                return self.say('repeat')
            if department['departmentId'] in {'emergency-doctors', 'emergency'}:
                return 'The Emergency Department accepts walk-ins around the clock.'
            if department['departmentId'] == 'radiology':
                return await self.offer_diagnostic()
            self.diagnostic_order = None
            self.diagnostic_pairs.clear()
            self.department_id = department['departmentId']
            self.doctors = await self.api.request('/directory/doctors?' + urlencode({'departmentId': self.department_id}))
            self.doctor_id = self.selected_date = self.selected = None
            self.slots = self.offered_slots = []
            self.readback_complete = False
            self.state = 'doctor_choice'
            names = ', '.join(d['name'] for d in self.doctors)
            question = {'en': 'Which doctor would you prefer?', 'hi': 'आप किस डॉक्टर को चुनना चाहेंगे?', 'hinglish': 'Aap kaun se doctor ko prefer karenge?'}[self.language]
            return f"{department['name']}: {names}. {question}" if names else self.say('none')
        if action == 'doctor':
            doctor = next((d for d in self.doctors if d['doctorId'] == decision.get('doctorId')), None)
            if not doctor:
                return self.say('repeat')
            if doctor['departmentId'] in {'emergency-doctors', 'emergency'}:
                return 'The Emergency Department accepts walk-ins around the clock.'
            if doctor['departmentId'] == 'radiology':
                return await self.offer_diagnostic(doctor['doctorId'])
            self.diagnostic_order = None
            self.diagnostic_pairs.clear()
            self.selected = None
            self.selected_date = None
            self.readback_complete = False
            self.doctor_id = doctor['doctorId']
            self.preferred_time = decision.get('preferredTime')
            self.department_id = doctor['departmentId']
            self.state = 'date'
            self.slots = await self.api.request('/slots?' + urlencode({'doctorId': self.doctor_id}))
            self.offered_slots = []
            if not self.slots:
                return self.say('none')
            question = {'en': 'Which date would you prefer, or should I check the earliest available date?', 'hi': 'आप किस तारीख को पसंद करेंगे, या मैं सबसे जल्दी उपलब्ध तारीख देखूँ?', 'hinglish': 'Aap kaunsi date prefer karenge, ya main earliest available date check karun?'}[self.language]
            preference = f" ({self.preferred_time.rstrip('.?!')})" if self.preferred_time else ''
            return f"{doctor['name']}{preference}. {question}"
        if action == 'date':
            date = decision.get('date')
            if (not self.doctor_id and not self.diagnostic_order) or not date:
                return self.say('repeat')
            if date == 'earliest':
                if not self.slots:
                    return self.say('none')
                date = min(slot['startsAt'][:10] for slot in self.slots)
            if not re.fullmatch(r'\d{4}-\d{2}-\d{2}', date):
                return self.say('repeat')
            self.selected = None
            self.readback_complete = False
            self.selected_date = date
            self.state = 'slots'
            options = self.slot_options(date)
            preference = decision.get('preferredTime') or self.preferred_time
            self.preferred_time = None
            if preference and not self.diagnostic_order:
                day_slots = [slot for slot in self.slots if slot['startsAt'].startswith(date)]
                clock = requested_time(preference, [slot['startsAt'][11:16] for slot in day_slots])
                matches = [slot for slot in day_slots if slot['startsAt'][11:16] == clock]
                if len(matches) == 1:
                    self.selected = matches[0]
                    self.state = 'confirm'
                    self.generation += 1
                    return self.readback()
                message = {'en': f'I could not find a unique opening at {preference} for the selected doctor.',
                           'hi': f'चुने हुए डॉक्टर के लिए {preference} पर एक निश्चित समय नहीं मिला।',
                           'hinglish': f'Selected doctor ke liye {preference} par ek clear slot nahi mila.'}[self.language]
                return message + ' ' + options
            return options
        if action == 'list_slots':
            self.selected = None
            self.readback_complete = False
            self.state = 'slots'
            return self.slot_options(self.selected_date)
        if action == 'slot':
            slot = next((s for s in self.offered_slots if s['slotId'] == decision.get('slotId')), None)
            if not slot:
                return self.say('repeat')
            self.selected = slot
            self.state = 'confirm'
            self.readback_complete = False
            self.generation += 1
            return self.readback()
        if action == 'confirm':
            if not self.selected or not self.readback_complete or not explicit_confirmation:
                self.readback_complete = False
                self.generation += 1
                return self.readback() if self.selected else self.say('repeat')
            self.last_booking_reply = await self.book()
            return self.last_booking_reply
        if action == 'decline':
            self.selected = None
            self.readback_complete = False
            self.state = 'slots'
            return self.say('declined')
        if self.state == 'confirm':
            self.readback_complete = False
            self.generation += 1
            return self.readback()
        if self.state in {'doctor', 'doctor_choice'}:
            return {'en': 'Which doctor or department would you prefer? For example, Cardiology or General Medicine.', 'hi': 'आप किस डॉक्टर या विभाग में जाना चाहते हैं? जैसे कार्डियोलॉजी या जनरल मेडिसिन।', 'hinglish': 'Kaun se doctor ya department mein jaana chahenge? Jaise Cardiology ya General Medicine.'}[self.language]
        if self.state == 'slots':
            return self.slot_options(self.selected_date)
        if self.state == 'intent':
            return {'en': 'Would you like to book an appointment or speak to staff?', 'hi': 'क्या आप अपॉइंटमेंट बुक करना चाहते हैं या स्टाफ से बात करना चाहते हैं?', 'hinglish': 'Aap appointment book karna chahte hain ya staff se baat karna chahte hain?'}[self.language]
        return self.say('repeat')

    def slot_options(self, date=None, *, before=None):
        matching = (slot for slot in self.slots
                    if slot['startsAt'].startswith(date or '') and
                    (not before or slot['startsAt'][11:16] < before))
        self.offered_slots = sorted(matching, key=lambda slot: slot['startsAt'])[:3]
        if not self.offered_slots:
            return self.say('none')
        if self.diagnostic_order:
            return 'Available scan and review pairs. ' + '. '.join(
                f"Option {index}. {self.diagnostic_description(slot)}"
                for index, slot in enumerate(self.offered_slots, 1)) + '. Which option would you prefer?'
        doctor = next(d['name'] for d in self.doctors if d['doctorId'] == self.offered_slots[0]['doctorId'])
        from datetime import datetime
        day = datetime.fromisoformat(self.offered_slots[0]['startsAt']).strftime('%d %B %Y')
        times = ', '.join(datetime.fromisoformat(slot['startsAt']).strftime('%I:%M %p').lstrip('0') for slot in self.offered_slots)
        question = {'en': 'Which time would you prefer?', 'hi': 'आप कौन सा समय चुनना चाहेंगे?', 'hinglish': 'Aap kaunsa time prefer karenge?'}[self.language]
        return f"{doctor}, {day}: {times}. {question}"

    def describe(self, slot):
        from datetime import datetime
        doctor = next(d['name'] for d in self.doctors if d['doctorId'] == slot['doctorId'])
        local = datetime.fromisoformat(slot['startsAt'])
        return f"{doctor}, {local.strftime('%d %B %Y')}, {local.strftime('%I:%M %p').lstrip('0')} IST"

    def readback(self):
        question = {'en': 'Do you confirm this appointment?', 'hi': 'क्या आप इस अपॉइंटमेंट की पुष्टि करते हैं?', 'hinglish': 'Kya aap ye appointment confirm karte hain?'}
        if self.diagnostic_order:
            return self.diagnostic_description(self.selected) + '. Do you confirm both appointments?'
        return self.describe(self.selected) + '. ' + question[self.language]

    def diagnostic_description(self, scan):
        review, ready = self.diagnostic_pairs[scan['slotId']]
        return f"Scan with {self.describe(scan)}. Estimated report time {ready:%d %B, %I:%M %p} IST. Review with {self.describe(review)}"

    async def offer_diagnostic(self, doctor_id=None, *, day=None, before=None):
        self.interrupt()
        self.state, self.selected, self.offered_slots = 'doctor', None, []
        self.diagnostic_order, self.diagnostic_pairs = None, {}
        try:
            orders = await self.api.request('/diagnostic-orders', token=self.token, voice_call=self.voice_call)
        except ApiError as error:
            if error.code != 'POSTGRES_REQUIRED':
                raise
            return {'en': 'X-ray booking requires an existing scan order. I cannot check scan orders on this demo server. Would you like to speak to reception?',
                    'hi': 'एक्स-रे बुक करने के लिए पहले से स्कैन ऑर्डर होना चाहिए। इस डेमो में मैं ऑर्डर नहीं देख सकती। क्या आप रिसेप्शन से बात करना चाहेंगे?',
                    'hinglish': 'X-ray booking ke liye existing scan order chahiye. Is demo mein main order check nahi kar sakti. Reception se baat karenge?'}[self.language]
        eligible = [order for order in orders if not order.get('scan') and not order.get('review')
                    and order.get('report', {}).get('status') == 'ORDERED']
        if len(eligible) != 1:
            return ('I found no unbooked scan order. Please contact reception.' if not eligible
                    else 'You have multiple scan orders. Please select the order in the patient portal.')
        order_path = '/diagnostic-orders/' + quote(eligible[0]['orderId'], safe='')
        slots = await self.api.request(order_path + '/slots', token=self.token, voice_call=self.voice_call)
        self.doctors = await self.api.request('/directory/doctors')
        known = {doctor['doctorId'] for doctor in self.doctors}
        eligible_review_doctors = {d['doctorId'] for d in self.doctors if d['departmentId'] not in {'emergency', 'emergency-doctors'}}
        reviews = sorted((s for s in slots if s['serviceId'] == 'review' and s['doctorId'] in eligible_review_doctors),
                         key=lambda s: datetime.fromisoformat(s['startsAt']))
        pairs = {}
        scans = []
        for scan in slots:
            if scan['serviceId'] != 'scan' or scan['doctorId'] not in known or (doctor_id and scan['doctorId'] != doctor_id):
                continue
            ready = datetime.fromisoformat(scan['endsAt']) + timedelta(minutes=120)
            review = next((s for s in reviews if datetime.fromisoformat(s['startsAt']) >= ready + timedelta(minutes=30)), None)
            if review:
                pairs[scan['slotId']] = (review, ready)
                scans.append(scan)
        self.diagnostic_order, self.diagnostic_pairs = order_path, pairs
        self.department_id = 'radiology'
        self.doctor_id, self.selected, self.selected_date = None, None, day
        self.readback_complete = False
        self.state, self.slots = 'slots', scans
        options = self.slot_options(day, before=before)
        if not self.offered_slots and (day or before):
            return 'I found no scan and review options that match that time. Would you like another time?'
        return options

    async def book(self):
        slot = self.selected
        token = self.token
        key = str(uuid4())
        self.state = 'booking'
        self.readback_complete = False
        self.selected = None
        path = '/appointments'
        body = {'slotId': slot['slotId'], 'confirmedByPatient': True}
        if self.diagnostic_order:
            review, ready = self.diagnostic_pairs[slot['slotId']]
            path = self.diagnostic_order + '/book'
            body = {'scanSlotId': slot['slotId'], 'reviewSlotId': review['slotId'],
                    'expectedReadyAt': ready.isoformat(), 'confirmedByPatient': True}
        for _ in range(2):
            if self.closed:
                return None
            try:
                result = await self.api.request(path, body=body, token=token, key=key, voice_call=self.voice_call)
            except ApiError as error:
                if error.status == 403:
                    self.token = None
                    await self.revoke_voice_call()
                    self.voice_call = None
                    self.state = 'id'
                    return self.say('id')
                if error.code == 'SLOT_UNAVAILABLE':
                    if self.diagnostic_order:
                        return self.say('unavailable') + ' ' + await self.offer_diagnostic()
                    self.state = 'slots'
                    self.slots = await self.api.request('/slots?' + urlencode({'doctorId': slot['doctorId']}))
                    return self.say('unavailable') + ' ' + self.slot_options(self.selected_date)
                if error.status < 500:
                    break
            except (OSError, TimeoutError):
                continue
            else:
                self.state = 'done'
                if self.diagnostic_order:
                    booked = all((result.get(kind) or {}).get('status') == 'CONFIRMED' and
                                 result[kind].get('slotId') == body[kind + 'SlotId'] for kind in ('scan', 'review'))
                    if booked:
                        self.last_confirmed_slot_ids = (body['scanSlotId'], body['reviewSlotId'])
                    return 'Your scan and review are confirmed.' if booked else self.say('unknown')
                if result.get('status') == 'CONFIRMED' and result.get('slotId') == slot['slotId']:
                    self.last_confirmed_slot_ids = (slot['slotId'],)
                    return self.say('booked')
                return self.say('unknown')
        self.state = 'done'
        return self.say('unknown')
