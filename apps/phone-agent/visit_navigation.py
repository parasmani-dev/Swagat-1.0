"""Public directory navigation. Keep only the service category across related turns."""
import re

from hospital_vocabulary import clean


CHEST_SYMPTOMS = re.compile(
    r'\b(?:chest (?:pain|pressure|tightness)|heart pain|pain in (?:my |the )?(?:chest|heart)|'
    r'(?:chest|heart) hurts|(?:seene|dil) (?:mein|me) dard)\b|(?:सीने|छाती|दिल) में दर्द'
)
CURRENT_CHEST_REPORT = re.compile(
    r'\b(?:i (?:have|am having|m having|am experiencing|m experiencing|feel) '
    r'(?:a |some |sudden |severe )*(?:chest (?:pain|pressure|tightness)|heart pain|'
    r'pain in (?:my |the )?(?:chest|heart))|my (?:chest|heart) hurts|'
    r'(?:seene|dil) (?:mein|me) dard(?: hai)?)\b|(?:सीने|छाती|दिल) में दर्द'
)
EMERGENCY_SIGNS = re.compile(
    r'\b(?:can t breathe|cannot breathe|difficulty breathing|shortness of breath|trouble breathing|'
    r'throat (?:is )?closing|lips (?:are |turned )?blue|'
    r'uncontrolled bleeding|bleeding won t stop|unconscious|passed out|slurred speech|'
    r'open fracture|bone (?:is )?(?:sticking|poking) out|bone (?:is )?through (?:the |my )?skin|'
    r'vomiting blood|blood in (?:my |the )?vomit|'
    r'face drooping|sudden (?:weakness|vision loss|loss of vision)|'
    r'(?:severe|sudden) (?:(?:stomach|abdominal|belly) pain|pain in (?:my |the )?(?:stomach|abdomen|belly))|'
    r'(?:stomach|abdominal|belly) pain (?:is )?(?:severe|unbearable)|sudden severe headache|saans nahi aa rahi)\b|सांस नहीं आ रही'
)
CHEST_ENDED = re.compile(r'\b(?:went away|has stopped|it stopped|pain stopped|comes and goes|no longer hurts|'
                         r'gone now|no pain now)\b')
CHEST_HIGH_RISK = re.compile(
    r'\b(?:doesn t go away|won t go away|hasn t stopped|still (?:there|hurts)|'
    r'pain spreads|spreading to|radiat(?:es|ing) to|sweat(?:y|ing)|light headed)\b'
)
INJURY_DIFFICULTY = re.compile(r'\b(?:can t|cannot|unable to) (?:walk|bear weight|put (?:any )?weight)\b')
LIMB_FRACTURE = re.compile(
    r'\b(?:(?:fracture(?:d)?|broke|broken) (?:in |on |of |to )?(?:my |the |a )?'
    r'(?:elbow|arm|wrist|hand|finger|shoulder|leg|hip|knee|ankle|foot|toe)|'
    r'(?:elbow|arm|wrist|hand|finger|shoulder|leg|hip|knee|ankle|foot|toe) fracture)\b'
)

NEGATION = re.compile(
    r'\b(?:no|without|deny|denies|don t have|doesn t have|do not have|does not have|'
    r'didn t have|did not have|not (?:having|experiencing|feeling))\b'
)
CLAUSE = re.compile(
    r'[.!?;,]+|\b(?:but|however|instead|although|except)\b|'
    r'\b(?:and|or) (?=(?:i|we|he|she|they) (?:have|has|am|are|is|feel|feels)\b)', re.I
)
CHILD_PATIENT = re.compile(
    r'\b(?:(?:my|our|your|the|a) (?:young )?(?:child|baby|infant|toddler|kid|newborn)|'
    r'\d{1,2} year old (?:child|son|daughter|boy|girl)|mera bachcha|mere bachche)\b|मेरा बच्चा|मेरे बच्चे'
)

SERVICE_TERMS = {
    'dermatology': r'\b(?:skin|rash|rashes|acne|pimples?|eczema|itchy scalp|hair loss|khujli)\b|त्वचा|खुजली|मुंहासे',
    'orthopedics': r'\b(?:knee|joint|shoulder|ankle|wrist|elbow|bone|hip|back|ghutne|kamar) '
                   r'(?:(?:mein|me|ka|ki) )?(?:pain|ache|hurts?|stiffness|dard)\b|'
                   r'\b(?:backache|pain in (?:my |the )?(?:knee|shoulder|back|joints?|ankle|hip|wrist))\b|'
                   r'\b(?:sprain(?:ed)?|strain(?:ed)?) (?:on |in |of )?(?:my |the |a )?(?:leg|foot|ankle|knee|wrist|arm)\b|'
                   r'\b(?:leg|foot|ankle|knee|wrist|arm) (?:sprain|strain)\b|'
                   r'\b(?:twisted|rolled|injured|hurt) (?:my |the |an? )?(?:ankle|wrist|knee|elbow|shoulder|foot)\b|'
                   r'\b(?:my |the )?(?:ankle|wrist|knee|elbow|shoulder|foot) (?:hurts?|is swollen)\b|'
                   r'(?:घुटने|जोड़ों|कमर|कंधे) में दर्द',
    'ophthalmology': r'\b(?:itchy eyes|dry eyes|eye irritation|eye checkup|eye exam)\b',
    'ent': r'\b(?:earache|ear pain|sinus problems|nasal congestion|blocked nose|kaan mein dard)\b|कान में दर्द',
    'dentistry': r'\b(?:toothache|tooth pain|gum problems|dental|daant mein dard)\b|दांत में दर्द',
    'gynecology': r'\b(?:irregular periods|menstrual problems|prenatal care|pregnancy checkup)\b',
    'general': r'\b(?:fever|cough|cold|headache|fatigue|food poisoning|foodborne illness|'
               r'diarrh(?:oe|e)a|nausea|vomiting|stomach ache|stomach pain|abdominal pain|'
               r'pain in (?:my |the )?(?:stomach|abdomen|belly)|sore throat|bukhar|sar dard)\b|बुखार|खांसी|सिर दर्द',
}


def visit_category(text, previous=None):
    clauses = [re.sub(r'^no (?=(?:i|we|he|she|they)\b)', '', clean(clause))
               for clause in CLAUSE.split(text)]
    # Keep the positive part before a negation and inspect subsequent clauses independently.
    positive_clauses = [NEGATION.split(clause, maxsplit=1)[0] for clause in clauses]
    phrase = ' . '.join(positive_clauses)
    if EMERGENCY_SIGNS.search(phrase):
        return 'emergency'
    if CHEST_SYMPTOMS.search(phrase):
        if CHEST_HIGH_RISK.search(phrase):
            return 'emergency'
        if CHEST_ENDED.search(phrase):
            return 'prompt_care'
        return 'chest_review'
    if LIMB_FRACTURE.search(phrase):
        return 'fracture'
    matches = [service for service, pattern in SERVICE_TERMS.items() if re.search(pattern, phrase)]
    if not matches and previous == 'chest_review' and CHEST_ENDED.search(clean(text)):
        return 'prompt_care'
    if ('orthopedics' in matches or previous in {'orthopedics', 'fracture'}) and INJURY_DIFFICULTY.search(phrase):
        return 'prompt_care'
    if previous == 'orthopedics' and re.search(r'\b(?:broke|fractured) it\b|\bit (?:is|might be|could be) broken\b', phrase):
        return 'fracture'
    if any(CHILD_PATIENT.search(clause) and (
            not NEGATION.search(original) or any(re.search(pattern, clause) for pattern in SERVICE_TERMS.values())
    ) for original, clause in zip(clauses, positive_clauses)):
        return 'pediatrics'
    if len(matches) > 1:
        return 'mixed'
    return matches[0] if matches else None


def reports_current_chest_symptoms(text):
    category = visit_category(text)
    if category not in {'chest_review', 'emergency'}:
        return False
    if CHEST_SYMPTOMS.fullmatch(clean(text)):
        return True
    return any(
        CURRENT_CHEST_REPORT.search(NEGATION.split(clean(clause), maxsplit=1)[0])
        for clause in CLAUSE.split(text)
    )


def describes_concern(text):
    return bool(re.search(
        r'\b(?:i (?:have|feel|am experiencing|m experiencing)|my \w+ (?:hurts?|aches?)|'
        r'for (?:my|this|the) (?:symptoms?|problem|pain|discomfort))\b', clean(text)
    ))


def refers_to_previous_concern(text):
    phrase = re.sub(r'^(?:(?:can|could) you tell me |please tell me |tell me )', '', clean(text))
    return bool(re.fullmatch(
        r'(?:and |so )?(?:(?:(?:which|what) (?:(?:kind|type) of )?(?:doctor |specialist |department )?|who |where )'
        r'(?:should|can|could|do) (?:i|we) (?:visit|see|consult|go|go to)|'
        r'who (?:is|s) (?:the |a )?(?:doctor|specialist)|'
        r'(?:which|what) (?:doctor|specialist|department) (?:handles|treats|sees) (?:this|that|it))'
        r'(?: (?:for|about) (?:that|this|it))?(?: please)?', phrase,
    ))


def asks_which_doctor_to_visit(text, *, allow_implicit=False):
    phrase = clean(text)
    if re.search(r'\b(?:medicine|medication|dosage|dose|prescribe|treatment|diagnose|booked|did i|am i seeing)\b', phrase):
        return False
    if allow_implicit and refers_to_previous_concern(text):
        return True
    if visit_category(text) and re.search(r'\bwhat (?:should|can) (?:i|we) do\b', phrase):
        return True
    if re.search(
        r'\b(?:(?:which|what) (?:(?:kind|type) of )?(?:doctor|specialist|department) '
        r'(?:(?:should|can|could|do|would) (?:i|we|you|my child)|for|to visit|to see)|'
        r'who (?:should|can) i (?:see|consult|visit)|(?:recommend|suggest) (?:a |an |the )?(?:doctor|specialist|department)|'
        r'who (?:is|s) (?:the |a )?(?:doctor|specialist) for|'
        r'(?:kis|kaun se|kons[ae]) (?:doctor|department))\b|(?:किस|कौन से) (?:डॉक्टर|विभाग)', phrase
    ):
        return True
    return bool((allow_implicit or visit_category(text)) and re.search(
        r'\b(?:where|which) (?:should|can|could) (?:i|we) (?:visit|go|consult)\b', phrase))
