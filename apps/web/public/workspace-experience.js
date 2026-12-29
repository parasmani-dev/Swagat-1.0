// Compose the dashboard around existing controls. Moving nodes keeps their
// listeners, IDs, form validation and authorization behavior intact.
const role=document.body.dataset.workspace;
const el=(tag,className,text)=>{const node=document.createElement(tag);node.className=className;if(text)node.textContent=text;return node;};
function fold(title,note,nodes,id){
 const details=el('details','care-disclosure');if(id)details.id=id;
 const summary=el('summary','');const copy=el('span','disclosure-copy');
 copy.append(el('strong','',title),el('small','',note));
 summary.append(el('span','disclosure-symbol','↳'),copy,el('span','disclosure-chevron','+'));
 const body=el('div','disclosure-body');body.append(...nodes);details.append(summary,body);return details;
}
const stories={
 patient:{label:'YOUR CARE, AT YOUR PACE',title:'A little clarity.\nA lot more care.',description:'The right doctor. A time that works. One less thing to worry about. Let’s take your next step together.',word:'Feel a little\nmore at ease.',icon:'♡'},
 reception:{label:'A THOUGHTFUL START TO EVERY VISIT',title:'Less back and forth.\nMore moving forward.',description:'Bring the day into focus. Find a doctor, coordinate a visit, and connect each request with the right people.',word:'A good day\nstarts here.',icon:'✳'},
 nurse:{label:'SMALL DETAILS. MEANINGFUL CARE.',title:'Every handoff.\nA human connection.',description:'A clearer space for the requests that need you. See what’s waiting, pick up the next step, and keep care moving.',word:'Here for the\nhuman side.',icon:'✚'}
};
function story(copy=stories[role],variant=role){
 const titles={patient:'Your patient overview',reception:'Hospital overview',nurse:'Your assigned requests',booking:'Your consultation',directory:'Directory overview',schedule:'Schedule overview'};
 const section=el('section','care-info care-info-'+variant);section.dataset.summary=variant;
 section.setAttribute('aria-label',titles[variant]);section.append(el('h2','',titles[variant]));
 const facts=el('dl','care-info-facts');
 for(let i=0;i<3;i++){const pair=el('div','');pair.append(el('dt','','Loading'),el('dd','','—'));facts.append(pair);}section.append(facts);return section;
}
function quickActions(items){
 const section=el('section','care-actions');section.setAttribute('aria-label','Quick actions');
 for(const [icon,kicker,title,note,target] of items){
  const card=el('button','care-action');card.type='button';
  card.append(el('span','care-action-icon',icon),el('small','care-overline',kicker),el('strong','',title),el('span','care-action-note',note),el('span','care-action-arrow','↗'));
  card.onclick=()=>document.querySelector(target)?.click();section.append(card);
 }
 return section;
}
function sectionLabel(title,note){const row=el('div','care-section-label');row.append(el('h2','',title),el('span','',note));return row;}
function wrapNode(node,title,note,id){const wrapper=fold(title,note,[],id);node.before(wrapper);wrapper.querySelector('.disclosure-body').append(node);return wrapper;}
function patient(){
 const view=document.querySelector('[data-patient-page="details"]');if(!view)return false;
 view.prepend(story(),sectionLabel('What would you like to do?','A good place to begin.'),quickActions([
  ['↗','PLAN AHEAD','Find your next visit','Choose a doctor and an available time.','.ds-sidebar a[href="#book-consultation"]'],
  ['▦','YOUR APPOINTMENTS','Keep the details close','Review a visit or make a change.','.ds-sidebar a[href="#appointment-list"]'],
  ['⌖','FIND YOUR WAY','A familiar place to start','Explore departments and hospital locations.','.ds-sidebar a[href="#patient-directory"]']
 ]));
 const panel=document.querySelector('#patient-details');
 const dl=panel.querySelector('dl');
 const heading=panel.querySelector('h2');heading.textContent='Your details, when you need them.';
 const caption=el('p','care-record-description','Your personal information stays tucked away until you open it.');heading.after(caption);
 const error=dl.nextElementSibling;
 panel.append(fold('Personal & contact information','Patient ID, age, contact details and more',[dl,...(error?[error]:[])],'patient-record-disclosure'));
 const note=document.querySelector('#status');if(note)note.classList.add('care-quiet-status');
 const booking=document.querySelector('[data-patient-page="booking"]');
 booking.prepend(story({label:'MAKE ROOM FOR YOUR NEXT STEP',title:'The right doctor.\nA time that feels right.',description:'Choose your care team, explore available times, and review the details before confirming. One thoughtful step at a time.',word:'Your next visit,\nmade simpler.',icon:'◷'},'booking'));
 const form=document.querySelector('#book-consultation');
 const progress=el('ol','booking-progress');progress.setAttribute('aria-label','Booking progress');
 for(const [number,title] of [['01','Your doctor'],['02','Your time'],['03','Your confirmation']]){const step=el('li','');step.append(el('span','',number),el('strong','',title));progress.append(step);}progress.firstElementChild.setAttribute('aria-current','step');
 form.before(progress);
 const fields=form.querySelector('.booking-fields'),find=form.querySelector('#find-slots');
 const doctorStep=fold('01 / Find your doctor','Choose a department and the person you’d like to see',[fields,find],'booking-doctor-step');doctorStep.open=true;form.querySelector('.booking-intro').after(doctorStep);
 form.querySelector('.booking-intro').textContent='A few simple choices. We’ll keep the details together.';
 const directory=document.querySelector('[data-patient-page="directory"]');directory.prepend(directoryStory());
 return true;
}
function directoryStory(){return story({label:'A LITTLE GUIDANCE GOES A LONG WAY',title:'Find your way.\nFeel more at home.',description:'From your doctor’s department to the right floor and wing. Explore the hospital, with the details tucked neatly in place.',word:'The right place.\nA clearer path.',icon:'⌖'},'directory');}
function reception(){
 const overview=document.querySelector('#overview');if(!overview)return;
 const metrics=document.querySelector('#metrics');
 const guide=[...overview.children].filter(node=>node!==metrics);
 overview.classList.add('care-overview');
 overview.prepend(story(),sectionLabel('A clear path through your day.','Your front desk, thoughtfully connected.'),quickActions([
  ['◷','DOCTOR AVAILABILITY','Find the right time','Browse doctors and their available slots.','[data-view="schedule"]'],
  ['⇄','RECEPTION INBOX','Keep care moving','Review calls and coordinate handoffs.','[data-view="calls"]'],
  ['▦','RESERVATIONS','Every visit in view','Find bookings, grouped by doctor.','[data-view="reservations"]']
 ]),sectionLabel('The hospital at a glance.','From your shared hospital records.'));
 overview.append(fold('How your connected hospital works','Scheduling, scans, sheet allocations and confirmation guidance',guide,'hospital-operations-guide'));
 const patients=document.querySelector('#patient-list');wrapNode(patients,'Browse patient IDs','Open the directory to find a patient for allocation','patient-directory-disclosure');
 const team=document.querySelector('#nurse-list');wrapNode(team,'Nursing team & department coverage','Open to see names, coverage and recorded workload','nursing-team-disclosure');
 const schedule=document.querySelector('#schedule');const divider=schedule.querySelector('hr');
 if(divider){const nodes=[];let node=divider.nextSibling;while(node){nodes.push(node);node=node.nextSibling;}divider.remove();schedule.append(fold('Import & update allocations','Download a CSV, validate your edits, then sync approved changes',nodes,'allocation-tools-disclosure'));}
 schedule.prepend(story({label:'THE RIGHT CARE STARTS WITH THE RIGHT TIME',title:'A clearer view\nof who’s available.',description:'Choose a date or narrow the view by department and doctor. Open a doctor’s card to see the full schedule, in India time.',word:'Every slot.\nOne shared view.',icon:'▦'},'schedule'));
 document.querySelector('#directory').prepend(directoryStory());
 const status=document.querySelector('#status');if(status)status.classList.add('care-quiet-status');
}
function nurse(){
 const queue=document.querySelector('#cases');if(!queue)return;
 const section=el('section','care-nurse-intro');section.append(story());document.querySelector('.ds-content>.hero').after(section);
 const metrics=document.querySelector('#nurse-metrics')||el('div','metrics care-nurse-metrics');metrics.id='nurse-metrics';section.append(metrics);
 const toolbar=el('div','care-queue-toolbar');toolbar.append(sectionLabel('Your care queue.','Open a request for the details.'),document.querySelector('#refresh'));queue.before(toolbar);
 document.querySelector('#queue-status').classList.add('care-quiet-status');
 const notice=document.querySelector('.ds-content>.notice:not(#queue-status)');
 if(notice){const guide=wrapNode(notice,'About this workspace','Assigned requests, staff acceptance and telephone connections','nurse-workspace-guide');queue.after(guide);}
}
if(role==='patient'){
 if(!patient()){const observer=new MutationObserver(()=>{if(patient())observer.disconnect();});observer.observe(document.querySelector('.ds-content'),{childList:true,subtree:true});}
}else if(role==='reception')reception();else if(role==='nurse')nurse();

// Summaries mirror records already loaded by the existing page controllers.
// No extra requests, synthetic totals, or separate cache of patient data.
const text=node=>node?.textContent.trim()||'';
const selected=id=>text(document.querySelector(id)?.selectedOptions?.[0]);
function refreshSummaries(){
 for(const section of document.querySelectorAll('[data-summary]')){
  let rows;
  switch(section.dataset.summary){
   case 'patient':{
    const profile=new Map([...document.querySelectorAll('#patient-details dl>div')].map(field=>[text(field.querySelector('dt')),text(field.querySelector('dd'))]));
    const date=document.querySelector('#appointment-list time');
    rows=[['Patient',profile.get('Full name')||window.swagatAccountUser?.name||'Not available'],['Patient ID',profile.get('Patient ID')||window.swagatAccountUser?.patientId||'Not available'],['Next consultation',date?text(date):document.querySelector('#status')?.classList.contains('success')?'No upcoming consultation':'Not available']];break;
   }
   case 'reception':{
    const values=[...document.querySelectorAll('#metrics .metric strong')].map(text);
    const pending=document.querySelector('#call-metrics .metric strong');
    rows=[['Doctors',values[0]??'—'],['Appointment slots',values[1]??'—'],['Awaiting assignment',pending?text(pending):'—']];break;
   }
   case 'nurse':{
    const values=[...document.querySelectorAll('#nurse-metrics .metric strong')].map(text);
    rows=[['Waiting for you',values[0]??'—'],['In progress',values[1]??'—'],['Completed',values[2]??'—']];break;
   }
   case 'booking':{
    const date=document.querySelector('.booking-date[aria-pressed=true]')?.getAttribute('aria-label')?.split(' · ')[0];
    const time=text(document.querySelector('.booking-times .slot[aria-pressed=true]'));
    rows=[['Department',selected('#booking-department')||'Choose a department'],['Doctor',selected('#booking-doctor')||'Choose a doctor'],['Selected time',date&&time?date+' · '+time+' IST':'Choose a date and time']];break;
   }
   case 'directory':{
    const root=section.parentElement;
    const filters=root.querySelector('.directory-filters');
    const choices=filters?.querySelectorAll('select');
    const count=root.querySelectorAll('.directory-department:not([hidden])').length;
    rows=[['Departments & services',filters?String(count):'—'],['Floor',text(choices?.[0]?.selectedOptions?.[0])||'All floors'],['Wing',text(choices?.[1]?.selectedOptions?.[0])||'All wings']];break;
   }
   case 'schedule':{
    const date=document.querySelector('#date')?.value;
    const count=document.querySelectorAll('#roster .roster-card').length;
    const available=[...document.querySelectorAll('#roster .roster-counts span:first-child')].reduce((sum,node)=>sum+(parseInt(node.textContent,10)||0),0);
    rows=[['Selected date',date?new Intl.DateTimeFormat('en-IN',{dateStyle:'medium',timeZone:'Asia/Kolkata'}).format(new Date(date+'T12:00:00+05:30')):'Choose a date'],['Doctors shown',String(count)],['Available times',String(available)]];break;
   }
  }
  if(rows)rows.forEach(([label,value],index)=>{const pair=section.querySelectorAll('.care-info-facts>div')[index];const term=pair.querySelector('dt'),detail=pair.querySelector('dd');if(term.textContent!==label)term.textContent=label;if(detail.textContent!==value)detail.textContent=value;});
 }
}
let scheduled=false;
function scheduleSummaryRefresh(){if(scheduled)return;scheduled=true;requestAnimationFrame(()=>{scheduled=false;refreshSummaries();});}
const content=document.querySelector('.ds-content');
new MutationObserver(scheduleSummaryRefresh).observe(content,{childList:true,subtree:true,attributes:true,attributeFilter:['hidden','aria-pressed']});
content.addEventListener('change',scheduleSummaryRefresh);
refreshSummaries();
