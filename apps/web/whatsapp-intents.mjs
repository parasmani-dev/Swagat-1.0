const INTENTS = ['book','reschedule','cancel','report','staff','unknown'];
// Only these public administrative words can leave the process. All other words,
// names, digits, credentials and medical details are discarded, not merely redacted.
const WORDS = new Set(('book booking appointment appointments reschedule postpone move change shift cancel cancellation report reports delayed delay status staff human help tomorrow today later earlier morning evening afternoon time date new existing want need cannot attend visit schedule available availability instead another not yes no make reserve slot consultation followup').split(' '));
const ALIASES = { 'बुक':'book','बुकिंग':'booking','अपॉइंटमेंट':'appointment','अपॉइंटमेंट्स':'appointments','मुलाकात':'appointment','बदलना':'change','बदल':'change','बदलनी':'change','बदलवाना':'change','आगे':'later','रद्द':'cancel','कैंसल':'cancel','रिपोर्ट':'report','देरी':'delay','कल':'tomorrow','आज':'today','समय':'time','तारीख':'date','नहीं':'not','नया':'new','करना':'make','karna':'make','karni':'make','chahiye':'want','badalna':'change','badal':'change','badalni':'change','aage':'later','nahi':'not','kal':'tomorrow','aaj':'today','naya':'new','nayi':'new','tarikh':'date','samay':'time' };

export function publicSignals(text) {
  return [...new Set(String(text).normalize('NFKC').toLowerCase().slice(0,2000)
    .match(/[\p{L}\p{M}]+/gu)?.map(word => ALIASES[word] ?? word).filter(word => WORDS.has(word)) ?? [])].slice(0,32);
}
function localIntent(signals, previous) {
  const s = new Set(signals);
  if (s.has('reschedule') || s.has('postpone') || ['move','change','shift','instead'].some(w=>s.has(w))) return 'reschedule';
  if (s.has('cancel') || s.has('cancellation')) return 'cancel';
  if (s.has('report') || s.has('reports')) return 'report';
  if (s.has('staff') || s.has('human') || s.has('help')) return 'staff';
  if (['book','booking','reserve','new','appointment','appointments','slot','consultation'].some(w=>s.has(w))) return 'book';
  if (signals.length && INTENTS.includes(previous)) return previous;
  return 'unknown';
}

export function createWhatsAppIntentAssistant({ env, store, fetcher = fetch }) {
  const configured = Number(env.SWAGAT_WHATSAPP_LLM_DAILY_LIMIT ?? 0);
  const dailyLimit = Number.isInteger(configured) ? Math.max(0,Math.min(configured,100)) : 0;
  const model = env.SWAGAT_OPENAI_MODEL;
  const base = env.OPENAI_BASE_URL || 'https://api.openai.com/v1';
  const openai = new URL(base);
  if (openai.origin !== 'https://api.openai.com' || openai.pathname.replace(/\/$/,'') !== '/v1' || openai.username || openai.password || openai.search || openai.hash) throw Error('Use the existing OpenAI /v1 endpoint');
  return {
    async respond(text, from, portalUrl) {
      const hi = /[\u0900-\u097f]|\b(chahiye|karna|karni|badalna|nahi|namaste)\b/i.test(text);
      const link = new URL('/patient',portalUrl).href;
      if (String(text).length > 2000) return 'Please send a shorter request without private details. '+link;
      // Credential-bearing turns are never submitted to the model, including mixed text.
      if (/\d|[\p{N}]|@|https?:|\b(pin|password|otp|patient.?id|my name|address)\b|पासवर्ड|ओटीपी|पिन/iu.test(text)) {
        return hi ? 'PIN, OTP या निजी जानकारी यहाँ न भेजें। सुरक्षित पोर्टल में साइन इन करें: '+link : 'Keep your PIN, password and private details out of WhatsApp. Please sign in securely: '+link;
      }
      if (/chest pain|heart pain|cannot breathe|emergency|सीने में दर्द|सांस नहीं/i.test(text)) return 'For urgent medical help, contact local emergency services or hospital staff now. This chat handles administration only.';
      if (/diagnos|medicine|dosage|treatment|symptom|दवा|इलाज/i.test(text)) return 'I cannot diagnose or recommend treatment. Please contact a clinician or hospital staff.';
      const signals = publicSignals(text);
      const previous = await store.previous(from);
      let intent = localIntent(signals,previous);
      if (signals.length && env.OPENAI_API_KEY && model && dailyLimit > 0
        && await store.take('model:sender:'+from, 5, 3600)
        && await store.take('model:global-day', dailyLimit, 86400)) {
        try {
          const response = await fetcher(base.replace(/\/$/,'')+'/chat/completions', {
            method:'POST', redirect:'error', signal:AbortSignal.timeout(4000),
            headers:{authorization:'Bearer '+env.OPENAI_API_KEY,'content-type':'application/json'},
            body:JSON.stringify({model,store:false,max_completion_tokens:32,temperature:0,
              messages:[{role:'system',content:'Classify hospital reception intent. Return exactly one word: book, reschedule, cancel, report, staff, unknown. Changing an existing appointment means reschedule. Data contains public vocabulary only; previous is an intent, not verification.'},
                {role:'user',content:JSON.stringify({signals,previous:INTENTS.includes(previous)?previous:'unknown'})}]}),
          });
          if (response.ok) {
            const result = await response.json();
            const label = result.choices?.[0]?.message?.content?.trim();
            if (INTENTS.includes(label)) intent = label;
          }
        } catch { /* No retries: quota/timeout/provider errors use local routing. */ }
      }
      await store.remember(from,intent);
      const en = {
        book:'You want to book an appointment. Sign in, choose a department and doctor, select an available time, then confirm. Nothing has been booked in this chat.',
        reschedule:'You want to change an appointment. Sign in, open your current appointment, choose Reschedule, select another available time and confirm. Your appointment stays unchanged until confirmation.',
        cancel:'To cancel, sign in, open your appointment and confirm cancellation. Nothing has been cancelled in this chat.',
        report:'For your report status, sign in and open your diagnostic order. Private reports are not shared in this chat.',
        staff:'Please contact hospital reception for staff assistance. This message has not created a callback or transferred a call.',
        unknown:'Namaste! I can help you find booking, rescheduling, cancellation or report-status options. What would you like to do?',
      };
      const hindi = {book:'अपॉइंटमेंट बुक करने के लिए साइन इन करें, विभाग, डॉक्टर और उपलब्ध समय चुनें, फिर पुष्टि करें। इस चैट में बुकिंग नहीं हुई है।',reschedule:'समय बदलने के लिए साइन इन करें, मौजूदा अपॉइंटमेंट में Reschedule चुनें और नए समय की पुष्टि करें। पुष्टि तक पुराना समय बना रहेगा।',cancel:'रद्द करने के लिए पोर्टल में साइन इन करके अपॉइंटमेंट चुनें और पुष्टि करें।',report:'रिपोर्ट की स्थिति देखने के लिए सुरक्षित पोर्टल में साइन इन करें।',staff:'स्टाफ की सहायता के लिए अस्पताल रिसेप्शन से संपर्क करें।',unknown:'नमस्ते! बुकिंग, समय बदलने, रद्द करने या रिपोर्ट की स्थिति में क्या सहायता चाहिए?'};
      return (hi ? hindi[intent] : en[intent])+'\n'+link;
    },
  };
}
