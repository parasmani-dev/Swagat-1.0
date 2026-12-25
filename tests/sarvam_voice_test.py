"""Offline Sarvam protocol and provider-selection tests."""
import base64
import io
import json
import os
from pathlib import Path
import sys
from types import SimpleNamespace
import unittest
from unittest.mock import patch
from urllib.error import HTTPError
import wave

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / 'apps' / 'phone-agent'))
from sarvam_voice import SarvamSpeech, SarvamSpeechError
from speech_audio import normalize_speech_pcm
from openai_voice import OpenAISpeech, OpenAIConversation, create_openai_adapters

PCM = b'\x01\x00' * 80


def audio_response(rate=8000, pcm=PCM):
    buffer = io.BytesIO()
    with wave.open(buffer, 'wb') as output:
        output.setparams((1, 2, rate, 0, 'NONE', 'not compressed'))
        output.writeframes(pcm)
    return base64.b64encode(buffer.getvalue()).decode()


class SarvamTests(unittest.IsolatedAsyncioTestCase):
    def setUp(self):
        self.calls = []
        self.results = []
        self.speech = SarvamSpeech('synthetic-key', opener=self.open)

    def open(self, request, timeout):
        self.calls.append((request, timeout))
        result = self.results.pop(0)
        if isinstance(result, Exception):
            raise result
        return io.BytesIO(json.dumps(result, ensure_ascii=False).encode())

    def test_pcm_gain_is_bounded_and_silence_preserved(self):
        import struct
        quiet = struct.pack('<hhhh', 1000, -1000, 500, -500)
        amplified = struct.unpack('<hhhh', normalize_speech_pcm(quiet))
        self.assertEqual(amplified, (4000, -4000, 2000, -2000))
        loud = struct.pack('<hh', 20000, -20000)
        self.assertEqual(normalize_speech_pcm(loud), loud)
        self.assertEqual(normalize_speech_pcm(bytes(160)), bytes(160))

    async def test_transcription_auto_language_and_wav(self):
        self.results.extend([{'transcript': value} for value in ['appointment', 'मुझे डॉक्टर चाहिए', 'Doctor की appointment चाहिए']])
        for expected in ['appointment', 'मुझे डॉक्टर चाहिए', 'Doctor की appointment चाहिए']:
            self.assertEqual(await self.speech.recognize(PCM, 16000), expected)
            request, timeout = self.calls[-1]
            self.assertEqual(request.full_url, 'https://api.sarvam.ai/speech-to-text')
            self.assertEqual(request.get_header('Api-subscription-key'), 'synthetic-key')
            self.assertEqual(timeout, 15)
            self.assertIn(b'saaras:v4', request.data)
            self.assertIn(b'codemix', request.data)
            self.assertIn(b'unknown', request.data)
            start = request.data.index(b'RIFF')
            with wave.open(io.BytesIO(request.data[start:]), 'rb') as wav:
                self.assertEqual(wav.getframerate(), 16000)
                self.assertEqual(wav.readframes(80), PCM)

    async def test_hospital_keyterms_and_private_verification(self):
        self.results.extend([{'transcript': 'cardiology'}, {'transcript': '123456'}])
        await self.speech.recognize(PCM, 16000, keyterms=['cardiology', 'Dr. Test'])
        self.assertIn(b'name="keyterms"', self.calls[-1][0].data)
        self.assertIn(b'Dr. Test', self.calls[-1][0].data)
        await self.speech.recognize(PCM, 16000, keyterms=[])
        self.assertNotIn(b'name="keyterms"', self.calls[-1][0].data)
        self.assertIn(b'transcribe', self.calls[-1][0].data)

    async def test_synthesis_language_and_telephony_pcm(self):
        for language, text in [('en', 'Hello'), ('hi', 'नमस्ते'), ('hinglish', 'Hello, appointment चाहिए')]:
            self.results.append({'audios': [audio_response(), audio_response()]})
            self.assertEqual(await self.speech.synthesize(text, language), PCM * 2)
            request, _ = self.calls[-1]
            self.assertEqual(request.full_url, 'https://api.sarvam.ai/text-to-speech')
            body = json.loads(request.data)
            self.assertEqual(body['text'], text)
            self.assertEqual(body['language_code'], 'en-IN' if language == 'en' else 'hi-IN')
            self.assertEqual(body['model'], 'bulbul:v4-flash')
            self.assertEqual(body['speech_sample_rate'], 8000)
            self.assertEqual(body['output_audio_codec'], 'wav')

    async def test_invalid_response_and_http_error(self):
        for payload in ({}, {'audios': []}, {'audios': ['bad']}, {'audios': [audio_response(16000)]}):
            self.results.append(payload)
            with self.assertRaises(SarvamSpeechError):
                await self.speech.synthesize('Hello')
        self.results.append({'transcript': None})
        with self.assertRaises(SarvamSpeechError):
            await self.speech.recognize(PCM, 16000)
        self.results.append(HTTPError('https://api.sarvam.ai', 429, 'private', {}, io.BytesIO(b'secret')))
        with self.assertRaisesRegex(SarvamSpeechError, '^Sarvam HTTP 429$'):
            await self.speech.recognize(PCM, 16000)

    async def test_invalid_input_never_calls_provider(self):
        for audio, rate in [(b'', 16000), (b'x', 16000), (PCM, 44100)]:
            with self.assertRaises(ValueError):
                await self.speech.recognize(audio, rate)
        with self.assertRaises(ValueError):
            await self.speech.synthesize(' ')
        self.assertEqual(self.calls, [])

    def test_provider_selection(self):
        fake_openai = SimpleNamespace(AsyncOpenAI=lambda **kwargs: object())
        with patch.dict(sys.modules, {'openai': fake_openai}), patch.dict(os.environ, {'SARVAM_API_KEY': 'synthetic'}, clear=True):
            conversation, speech = create_openai_adapters()
            self.assertIsInstance(conversation, OpenAIConversation)
            self.assertIsInstance(speech.recognition, SarvamSpeech)
            self.assertIsInstance(speech.synthesis, SarvamSpeech)
            self.assertEqual(speech.recognition.stt_model, 'saaras:v4')
            for stt, tts, expected_stt, expected_tts in [
                ('openai', 'openai', OpenAISpeech, OpenAISpeech),
                ('openai', 'sarvam', OpenAISpeech, SarvamSpeech),
                ('sarvam', 'openai', SarvamSpeech, OpenAISpeech),
            ]:
                os.environ.update(SWAGAT_STT_PROVIDER=stt, SWAGAT_TTS_PROVIDER=tts, SWAGAT_OPENAI_MODEL='comparison-model')
                conversation, speech = create_openai_adapters()
                self.assertEqual(conversation.model, 'comparison-model')
                self.assertIsInstance(speech.recognition, expected_stt)
                self.assertIsInstance(speech.synthesis, expected_tts)
            del os.environ['SARVAM_API_KEY']
            with self.assertRaisesRegex(ValueError, 'SARVAM_API_KEY'):
                create_openai_adapters()
            os.environ.update(SWAGAT_STT_PROVIDER='openai', SWAGAT_TTS_PROVIDER='openai')
            create_openai_adapters()
            os.environ['SWAGAT_STT_PROVIDER'] = 'invalid'
            with self.assertRaisesRegex(ValueError, 'SWAGAT_STT_PROVIDER'):
                create_openai_adapters()


if __name__ == '__main__':
    unittest.main()
