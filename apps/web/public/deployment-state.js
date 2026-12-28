try{
 const response=await fetch('/frontend-config',{cache:'no-store'});if(!response.ok)throw Error();const config=await response.json();
 const banner=document.querySelector('.ds-local-banner');
 if(banner)banner.textContent=config.backendConfigured?'CONNECTED WORKSPACE · '+(document.body.dataset.workspace||'Swagat').toUpperCase():'FRONTEND PREVIEW · Backend not connected · Calling placeholders only';
 if(!config.backendConfigured){
  const note=document.createElement('p');note.className='notice';note.setAttribute('role','status');note.textContent='You’re viewing the deployment-ready frontend. Patient and staff services are not connected yet. Phone and browser calling are placeholders.';
  document.querySelector('.ds-content')?.prepend(note);
  for(const id of ['submit','connect','nurse-connect','start-verification','load-slots','load-orders','load-appointments']){const button=document.getElementById(id);if(button){button.disabled=true;button.title='Available after backend integration';}}
 }
}catch{const banner=document.querySelector('.ds-local-banner');if(banner)banner.textContent='Unable to load workspace configuration. Refresh to try again.';}
