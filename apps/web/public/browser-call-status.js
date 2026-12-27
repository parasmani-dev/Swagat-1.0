const button=document.querySelector('#start'),state=document.querySelector('#service-status');
// The preview deliberately has no audio capture, socket, or provider requests.
button.disabled=true;
try{const r=await fetch('/calling-config',{cache:'no-store'});if(!r.ok)throw Error();const config=await r.json();state.textContent=config.browser.message;state.dataset.available='false';}catch{state.textContent='Browser calling is not connected yet. It will be enabled after deployment.';}
window.addEventListener('storage',event=>{if(event.key==='swagat.theme')document.documentElement.classList.toggle('dark',event.newValue==='dark');});
if(new URLSearchParams(location.search).has('embedded'))document.body.classList.add('is-embedded');
