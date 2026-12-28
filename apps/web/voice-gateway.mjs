// Frontend deployment placeholder. No voice provider or microphone is started.
export function callingConfiguration({phoneNumber,localVoiceUrl,phoneEnabled=false}){
 const phone=typeof phoneNumber==='string'&&/^\+?[0-9 ()-]{7,24}$/.test(phoneNumber)?phoneNumber:null;
 const normalized=phone?.replace(/[ ()-]/g,'');
 const dial=phoneEnabled&&/^\+?\d{7,15}$/.test(normalized??'')?'tel:'+normalized:null;
 let localCaller=null;
 try{
  const url=new URL(localVoiceUrl);
  if(url.protocol==='http:'&&!url.username&&!url.password&&!url.search&&!url.hash&&url.pathname==='/'&&['127.0.0.1','localhost'].includes(url.hostname))localCaller=url.origin+'/';
 }catch{}
 return {phone:{number:phone,dial,available:!!dial,mode:dial?'telephone':'placeholder',label:'Hospital reception',message:dial?'Use your device to call reception.':'Phone calling is not connected yet.'},browser:localCaller?{available:true,mode:'local-voice',callerUrl:localCaller,message:'Local microphone testing is ready on this computer.'}:{available:false,mode:'frontend-preview',callerUrl:'/browser-call.html',message:'Browser calling is not connected yet. This space is ready for voice service integration after deployment.'}};
}
