import {mountAccountAuth} from './account-auth.js?v=auto-logout';
import {createHandoffAlert} from './handoff-alert.js';
const notifyAssigned=createHandoffAlert('ASSIGNED','New nurse assignment');
const queue=document.getElementById('cases'),status=document.getElementById('queue-status'),refresh=document.getElementById('refresh');
const key='swagat1.nurse.accessToken';
let busy=false, saving=false, revision=0;
const cards=new Map();

async function request(path,body){
 const response=await fetch('/v1'+path,{
  method:body?'PATCH':'GET', cache:'no-store',
  headers:{
   ...(window.swagatAccountMode?{}:{Authorization:'Bearer '+sessionStorage.getItem(key)}),
   ...(window.swagatCsrf?{'x-csrf-token':window.swagatCsrf}:{}),
   ...(body?{'content-type':'application/json'}:{})
  },
  ...(body?{body:JSON.stringify(body)}:{})
 });
 const result=await response.json();
 if(!response.ok)throw new Error(result.message??'Queue unavailable.');
 return result;
}

function disclosure(title,note){
 const details=document.createElement('details');details.className='care-disclosure';
 const summary=document.createElement('summary'),copy=document.createElement('span');copy.className='disclosure-copy';
 const strong=document.createElement('strong');strong.textContent=title;
 const small=document.createElement('small');small.textContent=note;
 const chevron=document.createElement('span');chevron.className='disclosure-chevron';chevron.textContent='+';
 copy.append(strong,small);summary.append(copy,chevron);
 const body=document.createElement('div');body.className='disclosure-body';details.append(summary,body);return details;
}

function renderMetrics(rows){
 let metrics=document.getElementById('nurse-metrics');
 if(!metrics){metrics=document.createElement('div');metrics.id='nurse-metrics';metrics.className='metrics care-nurse-metrics';queue.before(metrics);}
 metrics.replaceChildren();
 for(const [state,label] of [['ASSIGNED','Waiting for you'],['ACCEPTED','In your care'],['RESOLVED','Followed through']]){
  const metric=document.createElement('div');metric.className='metric';
  const title=document.createElement('span');title.textContent=label;
  const count=document.createElement('strong');count.textContent=rows.filter(item=>item.status===state).length;
  metric.append(title,count);metrics.append(metric);
 }
}

function ensureArchive(resolvedCount){
 let archive=document.getElementById('resolved-requests');
 if(!archive){
  archive=disclosure('Completed requests',resolvedCount+' resolved requests · Open the archive');
  archive.id='resolved-requests';
  queue.append(archive);
 }else{
  const small=archive.querySelector('summary .disclosure-copy small');
  if(small)small.textContent=resolvedCount+' resolved requests · Open the archive';
 }
 archive.hidden=!resolvedCount;
 return archive;
}

function ensureEmpty(hasActive){
 let empty=queue.querySelector(':scope > .empty-state');
 if(hasActive){empty?.remove();return;}
 if(!empty){
  empty=document.createElement('div');
  empty.className='empty-state';
  empty.textContent='A little breathing room. New requests assigned to you will appear here.';
  const archive=document.getElementById('resolved-requests');
  if(archive)queue.insertBefore(empty,archive);
  else queue.append(empty);
 }
}

async function changeStatus(item,button,feedback){
 if(saving)return;
 saving=true;
 revision++;
 button.disabled=true;
 const accepting=item.status==='ASSIGNED';
 const next=accepting?'ACCEPTED':'RESOLVED';
 feedback.textContent=accepting?'Accepting request…':'Resolving request…';
 try{
  const updated=await request('/escalations/'+encodeURIComponent(item.caseId),{status:next});
  if(updated.status!==next)throw new Error('The portal did not confirm the change. Refresh the queue.');
  const merged={...item,...updated};
  const allRows=[...cards.values()].map(c=>c.item.caseId===merged.caseId?merged:c.item);
  renderMetrics(allRows);
  const resolvedCount=allRows.filter(r=>r.status==='RESOLVED').length;
  const archive=ensureArchive(resolvedCount);
  renderCard(merged,archive);
  ensureEmpty(allRows.some(r=>r.status!=='RESOLVED'));
  feedback.textContent=accepting&&item.callId?.startsWith('exotel:')
   ?'Accepted. Keep this desk available and answer the incoming call.'
   :accepting?'Request accepted.':'Request resolved.';
  notifyAssigned(allRows);
 }catch(error){
  feedback.textContent=error.message;
  button.disabled=false;
 }finally{
  saving=false;
 }
}

function renderCard(item,archive){
 let card=cards.get(item.caseId);
 if(!card){
  const element=document.createElement('article');element.className='card request-card';
  const top=document.createElement('div');top.className='request-topline';
  const eyebrow=document.createElement('small');
  const badge=document.createElement('span');
  top.append(eyebrow,badge);
  const title=document.createElement('h2');
  const details=disclosure('Request details','Status, call reference and assigned nurse');
  details.dataset.caseId=item.caseId;
  const facts=document.createElement('dl');facts.className='request-facts';
  details.querySelector('.disclosure-body').append(facts);
  const button=document.createElement('button');button.type='button';
  const feedback=document.createElement('p');feedback.setAttribute('role','status');
  element.append(top,title,details,button,feedback);
  card={element,eyebrow,badge,title,facts,button,feedback};
  cards.set(item.caseId,card);
 }
 const {element,eyebrow,badge,title,facts,button,feedback}=card;
 eyebrow.textContent=item.priority+' REQUEST';
 badge.className='badge'+(item.priority==='EMERGENCY'?' urgent':'');
 badge.textContent={ASSIGNED:'Waiting for you',ACCEPTED:'In your care',RESOLVED:'Resolved'}[item.status]??item.status;
 if(title.textContent!==item.summary)title.textContent=item.summary;
 facts.replaceChildren();
 for(const [label,value] of [['Status',item.status],['Priority',item.priority],['Call reference',item.callId],['Assigned nurse',item.assigneeId]]){
  const pair=document.createElement('div'),term=document.createElement('dt'),description=document.createElement('dd');
  term.textContent=label;description.textContent=value??'Not recorded';pair.append(term,description);facts.append(pair);
 }
 // Preserve button and focus across routine polling.
 if(card.item?.status!==item.status){
  button.hidden=!['ASSIGNED','ACCEPTED'].includes(item.status);
  button.disabled=false;
  button.textContent=item.status==='ASSIGNED'?'Accept request':'Mark resolved';
  feedback.textContent='';
 }
 const target=item.status==='RESOLVED'?archive.querySelector('.disclosure-body'):queue;
 if(element.parentElement!==target){
  if(target===queue&&archive.parentElement===queue)queue.insertBefore(element,archive);
  else target.append(element);
 }
 card.item=item;
 button.onclick=()=>changeStatus(card.item,button,feedback);
}

async function load(){
 if(!window.swagatAccountUser&&!sessionStorage.getItem(key)){
  status.textContent='Sign in with your nurse access token.';
  return;
 }
 if(busy||saving)return;
 busy=true;
 refresh.disabled=true;
 const requestedRevision=revision;
 try{
  const rows=await request('/escalations');
  if(requestedRevision!==revision)return;
  notifyAssigned(rows);
  renderMetrics(rows);
  const resolved=rows.filter(item=>item.status==='RESOLVED');
  const archive=ensureArchive(resolved.length);
  const ids=new Set(rows.map(item=>item.caseId));
  for(const [id,card] of cards){
   if(!ids.has(id)){card.element.remove();cards.delete(id);}
  }
  const ordered=rows.toSorted((a,b)=>({ASSIGNED:0,ACCEPTED:1,RESOLVED:2}[a.status]??1)-({ASSIGNED:0,ACCEPTED:1,RESOLVED:2}[b.status]??1));
  for(const item of ordered)renderCard(item,archive);
  ensureEmpty(rows.some(item=>item.status!=='RESOLVED'));
  status.textContent=rows.length?`${rows.filter(item=>item.status!=='RESOLVED').length} active · ${resolved.length} completed · Updated ${new Date().toLocaleTimeString('en-IN',{timeZone:'Asia/Kolkata'})} IST`:'No requests assigned to your account.';
 }catch(error){
  if(requestedRevision===revision)status.textContent=error.message;
 }finally{
  busy=false;
  refresh.disabled=false;
 }
}

document.getElementById('nurse-connect').onclick=async()=>{queue.replaceChildren();cards.clear();revision++;sessionStorage.setItem(key,document.getElementById('nurse-token').value.trim());document.getElementById('nurse-token').value='';await load();};
document.getElementById('nurse-clear').onclick=()=>{sessionStorage.removeItem(key);notifyAssigned([]);queue.replaceChildren();cards.clear();revision++;location.replace('/workspaces.html#workspaces');};
refresh.onclick=()=>void load();setInterval(()=>{if(window.swagatAccountUser||sessionStorage.getItem(key))void load();},5000);void load();
const phoneAvailable=document.getElementById('phone-available');
const phoneDuty=document.getElementById('phone-duty');
const phoneStatus=document.getElementById('phone-duty-status');
let dutyPending=false;
async function updateDuty(){
 if(dutyPending)return;
 dutyPending=true;
 phoneAvailable.disabled=true;
 try {
  const response=await fetch('/exotel-handoff/availability',{method:'POST',headers:{'content-type':'application/json','x-csrf-token':window.swagatCsrf},body:JSON.stringify({available:phoneAvailable.checked})});
  if(!response.ok)throw new Error('This nurse is not configured for Exotel calls.');
  phoneStatus.textContent=phoneAvailable.checked?'Available. Keep this desk open.':'Unavailable for Exotel calls.';
 } catch(error){phoneAvailable.checked=false;phoneStatus.textContent=error.message;}
 finally{dutyPending=false;phoneAvailable.disabled=false;}
}
phoneAvailable.onchange=updateDuty;
setInterval(()=>{if(phoneAvailable.checked&&window.swagatAccountUser)void updateDuty();},8000);
void mountAccountAuth({role:'triage',container:document.getElementById('nurse-token').closest('section'),onSession:async()=>{
 document.getElementById('nurse-auth').hidden=true;
 try {
  const response=await fetch('/exotel-handoff/availability',{cache:'no-store'});
  if(response.ok)phoneDuty.hidden=!(await response.json()).enabled;
 } catch {}
 await load();
}});
