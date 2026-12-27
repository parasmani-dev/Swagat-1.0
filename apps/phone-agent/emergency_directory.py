"""Read-only emergency information for the local voice tester."""
import re
from datetime import timedelta

from conversation import normalized
from hospital_questions import localized


def emergency_reply(text, department, now):
    phrase = normalized(text)
    name = r'(?:the )?(?:hospital )?(?:emergency(?: (?:department|room|ward|dept))?|er|आपातकालीन विभाग|इमरजेंसी(?: विभाग)?)'
    lookup = {
        'location': rf'(?:where(?: is| s)? {name}|{name} (?:kahan hai|kidhar hai|कहाँ है|कहां है|location)|how do i get to {name})',
        'hours': rf'(?:is {name} open(?: now)?|what are (?:the )?{name}(?: s)? (?:hours|opening hours)|{name} (?:open hai|खुला है|अभी खुला है|hours))',
        'duty': rf'(?:who(?: is| s)? on duty (?:in|at) {name}(?: (?:now|right now))?|{name} (?:mein )?(?:on duty|duty pe kaun hai|में कौन ड्यूटी पर है|में कौन डॉक्टर है))',
        'booking': rf'(?:(?:can (?:i|you) |i want to )?(?:book|schedule) (?:an? )?appointment (?:for|in|at|with) {name}(?: for me)?)',
    }
    topic = next((key for key, pattern in lookup.items() if re.fullmatch(pattern, phrase)), None)
    if not topic:
        return None
    if department is None:
        return topic
    lang = 'hi' if re.search(r'[\u0900-\u097f]', phrase) else 'hinglish' if re.search(r'\b(?:hai|mein)\b', phrase) else 'en'
    location = department['location']
    if topic == 'location':
        reply = localized(lang, f'The Emergency Department is at {location}.',
                          f'इमरजेंसी विभाग {location} में है।', f'Emergency department {location} mein hai.')
    elif topic == 'hours':
        hours = department['operatingHours']
        reply = localized(lang, f'The Emergency Department is open {hours}.',
                          f'इमरजेंसी विभाग {hours} खुला है।', f'Emergency department {hours} khula hai.')
    elif topic == 'booking':
        reply = localized(lang, f'Emergency accepts walk-ins at {location}. An appointment is unnecessary.',
                          f'इमरजेंसी में सीधे {location} आ सकते हैं। अपॉइंटमेंट की ज़रूरत नहीं है।',
                          f'Emergency ke liye seedhe {location} aa sakte hain. Appointment ki zaroorat nahi hai.')
    else:
        if 'onDuty' in department:
            names = ', '.join(department['onDuty'])
            if names:
                return lang, localized(lang, f'Currently listed on emergency duty: {names}.',
                                       f'इमरजेंसी ड्यूटी पर हैं: {names}।', f'Emergency duty par hain: {names}.')
            return lang, localized(lang, 'I don’t have a verified duty team for this time.',
                                   'इस समय की ड्यूटी टीम की पुष्टि नहीं हो सकी।', 'Is time ki duty team verify nahi ho saki.')
        time = now.strftime('%H:%M')
        previous_day = (now.date() - timedelta(days=1)).isoweekday()
        shift = next((s for s in department['weeklyShifts'] if (
            (now.isoweekday() in s['weekdays'] and s['startsLocal'] <= time
             and (s['endsNextDay'] or time < s['endsLocal']))
            or (s['endsNextDay'] and previous_day in s['weekdays'] and time < s['endsLocal'])
        )), None)
        doctors = {d['doctorId']: d['name'] for d in department['doctors']}
        if not shift:
            reply = localized(lang, 'I don’t have a verified duty team for this time.',
                              'इस समय की ड्यूटी टीम की पुष्टि नहीं हो सकी।', 'Is time ki duty team verify nahi ho saki.')
        else:
            lead, clinician = doctors[shift['leadDoctorId']], doctors[shift['dutyDoctorId']]
            reply = localized(lang, f'{lead} and {clinician} are listed on emergency duty until {shift["endsLocal"]} IST.',
                              f'इमरजेंसी में {lead} और {clinician} की ड्यूटी {shift["endsLocal"]} IST तक है।',
                              f'Emergency mein {lead} aur {clinician} ki duty {shift["endsLocal"]} IST tak hai.')
    return lang, reply
