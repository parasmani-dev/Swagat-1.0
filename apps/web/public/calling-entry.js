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
}else if(main && !document.querySelector('[data-phone-dial]') && !document.querySelector('#browser-calling')){
 const section=document.createElement('section');section.id='browser-calling';section.className='portal-calling';section.setAttribute('aria-label','Browser calling');
 section.innerHTML='<div class="portal-calling-heading"><div><span class="portal-calling-badge" data-calling-badge>Preview</span><h2>Talk to Swagat</h2><p data-calling-copy>Speak using your microphone once voice services are connected.</p></div><div class="call-direct"><span>Reception phone</span><b data-phone-number>Checking number…</b></div></div><div class="portal-calling-frame"><iframe title="Swagat browser voice receptionist" src="/browser-call.html?embedded=1&v=auth-sync" loading="lazy"></iframe></div>';
 const authAnchor=main.querySelector('#auth-card');
 const before=authAnchor||main.querySelector('#appointments')||main.querySelector('.grid')||main.querySelector('footer');
 before?.after(section);
 const authVisible=authAnchor&&!authAnchor.hidden&&document.documentElement.classList.contains('is-auth');
 if(location.hash==='#browser-calling'&&!authVisible)requestAnimationFrame(()=>section.scrollIntoView({block:'start'}));
 const navigation=document.querySelector('.ds-sidebar>nav');if(navigation&&!navigation.querySelector('a[href="#browser-calling"]')){const link=document.createElement('a');link.href='#browser-calling';link.innerHTML='<span class="ds-nav-icon" aria-hidden="true">◉</span>Browser call';link.onclick=()=>{document.querySelector('.ds-shell')?.classList.remove('nav-open');document.querySelector('.ds-menu')?.setAttribute('aria-expanded','false');};navigation.append(link);}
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
  const copy=document.querySelector('[data-calling-copy]');
  const badge=document.querySelector('[data-calling-badge]');
  const heading=document.querySelector('.portal-calling-heading');
  let signInCta=document.querySelector('[data-calling-signin]');
  let needsLogin=!config.browser.available && !window.swagatAccountUser && /sign in/i.test(config.browser.message||'');
  let signedInAccount=!!window.swagatAccountUser;
  if (!config.browser.available && !signedInAccount && !needsLogin) {
   try {
    const authRes=await fetch('/auth/config',{cache:'no-store',credentials:'same-origin'});
    if (authRes.ok) {
     const authCfg=await authRes.json();
     if (authCfg.mode==='accounts') {
      const meRes=await fetch('/auth/me',{cache:'no-store',credentials:'same-origin'});
      if (meRes.status===401) needsLogin=true;
      else if (meRes.ok) signedInAccount=true;
     }
    }
   } catch {}
  }
  if (config.browser.available && ['local-voice','deployed-voice'].includes(config.browser.mode)) {
   if (copy) copy.textContent='Ask about departments, doctors, or appointments using your microphone.';
   if (badge) {badge.textContent='Live';badge.dataset.live='true';delete badge.dataset.auth;}
   if (signInCta) signInCta.hidden=true;
   if (config.browser.mode==='deployed-voice') {
    document.querySelectorAll('a[href="/patient#browser-calling"]').forEach(link => {link.textContent='Browser calling';});
   }
  } else if (needsLogin) {
   if (copy) copy.textContent='Log in to your patient account first before talking to Swagat.';
   if (badge) {badge.textContent='Sign in required';delete badge.dataset.live;badge.dataset.auth='true';}
   if (heading && !signInCta) {
    signInCta=document.createElement('a');
    signInCta.className='ds-button portal-calling-cta';
    signInCta.dataset.callingSignin='';
    signInCta.href='#auth-card';
    signInCta.textContent='Sign in to continue';
    signInCta.onclick=event=>{
     const authCard=document.querySelector('#auth-card');
     if (authCard) {
      event.preventDefault();
      authCard.scrollIntoView({behavior:'smooth',block:'center'});
      authCard.querySelector('input')?.focus({preventScroll:true});
     } else {
      signInCta.href='/patient';
     }
    };
    const copyBox=heading.firstElementChild;
    if (copyBox) copyBox.append(signInCta);
   }
   if (signInCta) signInCta.hidden=false;
  } else {
   if (copy) copy.textContent=signedInAccount?'You are signed in. Browser voice is not connected on this server yet.':'Voice calling is not connected in this preview.';
   if (badge) {badge.textContent='Not connected';delete badge.dataset.live;delete badge.dataset.auth;}
   if (signInCta) signInCta.hidden=true;
  }
  document.querySelectorAll('[data-browser-status]').forEach(element => {element.textContent=config.browser.message;});
 } catch {
  updatePhoneLinks({});
  document.querySelectorAll('[data-browser-status],[data-phone-caption]').forEach(element => {
   element.textContent='Calling details are temporarily unavailable. Please try again.';
  });
 }
}

function reloadCallingFrame() {
 const frame=document.querySelector('#browser-calling iframe');
 if (!frame) return;
 try {
  const url=new URL(frame.getAttribute('src')||'/browser-call.html?embedded=1',location.origin);
  url.searchParams.set('r',String(Date.now()));
  frame.src=url.pathname+url.search;
 } catch {
  frame.contentWindow?.location.reload();
 }
}

window.addEventListener('swagat-account-ready',()=>{reloadCallingFrame();void refreshCalling();});
await refreshCalling();
