const main=document.querySelector('main');
const landing=document.body.classList.contains('welcome');
if(landing){
 const hero=document.querySelector('.welcome-hero');
 const current=hero.querySelector('a.ds-button');
 const actions=document.createElement('div');actions.className='calling-hero-actions';
 actions.innerHTML='<a class="ds-button ds-accent" data-phone-call aria-disabled="true">Phone calling</a><a class="ds-button secondary" href="/patient#browser-calling">Browser calling · Preview ↗</a>';
 current.replaceWith(actions);
 const caption=document.createElement('span');caption.className='calling-hero-number';caption.dataset.phoneCaption='';caption.textContent='Reception · 080 4027 0332';actions.after(caption);
 const section=document.createElement('section');section.id='call-reception';section.className='welcome-section';
 section.innerHTML='<small>A CONVERSATION IS ALL IT TAKES</small><div class="calling-intro"><div><span class="badge">VOICE AI RECEPTIONIST</span><h2>Your hospital reception.<br>Just a call away.</h2><p>Ask about departments, doctor availability, appointments, and your next step. Use the reception number to call from your phone, or sign in to the patient portal for browser calling.</p><a class="calling-number" data-phone-call data-phone-number>Reception phone</a><div class="calling-links"><a class="ds-button" data-phone-call aria-disabled="true">Phone calling</a><a class="ds-button secondary" href="/patient#browser-calling">Use browser calling ↗</a></div><p class="calling-status-inline" data-browser-status role="status">Checking browser calling…</p></div><div><h3>A familiar conversation.<br>A clear next step.</h3><div class="calling-how"><div><small>001 / CONNECT</small><p>Call the reception line or start a browser call.</p></div><div><small>002 / ASK</small><p>Explain what you need, in your own words.</p></div><div><small>003 / CONFIRM</small><p>Verify private requests and confirm appointment details.</p></div></div><p class="calling-guidance">Browser calling needs a microphone and an available voice service. Staff handoffs are recorded requests; they do not confirm a nurse is on the telephone.</p></div></div>';
 document.querySelector('#workspaces').before(section);
 const nav=document.querySelector('.welcome-nav nav');const callLink=document.createElement('a');callLink.href='/phone-call';callLink.textContent='Call reception';nav.prepend(callLink);
}else if(main && !document.querySelector('[data-phone-dial]')){
 const section=document.createElement('section');section.id='browser-calling';section.className='portal-calling';section.setAttribute('aria-label','Browser calling');
 section.innerHTML='<div class="portal-calling-heading"><div><small>YOUR VOICE RECEPTIONIST</small><h2>Talk to Swagat.</h2><p>Browser calling is coming soon. Use the booking form above to choose a department, doctor and appointment time.</p></div><a class="call-direct" data-phone-call><span>Reception phone</span><b data-phone-number>Checking number…</b> ↗</a></div><details><summary>Open browser calling · Not connected yet</summary><iframe title="Swagat browser voice receptionist" src="/browser-call.html?embedded=1" loading="lazy"></iframe></details>';
 const before=main.querySelector('#appointments')||main.querySelector('.grid')||main.querySelector('footer');
 if(location.hash==='#browser-calling'){before?.after(section);section.querySelector('details').open=true;requestAnimationFrame(()=>section.scrollIntoView({block:'start'}));}else before?.after(section);
 const navigation=document.querySelector('.ds-sidebar>nav');if(navigation){const link=document.createElement('a');link.href='#browser-calling';link.innerHTML='<span class="ds-nav-icon" aria-hidden="true">◉</span>Browser call';link.onclick=()=>{section.querySelector('details').open=true;document.querySelector('.ds-shell')?.classList.remove('nav-open');document.querySelector('.ds-menu')?.setAttribute('aria-expanded','false');};navigation.append(link);}
}
function updatePhoneLinks(phone) {
 for (const link of document.querySelectorAll('[data-phone-call], [data-phone-dial]')) {
  const dialLink = link.hasAttribute('data-phone-dial');
  if (phone.available && /^tel:\+?\d{7,15}$/.test(phone.dial)) {
   link.href = dialLink ? phone.dial : '/phone-call';
   link.removeAttribute('aria-disabled');
  } else {
   link.removeAttribute('href');
   link.setAttribute('aria-disabled','true');
  }
 }
 document.querySelectorAll('[data-phone-number]').forEach(element => {
  element.textContent = phone.number || 'Reception number unavailable';
 });
 document.querySelectorAll('[data-phone-caption]').forEach(element => {
  element.textContent = phone.number
   ? 'Reception · ' + phone.number + (phone.available ? '' : ' · Calling not connected yet')
   : 'Contact reception for the hospital phone number.';
 });
}
async function refreshCalling() {
 try {
  const response = await fetch('/calling-config',{cache:'no-store'});
  if (!response.ok) throw Error();
  const config = await response.json();
  updatePhoneLinks(config.phone);
  if (config.browser.available && ['local-voice','deployed-voice'].includes(config.browser.mode)) {
   const heading=document.querySelector('.portal-calling-heading p');
   if (heading) heading.textContent='Talk to the Swagat voice receptionist using your microphone.';
   const summary=document.querySelector('#browser-calling summary');
   if (summary) summary.textContent='Open browser calling';
   if (config.browser.mode==='deployed-voice') {
    document.querySelectorAll('a[href="/patient#browser-calling"]').forEach(link => {link.textContent='Browser calling';});
   }
  }
  document.querySelectorAll('[data-browser-status]').forEach(element => {element.textContent=config.browser.message;});
 } catch {
  updatePhoneLinks({});
  document.querySelectorAll('[data-browser-status],[data-phone-caption]').forEach(element => {
   element.textContent='Calling details are temporarily unavailable. Please try again.';
  });
 }
}

window.addEventListener('swagat-account-ready',()=>{const frame=document.querySelector('#browser-calling iframe');if(frame)frame.src=frame.getAttribute('src');void refreshCalling();});
await refreshCalling();
