const previews={
 reception:{role:'Reception',title:'A good day starts here.',description:'Your appointments, care teams, and next steps. All together.',nav:'▦   Overview',panel:'Today’s appointments',labels:['Appointments today','Doctors available','Care handoffs'],values:['24','08','03'],notes:['↗ Scheduled','Across departments','For team review']},
 patient:{role:'Patient portal',title:'Your next visit, made simpler.',description:'Find your doctor, plan your visit, and see what comes next.',nav:'♡   My overview',panel:'Your appointments',labels:['Upcoming visits','Departments','Care requests'],values:['02','08','01'],notes:['Planned visits','Explore your options','For team review']},
 nurse:{role:'Care team',title:'A little clarity. More time for care.',description:'Your assigned requests and the people counting on your next step.',nav:'✳   Care team inbox',panel:'Appointments for follow-up',labels:['Assigned requests','Departments','Pending handoffs'],values:['06','08','03'],notes:['For your team','Connected care','For team review']}
};
document.querySelectorAll('[data-preview]').forEach(button=>button.addEventListener('click',()=>{
 const preview=previews[button.dataset.preview];
 document.querySelectorAll('[data-preview]').forEach(item=>item.setAttribute('aria-pressed',String(item===button)));
 for(const [selector,text] of Object.entries({'[data-preview-role]':preview.role,'[data-preview-title]':preview.title,'[data-preview-description]':preview.description,'[data-preview-nav]':preview.nav,'[data-panel-title]':preview.panel}))document.querySelector(selector).textContent=text;
 preview.labels.forEach((label,index)=>{
  document.querySelector(`[data-stat-label="${index}"]`).textContent=label;
  const stat=document.querySelector(`[data-stat="${index}"]`);
  const note=document.createElement('small');note.textContent=preview.notes[index];
  stat.replaceChildren(document.createTextNode(preview.values[index]+' '),note);
 });
}));

// The landing page follows the same configured calling state as the portals.
try {
 const response=await fetch('/calling-config',{cache:'no-store'});
 if(response.ok){
  const config=await response.json(),note=document.querySelector('.voice-note');
  if(note)note.textContent=config.browser?.message||'Sign in to the patient portal to check browser calling availability.';
  if(config.phone?.available){
   const phone=document.createElement('a');phone.className='button button-light';phone.href='/phone-call';phone.textContent='Call reception ↗';
   document.querySelector('.voice-section .section-intro>a').after(phone);
  }
  if(config.browser?.available){const label=document.querySelector('.voice-card>.tag');if(label)label.textContent='Available';}
 }
}catch{}
