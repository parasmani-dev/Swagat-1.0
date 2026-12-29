import {navIcon} from './nav-icons.js';
export async function accountRequest(path,{method='GET',body}={}){const response=await fetch(path,{method,credentials:'same-origin',headers:{...(body?{'content-type':'application/json'}:{}),...(window.swagatCsrf?{'x-csrf-token':window.swagatCsrf}:{})},...(body?{body:JSON.stringify(body)}:{})});const result=await response.json();if(!response.ok)throw Object.assign(new Error(result.message??'Request failed.'),{status:response.status});return result;}
const workspacePicker='/workspaces.html#workspaces';
export async function accountLogout(redirectPath=workspacePicker){
 try{
  await accountRequest('/auth/logout',{method:'POST',body:{}});
 }catch(error){
  if(error.status!==401){const target=document.querySelector('#switch-required [role="status"],#status,#queue-status');if(target){target.textContent='Sign-out could not be confirmed. '+error.message;target.setAttribute('role','alert');}return;}
 }
 window.swagatCsrf=null;window.swagatAccountUser=null;
 sessionStorage.removeItem('swagat.reception.view');
 location.replace(redirectPath);
}
export async function mountAccountAuth({role,container,onSession}){
 const ready=()=>document.documentElement.classList.remove('session-pending');
 try {
 let config;try{const response=await fetch('/auth/config');if(!response.ok)return false;config=await response.json();if(config.mode!=='accounts')return false;}catch{return false;}
 window.swagatAccountMode=true;let register=false;
 const params=new URLSearchParams(location.hash.slice(1));const invitation=params.get('invite')||'';if(invitation){register=true;history.replaceState(null,'',location.pathname+location.search);}
 const roleName={patient:'patient',supervisor:'supervisor',triage:'nurse'}[role];
 const signOut=document.querySelector(role==='triage'?'#nurse-clear':'#sign-out');if(signOut)signOut.onclick=()=>accountLogout();
 if(signOut){signOut.hidden=true;if(container.contains(signOut))container.after(signOut);}
 if(role==='patient'){const status=document.querySelector('#status');if(status)status.textContent='Sign in with your patient ID and password to manage appointments.';}
 function showPasswordChange(user){
  container.hidden=false;container.replaceChildren();
  const heading=document.createElement('h2');heading.className='ds-auth-heading';heading.textContent='Set your new password';
  const description=document.createElement('p');description.className='ds-description';description.textContent='Your patient ID is '+user.patientId+'. Use the initial password 123456 once, then choose a private password to open your records.';
  const form=document.createElement('form');form.className='account-form';form.innerHTML='<label>Current password<input name="currentPassword" type="password" required minlength="6" autocomplete="current-password"></label><label>New password<input name="newPassword" type="password" required minlength="12" maxlength="128" autocomplete="new-password"></label><div class="account-message" role="alert"></div><button type="submit">Set new password</button>';
  form.onsubmit=async event=>{event.preventDefault();const button=form.querySelector('button[type=submit]'),message=form.querySelector('.account-message');button.disabled=true;message.textContent='';try{const result=await accountRequest('/auth/password',{method:'POST',body:Object.fromEntries(new FormData(form))});window.swagatAccountUser=result.user;await onSession(result.user);window.dispatchEvent(new Event('swagat-account-ready'));if(signOut)signOut.hidden=false;}catch(error){message.textContent=error.message;}finally{button.disabled=false;}};
  const switchAccount=document.createElement('button');switchAccount.type='button';switchAccount.className='secondary account-switch';switchAccount.textContent='Use another account';switchAccount.onclick=()=>accountLogout('/workspaces.html');
  container.append(heading,description,form,switchAccount);
 }
 function render(){
  container.hidden=false;container.replaceChildren();
  const title=document.createElement('h2');title.className='ds-auth-heading';title.textContent=register?'Create your '+roleName+' account':'Welcome back.';
  const description=document.createElement('p');description.className='ds-description';description.textContent=role==='patient'?(register?'Register to receive your patient ID. Your initial password is 123456.':'Sign in with your patient ID and password.'):register?'Staff registration requires an invitation or the first-supervisor setup code.':'Sign in to your hospital workspace.';
  const form=document.createElement('form');form.className='account-form';
  const identityFields=role==='patient'?(register?'':'<label>Patient ID<input name="patientId" required inputmode="numeric" pattern="[0-9]+" autocomplete="username"></label>'):'<label>Email<input type="email" name="email" required maxlength="254" autocomplete="username"></label>';
  const passwordField=role==='patient'&&register?'':'<label>Password<input type="password" name="password" required minlength="6" maxlength="128" autocomplete="'+(register?'new-password':'current-password')+'"></label>';
  form.innerHTML=(register?'<label>Full name<input name="name" required maxlength="120" autocomplete="name"></label>':'')+identityFields+passwordField+(register&&role==='patient'&&!invitation?'<label>Phone with country code<input name="mobile" type="tel" required placeholder="+91…" autocomplete="tel"></label><label>Date of birth<input name="dateOfBirth" type="date" required autocomplete="bday"></label><label>Sex / gender<select name="gender" required><option value="">Choose an option</option><option value="undisclosed">Prefer not to say</option><option value="female">Female</option><option value="male">Male</option><option value="other">Other</option></select></label>':'')+(register&&role==='supervisor'&&!invitation?'<label>First-supervisor setup code<input name="setupCode" type="password" required autocomplete="off"></label><p class="account-hint">Only the first supervisor can use the deployment setup code. Later accounts require an invitation.</p>':'')+(register&&role==='triage'&&!invitation?'<p class="account-hint">Open the private invitation link supplied by your supervisor to register.</p>':'')+'<div class="account-message" role="alert"></div><button type="submit">'+(register?'Create account':'Sign in')+'</button>';
  const message=form.querySelector('.account-message');
  if(form.elements.password&&role!=='patient')form.elements.password.minLength=register?(config.passwordMinLength===6?6:12):(config.loginPasswordMinLength===6?6:12);
  if(config.demoAccountsEnabled&&!register&&role!=='patient'){const hint=document.createElement('p');hint.className='account-hint';hint.textContent='Shared demo accounts use password 123456. New accounts require at least 12 characters.';form.prepend(hint);}
  if(config.sixDigitDemoPasswords===true&&role!=='patient'){const hint=document.createElement('p');hint.className='account-hint';hint.textContent='Local demo: six-digit passwords are enabled on this computer.';form.prepend(hint);}
  form.onsubmit=async event=>{event.preventDefault();const button=form.querySelector('button[type=submit]');button.disabled=true;message.textContent='';try{const body=Object.fromEntries(new FormData(form));body.role=role;if(invitation)body.invitation=invitation;const result=await accountRequest(register?'/auth/'+role+'/register':'/auth/login',{method:'POST',body});window.swagatCsrf=result.csrfToken;window.swagatAccountUser=result.user;form.reset();if(result.user.passwordChangeRequired)showPasswordChange(result.user);else{await onSession(result.user);window.dispatchEvent(new Event('swagat-account-ready'));if(signOut)signOut.hidden=false;}}catch(error){message.textContent=error.message;}finally{button.disabled=false;}};
  const toggle=document.createElement('button');toggle.type='button';toggle.className='secondary account-switch';toggle.textContent=register?'Already registered? Sign in':'Create an account';toggle.onclick=()=>{register=!register;render();};
  container.append(title,description,form,toggle);
  if(register&&role!=='patient'){const hint=document.createElement('p');hint.className='account-hint';hint.textContent=(config.sixDigitDemoPasswords===true?'Use six digits for this local demo, or at least 12 characters.':'Use at least 12 characters for your password.')+' Your password is never stored in plain text.';container.append(hint);}
 }
 let result;
 try{result=await accountRequest('/auth/me');}catch(error){
  if(error.status===401){render();return true;}
  container.replaceChildren();
  const message=document.createElement('p');message.setAttribute('role','alert');message.textContent='Could not check your session. Refresh to try again.';
  container.append(message);return true;
 }
 window.swagatCsrf=result.csrfToken;
 if(result.user.role!==role){
  container.hidden=false;
  container.replaceChildren();
  const heading=document.createElement('h2');
  heading.className='ds-auth-heading';
  heading.textContent='Switch workspaces?';
  const description=document.createElement('p');
  description.className='ds-description';
  description.textContent='Sign out of your current workspace to sign in as '+(role==='supervisor'?'a supervisor':'a '+roleName)+'.';
  const confirm=document.createElement('button');
  confirm.type='button';
  confirm.textContent='Sign out and continue';
  const keepSession=document.createElement('a');
  keepSession.className='ds-button secondary';
  keepSession.href={patient:'/patient',supervisor:'/reception',triage:'/nurse'}[result.user.role];
  keepSession.textContent='Return to current workspace';
  const message=document.createElement('p');
  message.setAttribute('role','alert');
  confirm.onclick=async()=>{
   confirm.disabled=true;
   message.textContent='';
   try{
    await accountRequest('/auth/logout',{method:'POST',body:{}});
    window.swagatCsrf=null;window.swagatAccountUser=null;
    for(const key of ['swagat.reception.view','swagat1.supervisor','swagat1.nurse.accessToken'])sessionStorage.removeItem(key);
    render();
    container.querySelector('input')?.focus();
   }catch(error){
    message.textContent='Could not switch workspaces. '+error.message;
    confirm.disabled=false;
   }
  };
  container.append(heading,description,confirm,keepSession,message);
  return true;
 }
 window.swagatAccountUser=result.user;
 const url=new URL(location.href);
 if(url.searchParams.get('switch')==='sign-out-required'){
  url.searchParams.delete('switch');history.replaceState(null,'',url);
 }
 if(result.user.passwordChangeRequired)showPasswordChange(result.user);
 else{
  try{await onSession(result.user);if(signOut)signOut.hidden=false;}
  catch(error){const status=document.querySelector('#status,#queue-status');if(status)status.textContent=error.message;if(signOut)signOut.hidden=false;}
 }
 return true;
 }finally{ready();}
}
export function installAccountManagement(){
 if(window.swagatAccountUser?.role!=='supervisor'||document.querySelector('#account-management'))return;
 const panel=document.createElement('section');panel.id='account-management';panel.className='view panel';panel.hidden=true;
 panel.innerHTML='<h2>Account access</h2><p>Invite staff by email or issue patient access using a hospital patient ID.</p><form id="account-invitation"><label>Account type<select name="role"><option value="supervisor">Supervisor</option><option value="triage">Nurse</option><option value="patient">Existing patient</option></select></label><label id="account-email-label">Email<input name="email" type="email" required maxlength="254"></label><label id="account-target-label" hidden><span>Staff ID</span><input name="target" maxlength="100"></label><p class="account-hint">For nurses, use a nurse staff ID. For existing patients, use the patient ID from the patient directory and give the initial password privately.</p><button type="submit">Create private invitation</button></form><p id="invitation-message" role="status"></p><label id="invitation-result" hidden>Private invitation link<input readonly></label>';
 document.querySelector('.ds-content').append(panel);const button=document.createElement('button');button.append(navIcon('account'),document.createTextNode('Account access'));button.dataset.view='account-management';document.querySelector('.ds-sidebar>nav').append(button);button.onclick=()=>{document.querySelectorAll('.view').forEach(v=>v.hidden=v!==panel);document.querySelectorAll('[data-view]').forEach(b=>b.classList.toggle('active',b===button));document.querySelector('#title').textContent='Account access';document.querySelector('.ds-shell').classList.remove('nav-open');};
 const form=panel.querySelector('form');form.elements.role.onchange=()=>{const role=form.elements.role.value,patient=role==='patient',needsTarget=role!=='supervisor';panel.querySelector('#account-email-label').hidden=patient;form.elements.email.required=!patient;panel.querySelector('#account-target-label').hidden=!needsTarget;panel.querySelector('#account-target-label span').textContent=patient?'Patient ID':'Staff ID';form.elements.target.required=needsTarget;form.querySelector('button[type="submit"]').textContent=patient?'Issue patient access':'Create private invitation';};
 form.onsubmit=async event=>{event.preventDefault();const submit=form.querySelector('button[type="submit"]');submit.disabled=true;const message=panel.querySelector('#invitation-message'),result=panel.querySelector('#invitation-result');result.hidden=true;try{const body=Object.fromEntries(new FormData(form));if(body.role==='patient'){const issued=await accountRequest('/auth/patients/issue',{method:'POST',body:{patientId:body.target}});message.textContent='Patient '+issued.patientId+' can sign in with initial password '+issued.initialPassword+'. Give these details privately; the patient must set a new password.';}else{if(body.role==='triage')body.staffId=body.target;delete body.target;const data=await accountRequest('/auth/invitations',{method:'POST',body});const route={supervisor:'/reception',triage:'/nurse'}[data.role];result.querySelector('input').value=location.origin+route+'#invite='+encodeURIComponent(data.invitation);result.hidden=false;message.textContent='Share this link privately with '+data.email+'. It expires in 24 hours and can be used once.';}}catch(error){message.textContent=error.message;}finally{submit.disabled=false;}};
}
