"""Administrative hospital vocabulary for speech recognition and intent matching."""
import re
import unicodedata
from difflib import SequenceMatcher

DEPARTMENT_TERMS = {
    'general': ('general medicine', 'general physician', 'general doctor', 'family doctor', 'general practitioner', 'physician', 'जनरल मेडिसिन', 'जनरल डॉक्टर', 'सामान्य चिकित्सा', 'general medicine department', 'regular doctor', 'primary care', 'family physician', 'medicine doctor', 'साधारण डॉक्टर', 'normal doctor'),
    'cardiology': ('cardiology', 'cardiologist', 'cardio', 'heart doctor', 'heart specialist', 'cardiac specialist', 'cardiology department', 'कार्डियोलॉजी', 'कार्डियोलॉजिस्ट', 'दिल के डॉक्टर', 'दिल का डॉक्टर', 'हृदय रोग', 'dil ke doctor', 'dil ka doctor', 'heart specialist doctor', 'heart consultant', 'heart department', 'दिल के स्पेशलिस्ट', 'हृदय विशेषज्ञ'),
    'pediatrics': ('pediatrics', 'paediatrics', 'pediatrician', 'paediatrician', 'child specialist', 'children doctor', 'kids doctor', 'बाल रोग', 'बच्चों के डॉक्टर', 'पीडियाट्रिक्स', 'bachon ke doctor', 'bacchon ke doctor', 'baby doctor', 'child doctor', 'children specialist', 'pediatric doctor', 'बच्चे का डॉक्टर'),
    'diagnostics': ('diagnostics', 'diagnostic department', 'diagnostic centre', 'diagnostic center', 'डायग्नोस्टिक्स', 'जांच विभाग', 'जाँच विभाग', 'testing department', 'diagnostic services', 'टेस्ट विभाग'),
}
DEPARTMENT_TERMS['general-medicine'] = DEPARTMENT_TERMS['general']
DEPARTMENT_TERMS.update({
    'orthopedics': ('orthopedics', 'orthopaedics', 'ortho', 'orthopedic', 'orthopaedic', 'orthopedist',
                    'orthopaedist', 'orthologist', 'bone doctor', 'bone specialist', 'हड्डी के डॉक्टर',
                    'हड्डी का डॉक्टर', 'हड्डी के doctor', 'हड्डी का doctor', 'ऑर्थोपेडिक', 'haddi ke doctor', 'haddi ka doctor'),
    'dermatology': ('dermatology', 'dermatologist', 'skin doctor', 'त्वचा रोग', 'skin ke doctor'),
    'radiology': ('radiology', 'radiologist', 'imaging', 'scan', 'रेडियोलॉजी', 'स्कैन'),
    'emergency-doctors': ('emergency department', 'emergency doctors', 'emergency', 'इमरजेंसी', 'आपातकालीन विभाग'),
})
BOOKING_TERMS = ('appointment', 'appointments', 'booking', 'book', 'consultation', 'doctor appointment', 'doctor', 'visit', 'checkup', 'check up', 'अपॉइंटमेंट', 'अपॉइंटमेन्ट', 'अपॉइंटमेंट बुक', 'एपॉइंटमेंट', 'बुकिंग', 'डॉक्टर', 'परामर्श', 'मुलाकात', 'appointment chahiye', 'booking karni hai', 'doctor se milna hai', 'see a doctor', 'see the doctor', 'meet a doctor', 'consult a doctor', 'doctor visit', 'doctor ki appointment', 'doctor ko dikhana hai', 'डॉक्टर से मिलना है', 'डॉक्टर को दिखाना है')
BASE_KEYTERMS = ('Swagat', 'appointment', 'book appointment', 'doctor', 'consultation', 'patient ID', 'patient sign-in', 'time slot', 'available', 'earliest available', 'today', 'tomorrow', 'reception', 'supervisor', 'triage nurse', 'cardiology', 'cardiologist', 'general medicine', 'pediatrics', 'pediatrician', 'diagnostics', 'heart specialist', 'child specialist', 'अपॉइंटमेंट', 'डॉक्टर', 'कार्डियोलॉजी', 'कार्डियोलॉजिस्ट', 'बाल रोग', 'कल', 'आज', 'समय')


def clean(text):
    return ' '.join(''.join(char if unicodedata.category(char)[0] in {'L', 'M', 'N'} else ' ' for char in text.casefold()).split())


def is_booking_request(text):
    phrase = clean(text)
    if phrase in BOOKING_TERMS:
        return True
    if re.search(r"\b(?:not|never|cancel|reschedule|change|report|someone else)\b|नहीं|मत|रद्द", phrase):
        return False
    patterns = (
        r'\b(?:book|schedule|arrange|make|get|set up)\s+(?:(?:a|an|my|the|one)\s+)?(?:doctor\s+)?(?:appointment|consultation|visit|checkup|check up)\b',
        r'\b(?:see|meet|consult|visit|speak to)\s+(?:(?:a|the|my)\s+)?(?:doctor|physician|specialist)\b',
        r'\b(?:appointment|booking|consultation)\s+(?:chahiye|karni hai|karwana hai|lena hai|book karna hai|kar do)\b',
        r'\b(?:doctor|specialist)\s+(?:se milna hai|ko dikhana hai|se baat karni hai)\b',
        r'(?:डॉक्टर|चिकित्सक)\s*(?:से मिलना|को दिखाना|से बात करनी)|(?:अपॉइंटमेंट|एपॉइंटमेंट|परामर्श)\s*(?:चाहिए|बुक|लेना)',
    )
    return any(re.search(pattern, phrase) for pattern in patterns)


def department_for(text, departments):
    phrase = clean(text)
    # Match a complete specialty phrase or a request containing exactly one
    # supported specialty. Never turn a clinical symptom into a department.
    found = []
    for department in departments:
        terms = (*DEPARTMENT_TERMS.get(department['departmentId'], ()), department['name'])
        if any(re.search(r'(?<!\w)' + re.escape(clean(term)) + r'(?!\w)', phrase) for term in terms):
            found.append(department)
    if len(found) == 1:
        return found[0]
    if found or len(phrase.split()) != 1 or len(phrase) < 6:
        return None
    # A high-confidence spelling variant of a specialty (for example cardiolgy)
    # can occur in ASR output. Require a strong margin over other departments.
    scores = []
    for department in departments:
        terms = (*DEPARTMENT_TERMS.get(department['departmentId'], ()), department['name'])
        score = max((SequenceMatcher(None, phrase, clean(term)).ratio() for term in terms if len(clean(term).split()) == 1), default=0)
        scores.append((score, department))
    scores.sort(key=lambda item: item[0], reverse=True)
    if scores and scores[0][0] >= .86 and (len(scores) == 1 or scores[0][0] - scores[1][0] >= .12):
        return scores[0][1]
    return None


def keyterms_for(conversation):
    if conversation.state == 'id':
        return []
    names = [doctor['name'] for doctor in conversation.doctors if doctor.get('name')]
    # Saaras v4 accepts at most 50 keyterms of at most 64 characters.
    return list(dict.fromkeys(term for term in (*BASE_KEYTERMS, *names) if 0 < len(term) <= 64))[:50]
