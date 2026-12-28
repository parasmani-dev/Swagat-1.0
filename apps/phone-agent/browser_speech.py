"""Streaming Sarvam transport used by the loopback browser agent."""
import asyncio
import base64
import json
from contextlib import aclosing
from urllib.parse import urlencode

from websockets.asyncio.client import connect

from openai_voice import OpenAISpeech
from sarvam_voice import SarvamSpeech, SarvamSpeechError


class BrowserSpeech:
    def __init__(self, pipeline, *, connector=connect):
        self.stt = getattr(pipeline, 'recognition', None)
        self.tts = getattr(pipeline, 'synthesis', None)
        self.streaming_stt = isinstance(self.stt, SarvamSpeech) and self.stt.stt_model in {
            'saaras:v4', 'saaras:v3-realtime'}
        self.streaming_tts = isinstance(self.tts, OpenAISpeech) or (
            isinstance(self.tts, SarvamSpeech) and self.tts.tts_model in {'bulbul:v4-flash', 'bulbul:v3'}
        )
        self.connect = connector

    def socket(self, endpoint, params, provider):
        return self.connect('wss://api.sarvam.ai/' + endpoint + '?' + urlencode(params),
                            additional_headers={'Api-Subscription-Key': provider.api_key},
                            open_timeout=5, close_timeout=0.5)

    async def recognize(self, chunks, keyterms):
        params = dict(language_code='auto', model=self.stt.stt_model, stream_type='fast',
                      mode='codemix' if keyterms else 'transcribe', endpointing='manual',
                      encoding='linear16', sample_rate=16000)
        if keyterms and self.stt.stt_model == 'saaras:v4':
            params['keyterms'] = json.dumps([term[:64] for term in keyterms[:50]], ensure_ascii=False)
        async with self.socket('speech-to-text-realtime/ws', params, self.stt) as socket:
            started = json.loads(await asyncio.wait_for(socket.recv(), 5))
            if started.get('event') != 'session.begin':
                raise SarvamSpeechError('Streaming recognition setup failed')

            async def upload():
                await socket.send('{"event":"speech_start"}')
                while chunk := await chunks.get():
                    await socket.send(chunk)
                await socket.send('{"event":"speech_end"}')

            async def final():
                async for raw in socket:
                    message = json.loads(raw)
                    if message.get('event') == 'transcript.final':
                        return message['text'].strip()
                    if message.get('event') == 'error':
                        raise SarvamSpeechError('Streaming recognition failed')
                raise SarvamSpeechError('Streaming recognition closed before final transcript')

            tasks = [asyncio.create_task(upload()), asyncio.create_task(final())]
            try:
                _, transcript = await asyncio.gather(*tasks)
                return transcript
            finally:
                for task in tasks:
                    task.cancel()
                await asyncio.gather(*tasks, return_exceptions=True)

    async def synthesize(self, text, language):
        if isinstance(self.tts, OpenAISpeech):
            async with aclosing(self.tts.stream_synthesis(text)) as chunks:
                async for audio in chunks:
                    yield audio
            return
        params = {'model': self.tts.tts_model, 'send_completion_event': 'true'}
        async with self.socket('text-to-speech/ws', params, self.tts) as socket:
            await socket.send(json.dumps({'type': 'config', 'data': {
                'language_code': 'en-IN' if language == 'en' else 'hi-IN',
                'speaker': self.tts.speaker, 'speech_sample_rate': 8000,
                'output_audio_codec': 'linear16', 'enable_preprocessing': True,
            }}))
            await socket.send(json.dumps({'type': 'text', 'data': {'text': text}}))
            await socket.send('{"type":"flush"}')
            while True:
                message = json.loads(await asyncio.wait_for(socket.recv(), 10))
                kind = message.get('type')
                if kind == 'audio':
                    audio = base64.b64decode(message['data']['audio'], validate=True)
                    if not audio or len(audio) % 2:
                        raise SarvamSpeechError('Invalid streaming PCM')
                    yield audio
                elif kind == 'event' and message.get('data', {}).get('event_type') == 'final':
                    return
                elif kind == 'error':
                    raise SarvamSpeechError('Streaming synthesis failed')
