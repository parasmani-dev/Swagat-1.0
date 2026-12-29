import {navIcon} from './nav-icons.js';
import './custom-select.js';
const role=/\/(hospital|reception)/.test(location.pathname)?'reception':/\/(nurse|triage)/.test(location.pathname)?'nurse':'patient';
const names={patient:'Patient portal',reception:'Reception dashboard',nurse:'Nurse workspace'};
const paths={patient:'/patient',reception:'/reception',nurse:'/nurse'};
const html=document.documentElement;
void import('./deployment-state.js');
function read(key,fallback){try{return localStorage.getItem(key)||fallback;}catch{return fallback;}}
function save(key,value){try{localStorage.setItem(key,value);}catch{}}
function setTheme(theme){html.classList.toggle('dark',theme==='dark');save('swagat.theme',theme);document.querySelector('meta[name="theme-color"]')?.setAttribute('content',theme==='dark'?'#1c211e':'#f7f6f2');const b=document.querySelector('.ds-theme');if(b){b.textContent=theme==='dark'?'☼':'◐';b.setAttribute('aria-label',theme==='dark'?'Switch to light theme':'Switch to dark theme');b.setAttribute('aria-pressed',String(theme==='dark'));}}
setTheme(read('swagat.theme','light'));
document.body.dataset.workspace=role;
const content=document.querySelector('body>main');
if(content){
 const oldAside=document.querySelector('body>aside');const oldHeader=content.querySelector('header');const storage=document.querySelector('#storage');
 const oldSignout=role==='reception'?document.querySelector('#sign-out'):null;
 const nav=oldAside?.querySelector('nav');const shell=document.createElement('div');shell.className='ds-shell';
 const sidebar=document.createElement('aside');sidebar.className='ds-sidebar';sidebar.id='workspace-navigation';
 sidebar.innerHTML='<a class="ds-brand" href="/workspaces.html" aria-label="Swagat home"><i><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="butt" aria-hidden="true"><line x1="12" y1="2.5" x2="12" y2="21.5"/><line x1="2.5" y1="12" x2="21.5" y2="12"/><line x1="5.3" y1="5.3" x2="18.7" y2="18.7"/><line x1="18.7" y1="5.3" x2="5.3" y2="18.7"/></svg></i>swagat.</a><div class="ds-workspace-label">'+({patient:'PATIENT',reception:'RECEPTION',nurse:'CARE TEAM'}[role])+'</div><nav aria-label="Workspace navigation"></nav><div class="ds-sidebar-bottom"><button class="ds-close secondary">Close navigation</button></div><div class="ds-resize" role="separator" aria-label="Resize navigation" aria-orientation="vertical" tabindex="0"></div>';
 const home=document.createElement('a');home.className='ds-home-link';home.href='/workspaces.html';home.textContent='← Swagat home';sidebar.querySelector('.ds-sidebar-bottom').prepend(home);
 const navigation=sidebar.querySelector('nav');
 if(nav){
  const buttons=[...nav.querySelectorAll('button[data-view]')];
  const key='swagat.reception.view';
  const selected=buttons.find(button=>button.dataset.view===sessionStorage.getItem(key))??buttons[0];
  for(const button of buttons){
   button.prepend(navIcon(button.dataset.view));navigation.append(button);
   button.classList.toggle('active',button===selected);
   button.addEventListener('click',()=>sessionStorage.setItem(key,button.dataset.view));
  }
  if(selected){
   content.querySelectorAll('.view').forEach(view=>view.hidden=view.id!==selected.dataset.view);
   const title=content.querySelector('#title');if(title)title.textContent=selected.textContent.trim();
  }
 }
 else {const items=role==='patient'?[['details','My details','#patient-details'],['booking','Book consultation','#book-consultation'],['reservations','My appointments','#appointment-list'],['directory','Hospital directory','#patient-directory']]:[['nursing','Assigned requests','#cases'],['refresh','Refresh queue','#refresh']];items.forEach(([icon,label,href],i)=>{const a=document.createElement('a');a.href=href;a.append(navIcon(icon),document.createTextNode(label));if(i===0)a.className='active';a.onclick=()=>{if(href==='#book-consultation')document.querySelector('#book-consultation')?.closest('details')?.setAttribute('open','');if(href==='#refresh')document.querySelector('#refresh')?.click();};navigation.append(a);});}
 oldAside?.remove();oldHeader?.remove();
 const main=document.createElement('div');main.className='ds-main';const header=document.createElement('header');header.className='ds-topbar';
 header.innerHTML='<button class="ds-menu" aria-label="Toggle navigation" aria-controls="workspace-navigation" aria-expanded="false">☰</button><div class="ds-search"><input type="search" aria-label="Search current workspace" placeholder="Search this workspace…"></div><div class="ds-spacer"></div><button class="ds-theme" aria-label="Switch to dark theme">◐</button><div class="ds-user"><span class="initials">'+({patient:'PT',reception:'RC',nurse:'RN'}[role])+'</span><span class="ds-user-name">'+names[role]+'</span></div>';
 if(storage)header.querySelector('.ds-spacer').after(storage);
 if(oldSignout)header.append(oldSignout);

 content.className='ds-content';const crumb=document.createElement('div');crumb.className='ds-breadcrumb';crumb.innerHTML='Swagat / <b>'+names[role]+'</b>';content.prepend(crumb);
 const overlay=document.createElement('button');overlay.className='ds-overlay';overlay.setAttribute('aria-label','Close navigation');main.append(header,content);shell.append(sidebar,overlay,main);document.body.append(shell);
 const width=()=>Math.max(208,Math.min(260,Number(read('swagat.sidebarWidthWarm','228'))||228));html.style.setProperty('--sidebar',width()+'px');
 function close(){shell.classList.remove('nav-open');header.querySelector('.ds-menu').setAttribute('aria-expanded','false');}
 header.querySelector('.ds-menu').onclick=()=>{if(innerWidth<1024){shell.classList.toggle('nav-open');header.querySelector('.ds-menu').setAttribute('aria-expanded',String(shell.classList.contains('nav-open')));}else shell.classList.toggle('is-collapsed');};overlay.onclick=close;sidebar.querySelector('.ds-close').onclick=()=>{close();header.querySelector('.ds-menu').focus();};document.addEventListener('keydown',e=>{if(e.key==='Escape')close();});navigation.addEventListener('click',()=>{if(innerWidth<1024)close();});
 sidebar.querySelector('.ds-resize').onpointerdown=e=>{const handle=e.currentTarget;handle.setPointerCapture(e.pointerId);handle.onpointermove=event=>{const w=Math.max(208,Math.min(260,event.clientX));html.style.setProperty('--sidebar',w+'px');save('swagat.sidebarWidthWarm',w);};handle.onpointerup=()=>handle.onpointermove=null;};sidebar.querySelector('.ds-resize').onkeydown=e=>{if(['ArrowLeft','ArrowRight'].includes(e.key)){e.preventDefault();const w=Math.max(208,Math.min(260,width()+(e.key==='ArrowRight'?8:-8)));html.style.setProperty('--sidebar',w+'px');save('swagat.sidebarWidthWarm',w);}};
 header.querySelector('.ds-theme').onclick=()=>setTheme(html.classList.contains('dark')?'light':'dark');setTheme(read('swagat.theme','light'));window.addEventListener('storage',e=>{if(e.key==='swagat.theme')setTheme(e.newValue||'light');});
 const auth=document.querySelector(role==='patient'?'#auth-card':role==='reception'?'#auth':'#nurse-token')?.closest(role==='nurse'?'section':'article,section');
 if(role==='nurse'&&auth)auth.id='nurse-auth';
 if(auth){const title=document.createElement('h2');title.className='ds-auth-heading';title.textContent=role==='patient'?'A warmer welcome.':role==='reception'?'Welcome back, reception.':'Welcome back, care team.';if(!auth.querySelector('h2'))auth.prepend(title);}
 const search=header.querySelector('input[type=search]');function filter(){const q=search.value.trim().toLowerCase();content.querySelectorAll('#appointment-list>.card,#history-list>.card,#cases>.card,.view:not([hidden]) .entry,.view:not([hidden]) .handoff-card,.view:not([hidden]) tbody tr').forEach(row=>row.classList.toggle('ds-hidden-by-search',!!q&&!row.textContent.toLowerCase().includes(q)));}
 search.oninput=filter;
 function decorate(){html.classList.toggle('is-auth',role==='nurse'?(!window.swagatAccountUser&&!sessionStorage.getItem('swagat1.nurse.accessToken')):!!auth&&!auth.hidden);content.querySelectorAll('table').forEach(table=>{if(!table.parentElement.classList.contains('table-overflow')){const wrap=document.createElement('div');wrap.className='table-overflow';table.before(wrap);wrap.append(table);}});filter();}
 new MutationObserver(decorate).observe(content,{childList:true,subtree:true,attributes:true,attributeFilter:['hidden']});decorate();
 const signout=document.querySelector(role==='patient'?'#sign-out':role==='nurse'?'#nurse-clear':'#sign-out');
 if(signout){
  const switchAccount=document.createElement('button');switchAccount.className='ds-switch-account secondary';switchAccount.textContent='Choose a workspace';switchAccount.onclick=()=>location.assign('/workspaces.html#workspaces');
  sidebar.querySelector('.ds-sidebar-bottom').append(switchAccount);
  const exit=document.createElement('button');exit.className='ds-sign-out secondary';exit.textContent='Log out';
  exit.onclick=()=>{
   if(role==='reception'&&!window.swagatAccountMode){
    sessionStorage.removeItem('swagat1.supervisor');sessionStorage.removeItem('swagat.reception.view');
    location.replace('/workspaces.html#workspaces');
   }else signout.click();
   close();
  };
  sidebar.querySelector('.ds-sidebar-bottom').append(exit);
 }
 if(role==='nurse'&&signout){signout.addEventListener('click',decorate);document.querySelector('#nurse-connect')?.addEventListener('click',()=>setTimeout(decorate,0));}
 const hero=content.querySelector('.hero,.heading');if(role==='nurse'&&hero){hero.querySelector('h1').textContent='Care team inbox';}
 if(hero){const intro=document.createElement('p');intro.className='ds-workspace-intro';intro.textContent={patient:'Your details, appointments, and next steps. All in one thoughtful space.',reception:'A shared picture of your hospital. More clarity, from hello to follow-through.',nurse:'Your assigned requests and the people counting on your next step.'}[role];(role==='reception'?hero.querySelector('div')||hero:hero).append(intro);}
 void import('./workspace-experience.js');
}
