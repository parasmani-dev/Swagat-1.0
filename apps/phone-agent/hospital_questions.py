"""Retrieve public facts for local voice answers and provide safe offline fallbacks."""
import asyncio
from datetime import date
import os
import re
from urllib.parse import urlencode

from hospital_vocabulary import department_for
from visit_navigation import describes_concern, visit_category
from conversation import normalized, NUMBER_WORDS, requested_time

# Public information only. Empty configuration means unknown, not unavailable.
TOPICS = {
    'address': ('the hospital address or directions', 'अस्पताल का पता या रास्ता', 'hospital ka address ya rasta'),
    'hours': ('opening and visiting hours', 'अस्पताल खुलने और मिलने का समय', 'opening aur visiting hours'),
    'fees': ('consultation fees', 'परामर्श शुल्क', 'consultation fees'),
    'parking': ('parking arrangements', 'पार्किंग की व्यवस्था', 'parking details'),
    'contact': ('a reception phone number', 'रिसेप्शन का फोन नंबर', 'reception ka number'),
    'insurance': ('insurance coverage', 'बीमा कवरेज', 'insurance coverage'),
    'documents': ('required documents', 'ज़रूरी दस्तावेज़', 'required documents'),
    'arrival': ('where to report on arrival', 'कहाँ रिपोर्ट करना है', 'kahan report karna hai'),
    'experience': ('doctors’ years of experience', 'डॉक्टरों के अनुभव के वर्ष', 'doctors ke experience ke saal'),
    'other': ('that detail', 'यह जानकारी', 'ye detail'),
}
ACTIONS = ['info_' + key for key in TOPICS] + [
    'info_departments', 'info_doctors', 'info_count', 'info_booking_process',
    'info_private_records', 'info_change_booking', 'info_out_of_scope', 'info_help', 'info_availability',
    'info_visit_options', 'info_visit_navigation',
]


def localized(lang, en, hi, hinglish):
    return {'en': en, 'hi': hi, 'hinglish': hinglish}[lang]


class HospitalQuestions:
    def __init__(self, writer=None):
        self.writer = writer
        self.history = []
        self.previous = None
        self.department = None
        self.availability_date = None
        self.availability_doctor = None
        self.pending_availability = None
        self.awaiting_visit_concern = False
        self.offer = False
        self.facts = {
            'info_' + key.removeprefix('SWAGAT_FAQ_').lower(): value.strip()
            for key, value in os.environ.items()
            if re.fullmatch(r'SWAGAT_FAQ_[A-Z][A-Z0-9_]{1,48}', key) and value.strip()
        }
        self.actions = ACTIONS + ['info_incomplete'] + [key for key in self.facts if key not in ACTIONS and key != 'info_incomplete']

    def resolve(self, text, decision):
        phrase = normalized(text)
        offered, self.offer = self.offer, False
        action = decision.get('action')
        pending, self.pending_availability = self.pending_availability, None
        if action == 'urgent':
            return decision
        if pending and action == 'info_availability' and decision.get('date'):
            return {**pending, **{key: value for key, value in decision.items() if value is not None}}
        if action in {'clarify', 'staff', 'info_other'} and re.search(
                r'(?:\b(?:what about|can you|could you|i want to|is there|how many|tell me about)|क्या आप|मुझे जानना है)$', phrase):
            return {'action': 'info_incomplete'}
        if offered and phrase in {'yes', 'yes please', 'please do', 'haan', 'ji haan', 'हाँ', 'हां', 'जी हाँ'}:
            return {'action': 'staff'}
        if offered and phrase in {'no', 'no thanks', 'नहीं', 'nahi', 'nahin'}:
            return {'action': 'info_help'}
        if action in {'staff', 'clarify', 'unsupported', 'info_other'}:
            if re.search(r'where (?:should|do|can) (?:i|we) (?:come|go)|hospital (?:address|location)|directions to|कहाँ आना|कहां आना|kahan aana', phrase):
                if not re.search(r'speak to|talk to|connect me|staff से|बात कर', phrase):
                    return {'action': 'info_address'}
            if action == 'staff' and re.search(r'^(where|when|what|how many|kahan|kab)\b|कहाँ|कब', phrase) and not re.search(r'speak|talk|connect me|बात कर|baat kar', phrase):
                if 'where' in phrase or 'कहाँ' in phrase or 'kahan' in phrase:
                    return {'action': 'info_arrival'}
                return {'action': 'info_other'}
            if action == 'staff' and not re.search(
                    r'\b(?:staff|human|person|someone|agent|receptionist|nurse|operator|transfer|representative|connect|baat|reception)\b|स्टाफ|नर्स|रिसेप्शन|कर्मचारी|बात कर|इंसान', phrase):
                return {'action': 'info_other'}
        if action not in self.actions and action not in {'medical', 'unsupported'}:
            self.previous = self.department = None
            self.availability_date = self.availability_doctor = None
            self.history.clear()
        return decision

    async def answer(self, call, text, decision, *, directory=None):
        self.required = []
        self.evidence = None
        fallback = await self.retrieve(call, text, decision, directory)
        topic = decision['action'].removeprefix('info_')
        if topic in {'medical', 'private_records', 'help', 'change_booking', 'out_of_scope', 'unsupported',
                     'incomplete', 'visit_options', 'visit_navigation'} or self.pending_availability:
            return fallback
        context = {'topic': topic, 'department': (self.department or {}).get('name')}
        prior = self.history[-3:]
        self.history = prior + [context]
        if (topic == 'availability' or not self.writer or call.closed or re.search(r'(?:\d[\s.-]*){5,}|@|patient id|मरीज आईडी', text, re.I)
                or sum(word in NUMBER_WORDS for word in normalized(text).split()) >= 3):
            return fallback
        return await self.writer.frame(question=text[:500], language=call.language, topic=topic,
                                       history=prior, evidence=self.evidence or fallback,
                                       required=self.required, fallback=fallback)

    async def availability(self, call, text, decision):
        lang = call.language
        followup = self.availability_date and re.search(
            r'\b(?:what about|how about|same day|their times|which times|and in the)\b|उसी दिन|उसी तारीख', text, re.I)
        try:
            day = date.fromisoformat(decision.get('date') or (self.availability_date if followup else '')).isoformat()
        except ValueError:
            self.pending_availability = {'doctorId': decision.get('doctorId'), 'departmentId': decision.get('departmentId')}
            return localized(lang, 'Which date should I check?', 'किस तारीख को देखूँ?', 'Kaunsi date check karun?')
        doctor_record = decision.get('doctorRecord')
        if doctor_record:
            doctors, departments = [doctor_record], []
        else:
            doctors, departments = await asyncio.gather(
                call.api.request('/directory/doctors'),
                call.api.request('/directory/departments'),
            )
        department = department_for(text, departments)
        if not department and decision.get('departmentId'):
            department = next((d for d in departments if d['departmentId'] == decision['departmentId']), None)
            if not department:
                return localized(lang, 'Which department?', 'कौन सा विभाग?', 'Kaunsa department?')
        doctor_id = decision.get('doctorId')
        if not department and not doctor_id:
            department = self.department
            if followup:
                doctor_id = self.availability_doctor
        if department:
            doctors = [d for d in doctors if d['departmentId'] == department['departmentId']]
        if doctor_id:
            doctors = [d for d in doctors if d['doctorId'] == doctor_id]
        if not doctors:
            return localized(lang, 'Which doctor do you mean?', 'कौन से डॉक्टर?', 'Kaun se doctor?')
        slots = await call.api.request('/slots?doctorId=' + doctor_id if doctor_record else '/slots')
        start, end = (0, 24)
        if re.search(r'\bmorning\b|subah|सुबह', text, re.I):
            end = 12
        elif re.search(r'afternoon|dopahar|दोपहर', text, re.I):
            start, end = 12, 17
        elif re.search(r'evening|shaam|शाम', text, re.I):
            start = 17
        clocks = re.findall(r'\b\d{1,2}(?::\d{2})?\s*(?:am|pm)\b', text, re.I)
        clock_text = decision.get('clockText')
        if clock_text:
            clocks = [clock_text]
        day_times = [s['startsAt'][11:16] for s in slots if s['startsAt'][:10] == day]
        clock = requested_time(clocks[0], day_times) if len(clocks) == 1 else None
        if clocks and not clock:
            return localized(lang, 'Which time should I check?', 'कौन सा समय देखूँ?', 'Kaunsa time check karun?')
        self.department = department
        self.availability_date, self.availability_doctor = day, doctor_id
        times = {}
        for slot in slots:
            starts = slot['startsAt']
            if starts[:10] == day and start <= int(starts[11:13]) < end and (not clock or starts[11:16] == clock):
                times.setdefault(slot['doctorId'], set()).add(starts[11:16])
        matching = [d for d in doctors if d['doctorId'] in times]
        names = [d['name'] for d in matching]
        if doctor_record:
            name = doctor_record['name']
            clock_label = f' at {clock} IST' if clock else ''
            hindi_clock = f' {clock} IST पर' if clock else ''
            if not names:
                return localized(lang, f'{name} has no opening on {day}{clock_label}.',
                                 f'{name} के लिए {day} को{hindi_clock} कोई समय उपलब्ध नहीं है।',
                                 f'{name} ka {day} ko{clock_label} koi slot nahi hai.')
            openings = ', '.join(sorted(times[doctor_id])[:3])
            return localized(lang, f'{name} is available on {day} at {openings} IST.',
                             f'{name} {day} को {openings} IST पर उपलब्ध हैं।',
                             f'{name} {day} ko {openings} IST par available hain.')
        self.required = [day, *names[:5]]
        if not names:
            return localized(lang, f'I found no matching openings on {day}.',
                             f'{day} को कोई मेल खाता समय नहीं मिला।', f'{day} ko matching slots nahi mile.')
        listing = ', '.join(names[:5])
        if re.search(r'\b(?:times?|slots?|what time|when)\b|किस समय|कितने बजे|कौन से समय|kitne baje', text, re.I):
            entries = []
            for doctor in matching[:3]:
                openings = sorted(times[doctor['doctorId']])[:3]
                entries.append(f"{doctor['name']}, {', '.join(openings)}")
                self.required.extend(openings)
            self.required = [day, *entries]
            details = '. '.join(entries)
            return localized(lang, f'Some matching times on {day} (IST). {details}.',
                             f'{day} को कुछ उपलब्ध समय (IST)। {details}।',
                             f'{day} ko kuch available times (IST). {details}.')
        return localized(lang, f'On {day}, doctors with matching openings include {listing}.',
                         f'{day} को इन डॉक्टरों के समय उपलब्ध हैं — {listing}।',
                         f'{day} ko in doctors ke slots available hain — {listing}.')

    async def retrieve(self, call, text, decision, directory):
        action = decision['action']
        topic = action.removeprefix('info_')
        lang = call.language
        if topic != 'availability':
            self.availability_date = self.availability_doctor = None
        repeated = self.previous == topic
        self.previous = topic
        if call.state == 'confirm':
            # Playback of an informational reply must never authorize a booking.
            call.interrupt()
            call.selected = None
            call.state = 'slots'
        if action in self.facts and action not in ACTIONS:
            return self.facts[action]
        if topic == 'availability':
            return await self.availability(call, text, decision)
        if topic == 'incomplete':
            return localized(lang, 'Go ahead, what would you like to ask?', 'जी, आप क्या पूछना चाहते हैं?', 'Ji, aap kya poochna chahte hain?')
        if topic in ('departments', 'doctors', 'count'):
            departments = directory if directory is not None else await call.api.request('/directory/departments')
            if topic == 'departments':
                self.department = None
                names = ', '.join(d['name'] for d in departments)
                self.required = [str(len(departments)), *(d['name'] for d in departments)]
                return localized(lang, f'Our {len(departments)} departments are {names}.',
                                 f'हमारे {len(departments)} विभाग हैं, {names}।',
                                 f'Hamare {len(departments)} departments hain, {names}.')
            department = department_for(text.lower(), departments)
            requested = decision.get('departmentId')
            if not department and requested:
                department = next((d for d in departments if d['departmentId'] == requested), None)
                if not department:
                    return localized(lang, 'Which listed department do you mean?', 'कौन सा विभाग?', 'Kaunsa department?')
            if not department and re.search(r'\b(there|their|them|those|they|unke|wahan)\b|वहाँ|उनके|उनकी', text.lower()):
                department = self.department
            self.department = department
            path = '/directory/doctors'
            if department:
                path += '?' + urlencode({'departmentId': department['departmentId']})
            doctors = await call.api.request(path)
            label = department['name'] if department else localized(lang, 'Hospital', 'अस्पताल', 'Hospital')
            count = len(doctors)
            self.required = [str(count)]
            if department:
                self.required.append(label)
            self.evidence = f'Directory scope: {label}. Listed doctor count: {count}.'
            noun = 'doctor' if count == 1 else 'doctors'
            title = f'The {label} department' if department and topic == 'count' else label
            summary = localized(lang, f'{title} lists {count} {noun}.', f'{label} में {count} डॉक्टर हैं।',
                                f'{label} mein {count} doctors hain.')
            if topic == 'count' or not doctors:
                return summary
            if count > 6:
                self.evidence += ' Ask which department to list.'
                return summary + localized(lang, ' Which department should I list?', ' किस विभाग के नाम बताऊँ?', ' Kis department ke naam bataun?')
            self.required.extend(d['name'] for d in doctors)
            self.evidence += ' Names: ' + ', '.join(d['name'] for d in doctors)
            return summary + ' ' + ', '.join(d['name'] for d in doctors) + '.'
        if topic == 'booking_process':
            return localized(lang, 'For a new appointment, give your patient ID, choose a doctor, date and time, then confirm after I read them back.',
                             'बुकिंग के लिए मरीज आईडी बताइए, डॉक्टर, तारीख और समय चुनिए और विवरण सुनकर पुष्टि कीजिए।',
                             'Booking ke liye patient ID batayein, doctor, date aur time choose karein aur details sunkar confirm karein.')
        if topic == 'help':
            return localized(lang, 'What kind of help do you need?', 'आपको किस तरह की मदद चाहिए?', 'Kis tarah ki help chahiye?')
        if topic == 'visit_options':
            return localized(lang, 'If your schedule is flexible, ask for the earliest available appointment. If you have a preferred day or time, tell me and I can check what’s available.',
                             'अगर समय की पाबंदी नहीं है, तो सबसे पहले उपलब्ध अपॉइंटमेंट पूछें। अगर कोई दिन या समय पसंद है, तो बताइए, मैं उपलब्धता देख सकता हूँ।',
                             'Agar aapka schedule flexible hai, toh earliest available appointment poochhein. Agar koi din ya time pasand hai, toh batayein, main availability check kar sakta hoon.')
        if topic == 'visit_navigation':
            self.department = None
            category = visit_category(text) or call.visit_context
            if category == 'chest_review':
                return localized(lang,
                                 'If you have chest pain now, call emergency services immediately. Do not wait for a callback from hospital staff. Seek care from an emergency physician at the nearest Emergency Department. If it has stopped, contact primary care promptly.',
                                 'अगर अभी सीने में दर्द है, तो तुरंत स्थानीय आपातकालीन सेवा को कॉल करें। अस्पताल के स्टाफ के वापस कॉल करने का इंतज़ार न करें। नज़दीकी इमरजेंसी विभाग से मदद लें। अगर दर्द रुक गया है, जल्द सामान्य चिकित्सक से बात करें।',
                                 'Agar abhi chest pain hai, turant local emergency services ko call karein. Hospital staff ke callback ka intezaar na karein. Nearest Emergency Department ke doctor se help lein. Agar dard ruk gaya hai, jaldi primary care doctor se baat karein.')
            if category == 'fracture':
                return localized(lang,
                                 'An orthopedic doctor treats fractures. If this injury is new and hasn’t been assessed, seek urgent in-person care.',
                                 'फ्रैक्चर के लिए हड्डी रोग विशेषज्ञ से मिलें। अगर चोट नई है और जाँच नहीं हुई है, तो जल्द अस्पताल में जाँच कराएँ।',
                                 'Fracture ke liye orthopedic doctor se milein. Agar chot nayi hai aur check nahi hui hai, toh jaldi in-person care lein.')
            if category == 'emergency':
                return localized(lang,
                                 'If this is happening now, call local emergency services immediately. Ask for an emergency physician at the nearest Emergency Department.',
                                 'अगर अभी ऐसा हो रहा है, तो तुरंत स्थानीय आपातकालीन सेवा को कॉल करें। नज़दीकी इमरजेंसी विभाग के डॉक्टर से सहायता लें।',
                                 'Agar abhi aisa ho raha hai, turant local emergency services ko call karein. Nearest Emergency Department ke doctor se help lein.')
            if category == 'prompt_care':
                return localized(lang,
                                 'Please contact a primary care clinician or an urgent care service promptly so they can assess you and advise where to go.',
                                 'जल्द सामान्य चिकित्सक या तत्काल देखभाल सेवा से संपर्क करें, ताकि वे जाँच करके बता सकें कि कहाँ जाना चाहिए।',
                                 'Jaldi primary care doctor ya urgent care service se sampark karein. Woh assess karke bata sakte hain kahan jaana chahiye.')
            departments = directory if directory is not None else await call.api.request('/directory/departments')
            named_department = department_for(text, departments) if not category else None
            if category == 'mixed':
                self.awaiting_visit_concern = True
                return localized(lang,
                                 'Which symptom would you like help finding a doctor for first?',
                                 'आप पहले किस लक्षण के लिए डॉक्टर ढूँढना चाहेंगे?',
                                 'Aap pehle kis symptom ke liye doctor dhoondhna chahenge?')
            if not category and not named_department and describes_concern(text):
                self.awaiting_visit_concern = True
                return localized(lang,
                                 'What is the main symptom?',
                                 'मुख्य लक्षण क्या है और शरीर के किस हिस्से में है?',
                                 'Main symptom kya hai aur body ke kis hisse mein hai?')
            specialties = {
                'dermatology': 'Dermatology', 'orthopedics': 'Orthopedics', 'pediatrics': 'Pediatrics',
                'ophthalmology': 'Ophthalmology', 'ent': 'ENT', 'dentistry': 'Dentistry',
                'gynecology': 'Gynecology',
            }
            if not named_department and category in specialties:
                specialty = specialties[category]
                named_department = next((row for row in departments
                                         if row['departmentId'] == category or row['name'].casefold() == specialty.casefold()), None)
                if not named_department:
                    return localized(lang,
                                     f'For a routine visit, {specialty} may be a good starting point. I can’t find it in this hospital’s directory.',
                                     f'सामान्य परामर्श के लिए {specialty} एक विकल्प है। यह अस्पताल की सूची में नहीं मिला।',
                                     f'Routine visit ke liye {specialty} ek option hai. Yeh hospital directory mein nahi mila.')
            self.department = named_department or next(
                (row for row in departments if row['departmentId'] in {'general', 'general-medicine'}), None)
            if not self.department:
                return localized(lang,
                                 'Which specialty are you looking for? I can check whether it’s in our hospital directory.',
                                 'आप कौन सा विभाग ढूँढ रहे हैं? मैं अस्पताल की सूची में देख सकता हूँ।',
                                 'Aap kaunsa department dhoondh rahe hain? Main hospital directory mein dekh sakta hoon.')
            name = self.department['name']
            if category == 'general':
                return localized(lang, f'See a doctor in {name}.',
                                 f'{name} के डॉक्टर से मिलें।',
                                 f'{name} ke doctor se milein.')
            self.pending_availability = {'departmentId': self.department['departmentId']}
            if named_department:
                return localized(lang, f'For a routine visit, you can start with {name}. What day should I check for an appointment?',
                                 f'सामान्य परामर्श के लिए आप {name} से शुरू कर सकते हैं। अपॉइंटमेंट के लिए कौन सा दिन देखूँ?',
                                 f'Routine visit ke liye aap {name} se shuru kar sakte hain. Appointment ke liye kaunsa din check karun?')
            return localized(lang,
                             f'For a general consultation, you can start with {name}. What day should I check for an appointment?',
                             f'सामान्य परामर्श के लिए आप {name} से शुरू कर सकते हैं। अपॉइंटमेंट के लिए कौन सा दिन देखूँ?',
                             f'General consultation ke liye aap {name} se shuru kar sakte hain. Appointment ke liye kaunsa din check karun?')
        if topic == 'private_records':
            return localized(lang, 'I cannot share private patient records on this call. Please use the hospital’s authorized records service.',
                             'इस कॉल पर निजी मरीज रिकॉर्ड साझा नहीं कर सकता। कृपया अस्पताल से संपर्क करें।',
                             'Is call par private patient records share nahi kar sakta. Hospital se contact karein.')
        if topic == 'change_booking':
            return localized(lang, 'I can book a new visit, but changing or cancelling an existing one requires staff.',
                             'मैं नई बुकिंग कर सकता हूँ। पुरानी बुकिंग बदलने या रद्द करने के लिए स्टाफ की ज़रूरत है।',
                             'Main nayi booking kar sakta hoon. Change ya cancel karne ke liye staff chahiye.')
        if topic == 'medical':
            self.offer = True
            return localized(lang, 'A clinician can answer medical and medication questions. I can help you book an appointment or request staff assistance. Which would you prefer?',
                             'चिकित्सा और दवाओं से जुड़े सवालों के लिए डॉक्टर से बात करें। मैं अपॉइंटमेंट बुक करने या स्टाफ की मदद माँगने में सहायता कर सकता हूँ। आप क्या चाहेंगे?',
                             'Medical aur medicine ke sawaalon ke liye doctor se baat karein. Main appointment book karne ya staff ki help maangne mein madad kar sakta hoon. Aap kya chahenge?')
        if topic == 'out_of_scope':
            return localized(lang, 'I can only help with hospital information, appointments and staff requests.',
                             'मैं सिर्फ अस्पताल की जानकारी, बुकिंग और स्टाफ सहायता में मदद कर सकता हूँ।',
                             'Main sirf hospital information, booking aur staff requests mein help kar sakta hoon.')
        if topic not in TOPICS:
            topic = 'other'
        if topic != 'other':
            fact = os.getenv('SWAGAT_HOSPITAL_' + topic.upper(), '').strip()
            if fact:
                return fact
        subject = TOPICS[topic][('en', 'hi', 'hinglish').index(lang)]
        if repeated or call.case_requested:
            return localized(lang, f'Please check with reception about {subject}. I don’t have a verified source for it.',
                             'कृपया रिसेप्शन से पुष्टि करें। मेरे पास सत्यापित जानकारी नहीं है।',
                             f'{subject} reception se confirm karein. Mere paas verified information nahi hai.')
        self.offer = True
        return localized(lang, f'I can’t verify {subject} from the hospital information I have. Would you like me to request staff assistance?',
                         f'अस्पताल की सूची से इसकी पुष्टि नहीं हो सकी — {subject}। क्या आप स्टाफ की मदद चाहेंगे?',
                         f'Mere paas {subject} ki verified information nahi hai. Staff ki help chahiye?')
