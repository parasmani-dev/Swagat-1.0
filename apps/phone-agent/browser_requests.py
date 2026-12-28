"""Extract explicit scheduling details without retaining the caller's full utterance."""
import re
import unicodedata
from datetime import timedelta

from conversation import normalized, requested_time
from hospital_vocabulary import department_for

MONTHS_HI = 'जनवरी फरवरी मार्च अप्रैल मई जून जुलाई अगस्त सितंबर अक्टूबर नवंबर दिसंबर'.split()
DAYS = 'monday tuesday wednesday thursday friday saturday sunday सोमवार मंगलवार बुधवार गुरुवार शुक्रवार शनिवार रविवार'.split()
BOOK = re.compile(r'\b(?:book|booking|schedule|appointment)\b|बुक|अपॉइंटमेंट')
IMAGING = re.compile(r'\b(?:radiology|radiologist|imaging|scans?|x\s*ray|mri|ct|ultrasound|sonography|mammogram|pet scan|fluoroscopy|dexa)\b|रेडियोलॉजी|स्कैन|एक्स[ -]?रे|एमआरआई|एम आर आई|सीटी|अल्ट्रासाउंड|सोनोग्राफी')
EXCLUDE = re.compile(r'\b(?:cancel|not|reschedule|staff|nurse|urgent|emergency|ambulance|booked|scan|x ray)\b|रद्द|मत करो|नहीं करना|स्टाफ|नर्स|तुरंत|आपातकाल|स्कैन')


def imaging_booking(text):
    phrase = normalized(text)
    if not IMAGING.search(phrase) or EXCLUDE.search(IMAGING.sub('', phrase)):
        return False
    if re.search(r'\b(?:where|floor|directions|cost|price|report|results|prepare|what is|how does)\b|कहाँ|कहां|मंजिल|रिपोर्ट|कितने पैसे', phrase):
        return False
    return bool(BOOK.search(phrase) or IMAGING.fullmatch(phrase) or re.search(
        r'\b(?:need|want|availab\w*|possible|can i get|can i have|karwana|karana|chahiye)\b|करवान[ाी]|करान[ाी]|चाहिए', phrase))
CLOCK = re.compile(
    r'(?<![\w:])(?:(?:सुबह|शाम|रात|दोपहर|subah|shaam|dopahar|morning|afternoon|evening)\s+)?'
    r'(?:\d{1,2}(?::\d\d)?|one|two|three|four|five|six|seven|eight|nine|ten|eleven|twelve|एक|दो|तीन|चार|पाँच|छह|सात|आठ|नौ|दस|ग्यारह|बारह)'
    r'(?:\s*(?:[ap]\.?\s*m\.?|बजे|baje)|(?<=\d)(?=\s|$|[.?!।]))(?!\w)')


def schedule_parts(text, today, months, parse_date):
    raw = ''.join(str(unicodedata.decimal(c)) if c.isdecimal() else c for c in text.casefold())
    raw = raw.replace('दिसम्बर', 'दिसंबर').replace('नवम्बर', 'नवंबर').replace('सितम्बर', 'सितंबर')
    for hindi, english in zip(MONTHS_HI, months):
        raw = raw.replace(hindi, english.lower())
    month = '|'.join(m.lower() + '|' + m[:3].lower() for m in months)
    day = r'\d{1,2}(?:st|nd|rd|th)?'
    matches = list(re.finditer(
        rf'(?<!\w)(?:\d{{4}}-\d{{2}}-\d{{2}}|(?:{day}\s*(?:{month})|(?:{month})\s+{day})(?:,?\s+\d{{4}})?|'
        rf'day after tomorrow|tomorrow|today|आज|परसों|परसो|कल|aaj|kal|parso|(?:next )?(?:{"|".join(DAYS)}))(?!\w)', raw))
    if len(matches) > 1:
        return None, None
    date = None
    if matches:
        match = matches[0]
        value = match[0]
        relative = {'today':0, 'आज':0, 'aaj':0, 'tomorrow':1, 'कल':1, 'kal':1,
                    'day after tomorrow':2, 'परसों':2, 'परसो':2, 'parso':2}
        if value in relative:
            date = today + timedelta(days=relative[value])
        elif value.removeprefix('next ') in DAYS:
            offset = (DAYS.index(value.removeprefix('next ')) - today.weekday()) % 7
            date = today + timedelta(days=offset or (7 if value.startswith('next ') else 0))
        else:
            date = parse_date(value, today)
        raw = raw[:match.start()] + ' ' + raw[match.end():]
    times = []
    for match in CLOCK.finditer(raw):
        value = match[0]
        if value.isdecimal() and not re.search(r'\bat\s+$', raw[:match.start()]):
            continue
        times.append(requested_time(value) or value)
    if re.search(r'\bnoon\b', raw):
        times.append('12:00')
    return date.isoformat() if date else None, times[0] if len(times) == 1 else None


def named_doctor(phrase, doctors):
    matches = []
    for doctor in doctors:
        name = normalized(doctor['name']).removeprefix('dr ')
        if f' {name} ' in f' {phrase} ' or re.search(r'(?:^| )(?:dr|doctor|डॉक्टर) ' + re.escape(name.split()[0]) + r'(?: |$)', phrase):
            matches.append(doctor)
    return matches[0] if len(matches) == 1 else None


async def location_reply(text, call, api):
    phrase = normalized(text)
    if not re.search(r'\b(?:floor|wing|location|directions|where|kahan|kidhar|manzil)\b|मंजिल|मंज़िल|फ्लोर|कहाँ|कहां|किधर|किस तल', phrase):
        return None
    if re.search(r'\b(?:staff|nurse|urgent|ambulance)\b|तुरंत|मदद|स्टाफ|नर्स', phrase):
        return None
    if re.search(r'\bhospital\b|अस्पताल', phrase) and not re.search(r'department|floor|wing|विभाग|मंजिल|फ्लोर', phrase):
        return None
    departments = call.departments or await api.request('/directory/departments')
    target = department_for(phrase, departments)
    slug = 'radiology' if IMAGING.search(phrase) else target['departmentId'] if target else None
    if not slug and re.fullmatch(
            r'(?:(?:and|aur|और) )?(?:(?:which|what|kaunse|kaun se|kis) )?(?:floor|wing)'
            r'(?: is it (?:on|in)| mein| me| pe| par)?|'
            r'किस (?:मंजिल|फ्लोर) पर|कौन से floor पे है', phrase):
        if getattr(call.questions, 'focus', None) == 'info_location':
            slug = getattr(call.questions, 'location_id', None)
        slug = slug or (call.questions.department or {}).get('departmentId') or call.department_id
    if not slug and not re.search(r'\b(?:pharmacy|reception|cafeteria|physiotherapy|icu|parking)\b', phrase):
        return None
    locations = await api.request('/directory/locations')
    explicit = [row for row in locations if ' ' + row['departmentId'].replace('-', ' ') + ' ' in ' ' + phrase + ' ']
    if explicit:
        slug = max(explicit, key=lambda row: len(row['departmentId']))['departmentId']
    row = next((r for r in locations if r['departmentId'] == slug), None)
    if not row:
        return None
    target = next((department for department in departments if department['departmentId'] == slug), None)
    if call.state == 'confirm':
        call.interrupt()
        call.selected = None
        call.state = 'slots'
    call.last_action = 'info_location'
    call.questions.pending_availability = None
    call.questions.location_id = slug
    call.questions.directory_focus = target['departmentId'] if target else None
    if target:
        call.questions.department = target
    name = target['name'] if target and target['departmentId'] == slug else row['name']
    if re.search(r'[ऀ-ॿ]', text):
        call.language = 'hi'
        return f"{name} {row['floor']}, {row['wing']} में है।"
    return f"{name}: {row['floor']}, {row['wing']}."
