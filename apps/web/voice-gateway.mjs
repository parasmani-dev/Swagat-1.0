// Frontend deployment placeholder. No voice provider or microphone is started.
export function callingConfiguration({phoneNumber}){
 const phone=typeof phoneNumber==='string'&&/^\+?[0-9 ()-]{7,24}$/.test(phoneNumber)?phoneNumber:null;
 return {phone:{number:phone,dial:null,available:false,mode:'placeholder',label:'Hospital reception',message:'Phone calling is not connected yet.'},browser:{available:false,mode:'frontend-preview',callerUrl:'/browser-call.html',message:'Browser calling is not connected yet. This space is ready for voice service integration after deployment.'}};
}
