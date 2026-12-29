import {mountAccountAuth} from './account-auth.js';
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
  renderCard({...item,...updated});
  feedback.textContent=accepting&&item.callId?.startsWith('exotel:')
   ?'Accepted. Keep this desk available and answer the incoming call.'
   :accepting?'Request accepted.':'Request resolved.';
  notifyAssigned([...cards.values()].map(card=>card.item));
 }catch(error){
  feedback.textContent=error.message;
  button.disabled=false;
 }finally{
  saving=false;
 }
}

function renderCard(item){
 let card=cards.get(item.caseId);
 if(!card){
  const element=document.createElement('article');
  element.className='card';
  const title=document.createElement('h2'),details=document.createElement('p');
  const button=document.createElement('button'),feedback=document.createElement('p');
  button.type='button';
  feedback.setAttribute('role','status');
  element.append(title,details,button,feedback);
  queue.append(element);
  card={element,title,details,button,feedback};
  cards.set(item.caseId,card);
 }
 const {title,details,button,feedback}=card;
 if(title.textContent!==item.summary)title.textContent=item.summary;
 const description=`${item.priority} / ${item.status} / Call ${item.callId} / Assigned nurse ${item.assigneeId}`;
 if(details.textContent!==description)details.textContent=description;
 // Preserve the button and its focus across routine polling.
 if(card.item?.status!==item.status){
  button.hidden=!['ASSIGNED','ACCEPTED'].includes(item.status);
  button.disabled=false;
  button.textContent=item.status==='ASSIGNED'?'Accept request':'Mark resolved';
  feedback.textContent='';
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
  const ids=new Set(rows.map(item=>item.caseId));
  for(const [id,card] of cards){
   if(!ids.has(id)){card.element.remove();cards.delete(id);}
  }
  for(const item of rows)renderCard(item);
  status.textContent=rows.length?`${rows.length} assigned requests. Last refreshed ${new Date().toLocaleTimeString('en-IN',{timeZone:'Asia/Kolkata'})} IST.`:'No requests assigned to your account.';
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
