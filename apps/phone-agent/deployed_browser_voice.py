"""Server-side lease and patient API for the deployed browser voice service."""
import asyncio
import json
import re
from urllib.error import HTTPError
from urllib.parse import urlsplit
from urllib.request import HTTPRedirectHandler, Request, build_opener

from conversation import ApiError


class NoRedirect(HTTPRedirectHandler):
    def redirect_request(self, request, fp, code, message, headers, target):
        return None


class DeployedBrowserVoice:
    def __init__(self, origin, secret):
        parsed = urlsplit(origin)
        if (parsed.scheme != 'https' or not parsed.hostname or parsed.username or parsed.password
                or parsed.path or parsed.query or parsed.fragment or len(secret) < 32):
            raise ValueError('Configure the HTTPS app origin and a shared browser voice service secret.')
        self.origin = origin
        self.secret = secret
        self.opener = build_opener(NoRedirect())

    async def request(self, action, data):
        def send():
            request = Request(f'{self.origin}/browser-voice/internal/{action}',
                              data=json.dumps(data).encode(), method='POST',
                              headers={'Content-Type': 'application/json', 'X-Swagat-Voice-Key': self.secret})
            try:
                with self.opener.open(request, timeout=5) as response:
                    return json.load(response)
            except HTTPError as error:
                error.close()
                raise ApiError(error.code, 'VOICE_CALLBACK_REJECTED') from None
        return await asyncio.to_thread(send)

    async def claim(self, protocols):
        ticket_protocols = [protocol for protocol in protocols if re.fullmatch(r'swagat-call\.[\w-]{43}', protocol)]
        if 'swagat-voice' not in protocols or len(ticket_protocols) != 1:
            raise ApiError(403, 'INVALID_CALL_PROTOCOL')
        return (await self.request('claim', {'ticket': ticket_protocols[0].split('.', 1)[1]}))['callId']


class DeployedPatientApi:
    # A local marker lets the existing conversation enter its verified state.
    # The gateway checks the patient's actual account on every request.
    service_token = 'deployed-call'

    def __init__(self, gateway, call_id):
        self.gateway = gateway
        self.call_id = call_id

    async def request(self, path, *, body=None, token=None, key=None, voice_call=None):
        return await self.gateway.request('api', {
            'callId': self.call_id, 'path': path, 'method': 'GET' if body is None else 'POST',
            'data': body, 'key': key,
        })
