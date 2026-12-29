const button = document.querySelector('#start');
const serviceStatus = document.querySelector('#service-status');
const authCta = document.querySelector('#auth-cta');
const authCtaLink = document.querySelector('#auth-cta-link');
const statusEl = document.querySelector('#status');
const replyEl = document.querySelector('#reply');
const noteEl = document.querySelector('.caller-note');
try {
  const response = await fetch('/calling-config', { cache: 'no-store' });
  if (!response.ok) throw new Error('Calling configuration is unavailable');
  const { browser } = await response.json();
  let parentSignedIn = false;
  try { parentSignedIn = window.parent !== window && !!window.parent.swagatAccountUser; } catch {}
  let needsLogin = !browser.available && !parentSignedIn && /sign in/i.test(browser.message || '');
  let signedInAccount = parentSignedIn;
  if (!browser.available && !signedInAccount && !needsLogin) {
    try {
      const authRes = await fetch('/auth/config', { cache: 'no-store', credentials: 'same-origin' });
      if (authRes.ok) {
        const authCfg = await authRes.json();
        if (authCfg.mode === 'accounts') {
          const meRes = await fetch('/auth/me', { cache: 'no-store', credentials: 'same-origin' });
          if (meRes.status === 401) needsLogin = true;
          else if (meRes.ok) signedInAccount = true;
        }
      }
    } catch {}
  }
  serviceStatus.textContent = needsLogin
    ? 'Sign in to your patient account to talk to Swagat.'
    : signedInAccount && !browser.available
      ? 'You are signed in. Browser voice is not connected on this server yet.'
      : browser.message;
  const caller = new URL(browser.callerUrl, location.origin);
  const loopback = ['127.0.0.1', 'localhost', '[::1]'];
  const localVoice = browser.available && browser.mode === 'local-voice'
    && caller.protocol === 'http:' && loopback.includes(caller.hostname)
    && loopback.includes(location.hostname) && !caller.username && !caller.password;
  const deployedVoice = browser.available && browser.mode === 'deployed-voice';
  serviceStatus.dataset.available = String(localVoice || deployedVoice);
  if (localVoice || deployedVoice) {
    delete serviceStatus.dataset.state;
    if (authCta) authCta.hidden = true;
    const client = document.createElement('script');
    if (deployedVoice) {
      client.src = '/browser-voice-client.js';
      client.dataset.deployedVoice = 'true';
      const mute = document.createElement('button');
      mute.id = 'mute';
      mute.className = 'secondary';
      mute.disabled = true;
      mute.textContent = 'Mute';
      mute.setAttribute('aria-pressed', 'false');
      button.after(mute);
    } else {
      client.src = new URL('/voice-client.js', caller).href;
      client.dataset.voiceSocket = new URL('/conversation?stream=1', caller).href.replace(/^http:/, 'ws:');
    }
    client.onerror = () => {
      serviceStatus.textContent = 'The voice service is unavailable. Refresh to try again.';
    };
    client.onload = () => {
      statusEl.textContent = 'Ready to start';
      replyEl.textContent = 'Start a call and allow microphone access to talk to Swagat.';
      noteEl.textContent = deployedVoice
        ? 'You can mute your microphone or end the call at any time.'
        : 'Use synthetic patient information for local testing.';
      button.disabled = false;
    };
    document.head.append(client);
  } else if (needsLogin) {
    serviceStatus.dataset.state = 'auth';
    if (statusEl) statusEl.textContent = 'Sign in required to talk';
    if (replyEl) replyEl.textContent = 'You must log in to your patient account first before starting a voice call.';
    if (noteEl) noteEl.textContent = 'Once you sign in above, microphone controls will unlock here so you can talk to Swagat.';
    if (authCta) authCta.hidden = false;
    if (authCtaLink) {
      authCtaLink.onclick = event => {
        try {
          const authCard = window.parent !== window && window.parent.document.querySelector('#auth-card');
          if (authCard) {
            event.preventDefault();
            authCard.scrollIntoView({ behavior: 'smooth', block: 'center' });
            authCard.querySelector('input')?.focus({ preventScroll: true });
          }
        } catch {}
      };
    }
  } else if (signedInAccount) {
    delete serviceStatus.dataset.state;
    if (authCta) authCta.hidden = true;
    if (statusEl) statusEl.textContent = 'Voice service not connected';
    if (replyEl) replyEl.textContent = 'You are signed in as a patient, but browser voice is not connected on this local server yet.';
    if (noteEl) noteEl.textContent = 'You can still manage your appointments or call the reception phone number above.';
  }
} catch {
  serviceStatus.textContent = 'Browser calling is temporarily unavailable.';
}
window.addEventListener('storage', event => {
  if (event.key === 'swagat.theme') document.documentElement.classList.toggle('dark', event.newValue === 'dark');
});
if (new URLSearchParams(location.search).has('embedded')) document.body.classList.add('is-embedded');
