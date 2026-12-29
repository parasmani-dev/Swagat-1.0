export async function mountPatientNotifications(api) {
  const dashboard=document.querySelector('#appointments');
  if(!dashboard)return;
  document.querySelector('#patient-notifications')?.remove();
  const panel=document.createElement('section');
  panel.id='patient-notifications';panel.className='panel';
  panel.setAttribute('aria-label','WhatsApp notifications');
  panel.innerHTML='<h2>WhatsApp notifications</h2><p>Receive appointment confirmations, rescheduling, cancellations and report-delay updates at your registered mobile number. You can turn this off at any time.</p><form><label><input type="checkbox" name="whatsapp"> Send me WhatsApp updates</label><p role="status" aria-live="polite"></p><button type="submit" disabled>Save notification preference</button><button type="button" class="secondary" data-reload>Reload preference</button></form>';
  dashboard.prepend(panel);
  const form=panel.querySelector('form'),checkbox=form.elements.whatsapp,save=form.querySelector('[type=submit]'),message=form.querySelector('[role=status]');
  let preferences;
  async function load(){
    save.disabled=true;checkbox.disabled=true;message.textContent='Loading your preference…';
    try{preferences=await api('/notifications/preferences');checkbox.checked=preferences.whatsappOptIn;checkbox.disabled=false;save.disabled=false;message.textContent=checkbox.checked?'WhatsApp updates are enabled.':'WhatsApp updates are off.';}
    catch{message.textContent='Could not load your preference. Choose Reload preference to retry.';}
  }
  form.querySelector('[data-reload]').onclick=load;
  form.onsubmit=async event=>{
    event.preventDefault();if(!preferences)return;
    save.disabled=true;checkbox.disabled=true;
    try{preferences=await api('/notifications/preferences',{method:'PATCH',body:{whatsappOptIn:checkbox.checked,smsOptIn:preferences.smsOptIn}});checkbox.checked=preferences.whatsappOptIn;message.textContent=checkbox.checked?'Saved. WhatsApp updates are enabled.':'Saved. WhatsApp updates are off.';}
    catch{checkbox.checked=preferences.whatsappOptIn;message.textContent='Your change could not be confirmed. Reload your preference before retrying.';}
    finally{save.disabled=false;checkbox.disabled=false;}
  };
  await load();
}
