"""Sarvam speech adapters using the synchronous audio REST endpoints."""
import asyncio
import base64
import io
import json
import wave
from speech_audio import normalize_speech_pcm
from urllib.request import Request, urlopen
from urllib.error import HTTPError
from uuid import uuid4


class SarvamSpeechError(Exception):
    """A speech request failed or returned unsupported audio."""


class SarvamSpeech:
    def __init__(self, api_key, stt_model='saaras:v4', tts_model='bulbul:v4-flash', speaker='shubh_enhi_ads', *, opener=urlopen):
        if not api_key or not api_key.strip():
            raise ValueError('Set SARVAM_API_KEY when using Sarvam speech.')
        self.api_key = api_key
        self.stt_model = stt_model
        self.tts_model = tts_model
        self.speaker = speaker
        self.opener = opener

    async def _request(self, endpoint, body, content_type):
        def send():
            request = Request('https://api.sarvam.ai' + endpoint, data=body, headers={
                'api-subscription-key': self.api_key,
                'Content-Type': content_type,
                'Accept': 'application/json',
            }, method='POST')
            try:
                with self.opener(request, timeout=15) as response:
                    return json.load(response)
            except HTTPError as error:
                # Do not propagate a provider error body containing speech or credentials.
                error.close()
                raise SarvamSpeechError(f'Sarvam HTTP {error.code}') from None
            except (OSError, ValueError) as error:
                raise SarvamSpeechError('Sarvam speech request failed') from None
        return await asyncio.to_thread(send)

    async def recognize(self, audio, sample_rate, *, keyterms=None):
        if not audio or len(audio) % 2 or sample_rate not in (8000, 16000):
            raise ValueError('Expected nonempty mono PCM at 8 or 16 kHz.')
        wav = io.BytesIO()
        with wave.open(wav, 'wb') as output:
            output.setparams((1, 2, sample_rate, 0, 'NONE', 'not compressed'))
            output.writeframes(normalize_speech_pcm(audio))
        boundary = 'swagat-' + uuid4().hex
        parts = []
        fields = {'model': self.stt_model, 'language_code': 'unknown', 'mode': 'transcribe' if keyterms == [] else 'codemix'}
        if self.stt_model == 'saaras:v4' and keyterms:
            fields['keyterms'] = json.dumps(keyterms, ensure_ascii=False)
        for name, value in fields.items():
            parts.append(f'--{boundary}\r\nContent-Disposition: form-data; name="{name}"\r\n\r\n{value}\r\n'.encode())
        parts.append(f'--{boundary}\r\nContent-Disposition: form-data; name="file"; filename="utterance.wav"\r\nContent-Type: audio/wav\r\n\r\n'.encode() + wav.getvalue() + b'\r\n')
        parts.append(f'--{boundary}--\r\n'.encode())
        result = await self._request('/speech-to-text', b''.join(parts), f'multipart/form-data; boundary={boundary}')
        transcript = result.get('transcript')
        if not isinstance(transcript, str):
            raise SarvamSpeechError('Missing speech transcript')
        return transcript.strip()

    async def synthesize(self, text, language='en'):
        if not text.strip() or len(text) > 2500:
            raise ValueError('Sarvam text must contain between 1 and 2500 characters.')
        payload = {'text': text, 'language_code': 'en-IN' if language == 'en' else 'hi-IN',
                   'model': self.tts_model, 'speaker': self.speaker, 'speech_sample_rate': 8000,
                   'output_audio_codec': 'wav', 'enable_preprocessing': True}
        result = await self._request('/text-to-speech', json.dumps(payload, ensure_ascii=False).encode(), 'application/json')
        try:
            audios = result['audios']
            if not isinstance(audios, list) or not audios:
                raise ValueError('Missing audio')
            chunks = []
            for encoded in audios:
                with wave.open(io.BytesIO(base64.b64decode(encoded, validate=True)), 'rb') as wav:
                    if (wav.getnchannels(), wav.getsampwidth(), wav.getframerate()) != (1, 2, 8000):
                        raise ValueError('Unsupported WAV format')
                    chunks.append(wav.readframes(wav.getnframes()))
            pcm = b''.join(chunks)
            if not pcm or len(pcm) % 2:
                raise ValueError('Empty or malformed PCM')
            return pcm
        except (KeyError, TypeError, ValueError, wave.Error, EOFError):
            raise SarvamSpeechError('Invalid speech audio') from None
