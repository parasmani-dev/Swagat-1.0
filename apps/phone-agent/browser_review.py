"""Browser-only, per-call approval of hospital-issued review changes."""
import re
from datetime import datetime, timedelta, timezone
from urllib.parse import quote
from uuid import uuid4

from conversation import ApiError

REQUEST = re.compile(r'(?:report|रिपोर्ट|review|रिव्यू|follow up).*(?:delay|late|ready|status|move|change|reschedul|देर|लेट|बदल|कब|kab|badal|shift|postpone|नहीं आई)|(?:waiting for|when is|delay|late|move|shift|change|reschedul|postpone|देर|लेट).*(?:report|review|रिपोर्ट|रिव्यू|follow up)')
YES = {'yes', 'yes please', 'confirm', 'yes confirm', 'yes move it', 'move it', 'confirm review', 'हाँ', 'हां', 'हाँ जी', 'जी हाँ', 'हाँ बदल दीजिए', 'haan', 'haan ji', 'haan kar do'}
NO = {'no', 'no thanks', 'keep it', 'keep the original', 'don t move it', 'cancel', 'नहीं', 'नही', 'मत बदलो', 'nahi', 'nahi ji'}


def stamp(value):
    return datetime.fromisoformat(value).astimezone(timezone(timedelta(hours=5, minutes=30))).strftime('%d %b %Y, %I:%M %p')


class ReviewChange:
    def __init__(self, *, account_call_id=None):
        self.account_call_id = account_call_id
        self.pending = False
        self.proposal = None

    def clear(self, call):
        if self.proposal:
            call.interrupt()
            call.state = 'done'
        self.pending = False
        self.proposal = None

    async def turn(self, call, phrase):
        if not self.proposal and not REQUEST.search(phrase):
            return None
        if re.search('[ऀ-ॿ]', phrase):
            call.language = 'hi'
        if not call.token or not (self.account_call_id or call.voice_call):
            self.clear(call)
            self.pending = True
            call.state = 'id'
            return call.say('id')
        if self.proposal:
            if phrase in NO:
                self.clear(call)
                return 'कोई बदलाव नहीं किया।' if call.language == 'hi' else 'I’ve left both appointments unchanged.'
            if phrase in YES and call.readback_complete:
                return await self.commit(call)
            if not REQUEST.search(phrase) and phrase not in YES | {'repeat', 'again', 'दोहराइए'}:
                self.clear(call)
                return 'कोई बदलाव नहीं किया। दूसरे समय के लिए रिसेप्शन से बात करें।' if call.language == 'hi' else 'Nothing changed. Reception can help with another time.'
        return await self.offer(call)

    async def offer(self, call):
        self.clear(call)
        call.interrupt()
        call.selected = None
        call.state = 'done'
        call.last_action = 'review_change'
        auth = dict(token=call.token, voice_call=call.voice_call)
        hi = call.language == 'hi'
        try:
            orders = await call.api.request('/diagnostic-orders', **auth)
            linked = [o for o in orders if o.get('scan') and o.get('review')]
            if len(linked) != 1:
                if not linked:
                    return 'स्कैन से जुड़ा रिव्यू नहीं मिला।' if hi else 'I found no review linked to a scan.'
                return 'कई रिव्यू मिले। पोर्टल पर सही रिव्यू चुनें।' if hi else 'There are multiple reviews. Please select one in the portal.'
            order = linked[0]
            scan, review = order['scan'], order['review']
            if order.get('requiresStaffFollowUp') or any(a['status'] != 'CONFIRMED' for a in (scan, review)):
                return 'कृपया रिसेप्शन से संपर्क करें।' if hi else 'Please check this visit with reception.'
            report = order['report']
            ready = report.get('actualReadyAt') or report.get('expectedReadyAt')
            approval = order.get('reviewApproval') or {}
            if not ready:
                return 'रिपोर्ट का समय अभी तय नहीं है।' if hi else 'There’s no report estimate yet.'
            status = ('रिपोर्ट तैयार है।' if hi else 'Your report is ready.') if report.get('actualReadyAt') else (
                f'रिपोर्ट का अनुमानित समय {stamp(ready)} है।' if hi else f'Report estimated for {stamp(ready)}.')
            if approval.get('status') != 'AWAITING_PATIENT':
                if order.get('reviewNeedsReschedule'):
                    return status + (' रिसेप्शन से रिव्यू की पुष्टि करें।' if hi else ' Please check the review with reception.')
                return status + (' रिव्यू का समय नहीं बदला है।' if hi else ' Your review is unchanged.')
            path = '/diagnostic-orders/' + quote(order['orderId'], safe='')
            options = await call.api.request(path + '/visit-options', **auth)
            choices = [o for o in options if o.get('approvalId') == approval['approvalId']
                       and o['scan']['slotId'] == scan['slotId']
                       and o['originalReview']['slotId'] == review['slotId'] == approval['originalSlotId']
                       and o['review']['slotId'] != review['slotId']
                       and datetime.fromisoformat(o['review']['startsAt']) >= datetime.fromisoformat(ready) + timedelta(minutes=30)]
            if not choices:
                return status + (' नया समय नहीं मिला। पुराना रिव्यू रखा है।' if hi else ' No replacement found. I kept your original review.')
            option = min(choices, key=lambda o: datetime.fromisoformat(o['review']['startsAt']))
            old, new = (stamp(option[k]['startsAt']) for k in ('originalReview', 'review'))
            self.proposal = (path, order, option, self.account_call_id or call.voice_call)
            call.state = 'confirm'
            return status + (f' स्कैन वही रहेगा। सिर्फ रिव्यू {old} से {new} पर बदल दूँ?' if hi else
                             f' Your scan stays unchanged. Move only the review from {old} to {new} IST?')
        except (ApiError, OSError, ValueError, KeyError, TypeError) as err:
            return self.failure(call, err)

    def failure(self, call, err):
        if isinstance(err, ApiError) and err.status in (401, 403):
            call.token = None
            call.voice_call = None
            call.state = 'id'
            self.pending = True
            return call.say('id')
        return call.say('failed')

    async def commit(self, call):
        path, order, option, scope = self.proposal
        self.clear(call)
        if not call.token or scope != (self.account_call_id or call.voice_call) or call.closed:
            return call.say('unknown')
        target = option['review']['slotId']
        body = dict(slotId=target, approvalId=option['approvalId'], confirmedByPatient=True)
        key = str(uuid4())
        for _ in range(2):
            if call.closed:
                return None
            try:
                saved = await call.api.request(path + '/review/reschedule', body=body, key=key,
                                               token=call.token, voice_call=scope)
            except ApiError as err:
                if err.status >= 500:
                    continue
                if err.status == 409:
                    return await self.offer(call)
                return self.failure(call, err)
            except (OSError, ValueError):
                continue
            if (isinstance(saved, dict) and saved.get('scan') == order['scan']
                    and saved.get('review') == dict(order['review'], slotId=target)):
                call.last_confirmed_slot_ids = (order['scan']['slotId'], target)
                when = stamp(option['review']['startsAt'])
                call.last_booking_reply = (f'रिव्यू {when} पर बदल गया। स्कैन वही है।' if call.language == 'hi'
                                           else f'Review moved to {when} IST. Your scan is unchanged.')
                return call.last_booking_reply
            break
        return call.say('unknown')
