import {mountAccountAuth} from './account-auth.js';
import {createHandoffAlert} from './handoff-alert.js';
const notifyAssigned=createHandoffAlert('ASSIGNED','New nurse assignment');
const queue=document.getElementById('cases'),status=document.getElementById('queue-status'),refresh=document.getElementById('refresh');
const key='swagat1.nurse.accessToken';let busy=false;
async function request(path,body){const response=await fetch('/v1'+path,{method:body?'PATCH':'GET',headers:{...(window.swagatAccountMode?{}:{Authorization:'Bearer '+sessionStorage.getItem(key)}),...(window.swagatCsrf?{'x-csrf-token':window.swagatCsrf}:{}),...(body?{'content-type':'application/json'}:{})},...(body?{body:JSON.stringify(body)}:{})});const result=await response.json();if(!response.ok)throw new Error(result.message??'Queue unavailable.');return result;}
async function load(){if(!window.swagatAccountUser&&!sessionStorage.getItem(key)){status.textContent='Sign in with your nurse access token.';return;}if(busy)return;busy=true;refresh.disabled=true;try{const rows=await request('/escalations');notifyAssigned(rows);queue.replaceChildren();for(const item of rows){const card=document.createElement('article');card.className='card';const title=document.createElement('h2');title.textContent=item.summary;const details=document.createElement('p');details.textContent=`${item.priority} / ${item.status} / Call ${item.callId} / Assigned nurse ${item.assigneeId}`;card.append(title,details);if(['ASSIGNED','ACCEPTED'].includes(item.status)){const button=document.createElement('button');button.textContent=item.status==='ASSIGNED'?'Accept request':'Mark resolved';button.onclick=async()=>{button.disabled=true;try{await request('/escalations/'+encodeURIComponent(item.caseId),{status:item.status==='ASSIGNED'?'ACCEPTED':'RESOLVED'});busy=false;await load();}catch(error){status.textContent=error.message;}finally{button.disabled=false;}};card.append(button);}queue.append(card);}status.textContent=rows.length?`${rows.length} assigned requests. Last refreshed ${new Date().toLocaleTimeString('en-IN',{timeZone:'Asia/Kolkata'})} IST.`:'No requests assigned to your account.';}catch(error){status.textContent=error.message;}finally{busy=false;refresh.disabled=false;}}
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
