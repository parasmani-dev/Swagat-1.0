import {mountAccountAuth} from './account-auth.js';
import {createHandoffAlert} from './handoff-alert.js';
const notifyAssigned=createHandoffAlert('ASSIGNED','New nurse assignment');
const queue=document.getElementById('cases'),status=document.getElementById('queue-status'),refresh=document.getElementById('refresh');
const key='swagat1.nurse.accessToken';let busy=false;
async function request(path,body){const response=await fetch('/v1'+path,{method:body?'PATCH':'GET',headers:{...(window.swagatAccountMode?{}:{Authorization:'Bearer '+sessionStorage.getItem(key)}),...(window.swagatCsrf?{'x-csrf-token':window.swagatCsrf}:{}),...(body?{'content-type':'application/json'}:{})},...(body?{body:JSON.stringify(body)}:{})});const result=await response.json();if(!response.ok)throw new Error(result.message??'Queue unavailable.');return result;}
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
async function load(){
 if(!window.swagatAccountUser&&!sessionStorage.getItem(key)){status.textContent='Sign in with your nurse access token.';return;}
 if(busy)return;busy=true;refresh.disabled=true;
 try{
  const rows=await request('/escalations');notifyAssigned(rows);renderMetrics(rows);
  const expanded=new Set([...queue.querySelectorAll('[data-case-id][open]')].map(node=>node.dataset.caseId));
  const archiveOpen=queue.querySelector('#resolved-requests')?.open??false;
  const resolved=rows.filter(item=>item.status==='RESOLVED');
  const archive=disclosure('Completed requests',resolved.length+' resolved requests · Open the archive');archive.id='resolved-requests';archive.open=archiveOpen;
  queue.replaceChildren();
  for(const item of rows.toSorted((a,b)=>({ASSIGNED:0,ACCEPTED:1,RESOLVED:2}[a.status]??1)-({ASSIGNED:0,ACCEPTED:1,RESOLVED:2}[b.status]??1))){
   const card=document.createElement('article');card.className='card request-card';
   const top=document.createElement('div');top.className='request-topline';
   const eyebrow=document.createElement('small');eyebrow.textContent=item.priority+' REQUEST';
   const badge=document.createElement('span');badge.className='badge'+(item.priority==='EMERGENCY'?' urgent':'');badge.textContent={ASSIGNED:'Waiting for you',ACCEPTED:'In your care',RESOLVED:'Resolved'}[item.status]??item.status;
   top.append(eyebrow,badge);
   const title=document.createElement('h2');title.textContent=item.summary;
   const details=disclosure('Request details','Status, call reference and assigned nurse');details.dataset.caseId=item.caseId;details.open=expanded.has(item.caseId);
   const facts=document.createElement('dl');facts.className='request-facts';
   for(const [label,value] of [['Status',item.status],['Priority',item.priority],['Call reference',item.callId],['Assigned nurse',item.assigneeId]]){
    const pair=document.createElement('div'),term=document.createElement('dt'),description=document.createElement('dd');term.textContent=label;description.textContent=value??'Not recorded';pair.append(term,description);facts.append(pair);
   }
   details.querySelector('.disclosure-body').append(facts);card.append(top,title,details);
   if(['ASSIGNED','ACCEPTED'].includes(item.status)){
    const button=document.createElement('button');button.textContent=item.status==='ASSIGNED'?'Accept request':'Mark resolved';
    button.onclick=async()=>{button.disabled=true;try{await request('/escalations/'+encodeURIComponent(item.caseId),{status:item.status==='ASSIGNED'?'ACCEPTED':'RESOLVED'});busy=false;await load();}catch(error){status.textContent=error.message;}finally{button.disabled=false;}};
    card.append(button);
   }
   (item.status==='RESOLVED'?archive.querySelector('.disclosure-body'):queue).append(card);
  }
  if(!rows.some(item=>item.status!=='RESOLVED')){
   const empty=document.createElement('div');empty.className='empty-state';empty.textContent='A little breathing room. New requests assigned to you will appear here.';queue.append(empty);
  }
  if(resolved.length)queue.append(archive);
  status.textContent=rows.length?`${rows.filter(item=>item.status!=='RESOLVED').length} active · ${resolved.length} completed · Updated ${new Date().toLocaleTimeString('en-IN',{timeZone:'Asia/Kolkata'})} IST`:'No requests assigned to your account.';
 }catch(error){status.textContent=error.message;}finally{busy=false;refresh.disabled=false;}
}

document.getElementById('nurse-connect').onclick=async()=>{queue.replaceChildren();sessionStorage.setItem(key,document.getElementById('nurse-token').value.trim());document.getElementById('nurse-token').value='';await load();};
document.getElementById('nurse-clear').onclick=()=>{sessionStorage.removeItem(key);notifyAssigned([]);queue.replaceChildren();location.replace('/workspaces.html#workspaces');};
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
