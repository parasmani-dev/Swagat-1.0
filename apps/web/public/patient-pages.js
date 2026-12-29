import './calling-entry.js';

const dashboard=document.querySelector('#appointments');
const browserCall=document.querySelector('#browser-calling');
const navigation=document.querySelector('.ds-sidebar>nav');
const titles={details:'My details',directory:'Hospital directory',appointments:'My appointments',booking:'Book a consultation',history:'Appointment history',calling:'Browser call'};
const views={};
function wrap(name,items){
 const view=document.createElement('section');
 view.className='patient-page';
 view.dataset.patientPage=name;
 view.hidden=true;
 view.setAttribute('aria-label',titles[name]);
 for(const item of items)if(item)view.append(item);
 dashboard.append(view);
 views[name]=view;
}
wrap('details',[document.querySelector('#patient-details'),document.querySelector('#patient-notifications')]);
wrap('booking',[document.querySelector('#book-consultation').closest('.booking-card'),document.querySelector('#diagnostic-booking-section')]);
const appointmentsToolbar=document.createElement('div');
appointmentsToolbar.className='appointments-toolbar';
const upcomingHeading=document.querySelector('#appointment-list').previousElementSibling;
const refreshButton=document.querySelector('#refresh-appointments');
if(upcomingHeading)appointmentsToolbar.append(upcomingHeading);
if(refreshButton)appointmentsToolbar.append(refreshButton);
wrap('appointments',[appointmentsToolbar,document.querySelector('#appointment-list'),document.querySelector('#history')]);
wrap('directory',[document.querySelector('#patient-directory')]);
if(browserCall){browserCall.classList.add('patient-page');browserCall.dataset.patientPage='calling';views.calling=browserCall;}
const links={details:'#patient-details',directory:'#patient-directory',appointments:'#appointment-list',booking:'#book-consultation',history:'#history',calling:'#browser-calling'};
function navigate(name){
 const openHistory=name==='history';
 const page=openHistory?'appointments':(views[name]?name:'details');
 for(const [key,view] of Object.entries(views))view.hidden=key!==page;
 document.body.classList.toggle('patient-view-calling',page==='calling');
 for(const link of navigation.querySelectorAll('a')){
  const active=link.getAttribute('href')===links[page];
  link.classList.toggle('active',active);
  if(active)link.setAttribute('aria-current','page');else link.removeAttribute('aria-current');
 }
 document.querySelector('.hero h1').textContent=titles[page];
 if(openHistory){const history=document.querySelector('#history');if(history){history.hidden=false;history.open=true;}}
 window.scrollTo({top:0,behavior:'instant'});
}
function fromHash(){navigate(Object.keys(links).find(key=>links[key]===location.hash)||'details');}
navigation.addEventListener('click',event=>{
 const link=event.target.closest('a');
 if(!link)return;
 const page=Object.keys(links).find(key=>links[key]===link.getAttribute('href'));
 if(page){event.preventDefault();if(location.hash!==links[page])history.pushState(null,'',links[page]);navigate(page);}
});
window.addEventListener('hashchange',fromHash);
fromHash();
