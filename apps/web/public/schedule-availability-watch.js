import { accountRequest } from './account-auth.js?v=auto-logout';

export async function watchScheduleAvailability({ onChange, onStatus }){
  try{
    if(!(await accountRequest('/frontend-config')).googleScheduleAutoSync)return;
  }catch{return;}
  let revision, running=false;
  async function check(){
    if(running||document.hidden||!window.swagatAccountUser)return;
    running=true;
    try{
      const result=await accountRequest('/schedule/availability-version');
      onStatus?.(result);
      if(revision!==result.revision&&await onChange()!==false)revision=result.revision;
    }catch{/* Keep the current view. Booking requests recheck availability at commit. */}
    finally{running=false;}
  }
  setInterval(()=>void check(),5000);
  document.addEventListener('visibilitychange',()=>void check());
  void check();
}
