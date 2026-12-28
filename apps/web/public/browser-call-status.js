const button = document.querySelector('#start');
const serviceStatus = document.querySelector('#service-status');
try {
  const response = await fetch('/calling-config', { cache: 'no-store' });
  if (!response.ok) throw new Error('Calling configuration is unavailable');
  const { browser } = await response.json();
  serviceStatus.textContent = browser.message;
  const caller = new URL(browser.callerUrl, location.origin);
  const loopback = ['127.0.0.1', 'localhost', '[::1]'];
  const localVoice = browser.available && browser.mode === 'local-voice'
    && caller.protocol === 'http:' && loopback.includes(caller.hostname)
    && loopback.includes(location.hostname) && !caller.username && !caller.password;
  const deployedVoice = browser.available && browser.mode === 'deployed-voice';
  serviceStatus.dataset.available = String(localVoice || deployedVoice);
  if (localVoice || deployedVoice) {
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
      document.querySelector('#status').textContent = 'Ready to start';
      document.querySelector('#reply').textContent = 'Start a call and allow microphone access to talk to Swagat.';
      document.querySelector('.caller-note').textContent = deployedVoice
        ? 'You can mute your microphone or end the call at any time.'
        : 'Use synthetic patient information for local testing.';
      button.disabled = false;
    };
    document.head.append(client);
  }
} catch {
  serviceStatus.textContent = 'Browser calling is temporarily unavailable.';
}
window.addEventListener('storage', event => {
  if (event.key === 'swagat.theme') document.documentElement.classList.toggle('dark', event.newValue === 'dark');
});
if (new URLSearchParams(location.search).has('embedded')) document.body.classList.add('is-embedded');
