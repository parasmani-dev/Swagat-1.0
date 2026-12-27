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
from datetime import date, datetime, timedelta, timezone
from pathlib import Path
from uuid import uuid4

from fastapi import FastAPI, WebSocket, WebSocketDisconnect
from fastapi.responses import FileResponse
import uvicorn

from conversation import ApiError, Conversation, SwagatApi, DIGITS, parse_digits, normalized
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
    if any(re.fullmatch(r'orthop[ae]edics(?: department)?', normalized(department['name']))
           for department in conversation.departments):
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
    candidate = ' '.join(text.casefold().strip().rstrip('.!?।').replace(',', ' ').split())
    try:
        return date.fromisoformat(candidate)
    except ValueError:
        pass
    match = re.fullmatch(rf'(.+?)\s*({MONTH_PATTERN})(?:\s+(.+))?', candidate)
    if not match:
        return None
    day_text, month_text, year_text = match.groups()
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
    def __init__(self, model, questions):
        self.model = model
        self.questions = questions

    async def choose(self, text, state, language, actions, doctors, slots, departments=None):
        if 'date' in actions and not self.questions.pending_availability:
            requested = local_calendar_date(text, hospital_today())
            if requested:
                return {'action': 'date', 'date': requested.isoformat(), 'language': language}
        options = {}
        if isinstance(self.model, OpenAIConversation) and self.questions.previous:
            options['context'] = {'topic': self.questions.previous,
                                  'previous_public_questions': self.questions.history[-3:],
                                  'availability_date': self.questions.availability_date,
                                  'availability_doctor_id': self.questions.availability_doctor,
                                  'awaiting_availability_date': bool(self.questions.pending_availability),
                                  'department': (self.questions.department or {}).get('name'),
                                  'offered_staff': self.questions.offer}
        return await self.model.choose(text, state, language, actions, doctors, slots, departments=departments, **options)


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


def create_app(model, speech, api, *, clock=lambda: datetime.now(HOSPITAL_TIME)):
    app = FastAPI()

    @app.get('/')
    async def page():
        return FileResponse(Path(__file__).with_name('local_voice.html'))

    @app.websocket('/conversation')
    async def socket(ws: WebSocket):
        origin = ws.headers.get('origin')
        if origin not in {'http://127.0.0.1:5003', 'http://localhost:5003'}:
            await ws.close(code=1008)
            return
        await ws.accept()
        call_id = 'local-' + str(uuid4())
        task = None
        connected = True
        emergency_context = False
        async def handoff(priority):
            body = {'callId': call_id, 'priority': priority, 'summary': 'Browser caller requested staff assistance.'}
            if conversation.department_id:
                body['departmentId'] = conversation.department_id
            else:
                departments = await api.request('/directory/departments')
                primary = next((row for row in departments if row['departmentId'] in {'general-medicine', 'general'}), None)
                if primary:
                    body['departmentId'] = primary['departmentId']
            return await api.request('/escalations', body=body, token=api.service_token)
        writer = GroundedAnswers(model.client, model.model) if isinstance(model, OpenAIConversation) else None
        questions = HospitalQuestions(writer)
        conversation = Conversation(api, LocalDateModel(model, questions), call_id, handoff, questions=questions)

        async def send_reply(text):
            if conversation.state == 'pin':
                await ws.send_json({'type': 'pin_required', 'text': text})
                return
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
                if emergency_reply(enquiry, None, clock()):
                    emergency = await api.request('/directory/emergency')
                    result = emergency_reply(enquiry, emergency, clock())
                emergency_context = result is not None
                if result:
                    conversation.language, reply = result
                    conversation.last_action = 'emergency_information'
                    questions.offer = False
                    questions.pending_availability = None
                    if conversation.state == 'confirm':
                        conversation.interrupt()
                        conversation.selected = None
                        conversation.state = 'slots'
                elif not urgent:
                    reply = await local_doctor_count_reply(text, conversation, api)
                    if reply is None:
                        reply = unavailable_orthopedics_reply(text, conversation)
                    if reply is None and not questions.pending_availability:
                        reply = await local_date_reply(text, conversation, api)
                if reply is None:
                    reply = await conversation.handle(text)
                else:
                    questions.offer = False
                if conversation.state == 'confirm' and conversation.last_action in {
                        'clarify_help', 'specialty_unavailable', 'doctors_on_date'}:
                    conversation.selected = None
                    conversation.state = 'slots'
                if conversation.last_action == 'clarify_help':
                    questions.offer = False
                if reply and connected:
                    stage = "Speech synthesis"
                    await send_reply(reply)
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
                                await send_reply(await conversation.verify_private_pin(pin))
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

    return app


if __name__ == '__main__':
    model, speech = create_openai_adapters()
    api = SwagatApi(os.environ.get('SWAGAT_API_URL', 'http://127.0.0.1:4100/v1'),
                    os.environ.get('SWAGAT_SERVICE_TOKEN') or 'mock-service')
    uvicorn.run(create_app(model, speech, api), host='127.0.0.1', port=5003, access_log=False, ws_max_size=MAX_AUDIO_BYTES + 1024)
