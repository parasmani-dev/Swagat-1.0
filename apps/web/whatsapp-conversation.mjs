const MAX_MESSAGE_CHARS = 4000;
const MAX_REPLY_CHARS = 1000;
const MAX_SESSIONS = 10_000;

const SAFE_FALLBACK = 'I can help with hospital appointments, rescheduling, cancellations, report status, or connecting you to staff. Please tell me what you need.';
const VERIFY = 'For private appointment details, please verify in the Swagat patient portal or contact the hospital front desk.';

function clean(value) {
  return String(value ?? '').trim().replace(/\s+/g, ' ').slice(0, MAX_MESSAGE_CHARS);
}

export function createWhatsAppConversationService({ clock = () => Date.now() } = {}) {
  const seen = new Set();
  const rate = new Map();

  function allowed(number) {
    const now = clock();
    const entry = rate.get(number);
    if (!entry || now - entry.startedAt >= 60_000) {
      rate.set(number, { startedAt: now, count: 1 });
      return true;
    }
    entry.count += 1;
    return entry.count <= 20;
  }

  function answer(text) {
    const lower = text.toLocaleLowerCase('en-IN');
    if (/\b(hi|hello|hey|namaste|नमस्ते|नमस्कार)\b/u.test(lower)) return 'Namaste! I am Swagat reception. I can help with appointments, rescheduling, cancellations, report status, or staff support.';
    if (/\b(human|person|staff|agent|nurse|help)\b/.test(lower)) return 'I can connect you to hospital staff. Please describe your administrative request without sharing medical details here.';
    if (/\b(cancel|cancellation|रद्द)\b/.test(lower)) return `I can help start an appointment cancellation. ${VERIFY}`;
    if (/\b(resched|change.*appointment|move.*appointment|बदल)\b/.test(lower)) return `I can help start rescheduling. ${VERIFY}`;
    if (/\b(book|appointment|slot|doctor|अपॉइंटमेंट|डॉक्टर)\b/.test(lower)) return `I can help with appointment booking. ${VERIFY}`;
    if (/\b(report|delay|रिपोर्ट)\b/.test(lower)) return `I can help check a report-status update. ${VERIFY}`;
    if (/\b(diagnos|symptom|medicine|medication|treatment|इलाज|दवा)\b/.test(lower)) return 'I cannot provide medical advice or diagnoses. Please contact a clinician or hospital staff member.';
    if (/\b(stop|unsubscribe|opt.?out)\b/.test(lower)) return 'Your notification preference must be changed through the verified patient portal or hospital staff.';
    return SAFE_FALLBACK;
  }

  return {
    async reply({ messageId, from, text }) {
      const body = clean(text);
      if (!messageId || !from || !body) return { reply: SAFE_FALLBACK, duplicate: false };
      if (seen.has(messageId)) return { duplicate: true };
      seen.add(messageId);
      while (seen.size > MAX_SESSIONS) seen.delete(seen.values().next().value);
      if (!allowed(from)) return { reply: 'Please wait a moment before sending another message.', duplicate: false };
      return { reply: answer(body).slice(0, MAX_REPLY_CHARS), duplicate: false };
    },
  };
}
