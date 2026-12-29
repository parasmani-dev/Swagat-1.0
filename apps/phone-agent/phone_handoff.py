"""Submit Exotel handoffs to the account portal using a phone-specific key."""
import json
from urllib.parse import urlsplit
from urllib.request import Request, build_opener

from deployed_browser_voice import NoRedirect


class PhoneHandoff:
    def __init__(self, origin, secret):
        parsed = urlsplit(origin)
        if (parsed.scheme != 'https' or not parsed.hostname or parsed.username or parsed.password
                or parsed.path or parsed.query or parsed.fragment or len(secret) < 32):
            raise ValueError('Set an HTTPS portal origin and a phone handoff secret of at least 32 characters.')
        self.origin = origin
        self.secret = secret
        self.opener = build_opener(NoRedirect())

    def request(self, path, body):
        request = Request(self.origin + '/exotel-handoff/' + path, data=json.dumps(body).encode(), headers={
            'Content-Type': 'application/json', 'X-Swagat-Handoff': self.secret,
        })
        with self.opener.open(request, timeout=4) as response:
            try:
                return json.load(response)
            except ValueError:
                raise OSError('Phone handoff returned an invalid result.') from None

    def verify(self):
        request = Request(self.origin + '/exotel-handoff/status', headers={'X-Swagat-Handoff': self.secret})
        with self.opener.open(request, timeout=4) as response:
            if json.load(response).get('enabled') is not True:
                raise ValueError('Portal handoff is disabled.')

    def create_case(self, call_id, phrase):
        result = self.request('request', {
            'callId': call_id, 'priority': {'emergency': 'EMERGENCY', 'urgent': 'SENSITIVE'}.get(phrase, 'ROUTINE'),
        })
        if not isinstance(result, dict) or not result.get('caseId'):
            raise OSError('Phone handoff did not return a case.')
        return result['caseId']

    def accepted(self, case_id, call_id):
        result = self.request('check', {'callId': call_id, 'caseId': case_id})
        return isinstance(result, dict) and result.get('accepted') is True

    def missed(self, call_id):
        self.request('missed', {'callId': call_id})
