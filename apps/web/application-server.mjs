import {createServer} from 'node:http';
import {randomBytes} from 'node:crypto';
import {readFile} from 'node:fs/promises';
import {createWebHandler} from './server.mjs';
import {createAccountStore,AccountError} from '../api/persistence/accounts.mjs';
import {createBrowserVoice} from './browser-voice.mjs';
import {callingConfiguration} from './voice-gateway.mjs';
import {createExotelHandoff} from './exotel-handoff.mjs';
import {createApplicationWhatsApp} from './whatsapp-runtime.mjs';

const json=(response,status,body)=>response.writeHead(status,{'content-type':'application/json','cache-control':'no-store'}).end(JSON.stringify(body));
async function readJson(request){if(!request.headers['content-type']?.startsWith('application/json'))throw new AccountError(415,'JSON_REQUIRED','Send JSON.');let length=0;const chunks=[];for await(const chunk of request){length+=chunk.length;if(length>8192)throw new AccountError(413,'TOO_LARGE','Request is too large.');chunks.push(chunk);}try{const value=JSON.parse(Buffer.concat(chunks).toString());if(!value||typeof value!=='object'||Array.isArray(value))throw Error();return value;}catch{throw new AccountError(400,'INVALID_JSON','Send a JSON object.');}}
export async function startApplication({env=process.env,pool:testPool,clock}={}){
 if(!testPool&&!env.DATABASE_URL)throw Error('Set DATABASE_URL for the account-backed application.');
 if(!env.APP_ORIGIN)throw Error('Set APP_ORIGIN to the deployed HTTPS application origin.');
 const origin=new URL(env.APP_ORIGIN);if(origin.username||origin.password||origin.pathname!=='/'||origin.search||origin.hash)throw Error('APP_ORIGIN must be an origin without credentials or a path.');
 const local=env.ALLOW_INSECURE_LOCALHOST==='true'&&origin.protocol==='http:'&&['127.0.0.1','localhost'].includes(origin.hostname);
 const sixDigitDemo=env.SWAGAT_LOCAL_DEMO_PASSWORDS==='true';
 const demoAccountsEnabled=env.SWAGAT_DEMO_ACCOUNTS==='true';
 if(env.SWAGAT_DEMO_ACCOUNTS && !['true','false'].includes(env.SWAGAT_DEMO_ACCOUNTS))throw Error('SWAGAT_DEMO_ACCOUNTS must be true or false.');
 if(sixDigitDemo&&(!local||env.HOST!=='127.0.0.1'||env.NODE_ENV==='production'))throw Error('Six-digit demo passwords require a non-production localhost app bound to 127.0.0.1.');
 if(origin.protocol!=='https:'&&!local)throw Error('APP_ORIGIN must use HTTPS; local tests require ALLOW_INSECURE_LOCALHOST=true.');
 const port=Number(env.PORT??env.WEB_PORT??4173);if(!Number.isInteger(port)||port<0||port>65535)throw Error('Invalid PORT.');
 if(env.SWAGAT_DEMO_CLOCK&&!Number.isFinite(Date.parse(env.SWAGAT_DEMO_CLOCK)))throw Error('SWAGAT_DEMO_CLOCK must be an ISO timestamp.');
 if(env.SUPERVISOR_SETUP_CODE&&env.SUPERVISOR_SETUP_CODE.length<32)throw Error('SUPERVISOR_SETUP_CODE must have at least 32 characters.');
 const pool=testPool??new (await import('pg')).Pool({connectionString:env.DATABASE_URL,max:5,connectionTimeoutMillis:10000,idleTimeoutMillis:30000});
 const onPoolError=()=>console.error('Database connection unavailable.');pool.on('error',onPoolError);
 const accounts=createAccountStore(pool,{setupCode:env.SUPERVISOR_SETUP_CODE??'',allowSixDigitDemoPasswords:sixDigitDemo,demoAccountsEnabled});
 let internal,server,browserVoice,whatsapp;
 const cookieName=local?'swagat_session':'__Host-swagat-session';
 const cookie=(token,expired=false)=>`${cookieName}=${token}; Path=/; HttpOnly; SameSite=Strict; Max-Age=${expired?0:3600}${local?'':'; Secure'}`;
 const cookieToken=request=>{const value=request.headers.cookie?.split(';').map(x=>x.trim()).find(x=>x.startsWith(cookieName+'='));return value?.slice(cookieName.length+1);};
 function checkOrigin(request){if(request.headers.origin!==origin.origin)throw new AccountError(403,'ORIGIN_REJECTED','Reload this page and try again.');}
 const exotel=createExotelHandoff({env,pool,accounts,readJson,json,checkOrigin});
 try{
  const {createPostgresApi}=await import('../api/server.mjs');
  const serviceToken=randomBytes(32).toString('base64url');
  internal=await createPostgresApi({pool,serviceToken,verificationProvider:{async start(){throw Error('Use account login.');},async verify(){return false;}},authenticateSession:accounts.authenticate,canAssignExotel:exotel.canAssign,...(clock?{clock}:env.SWAGAT_DEMO_CLOCK?{clock:()=>Date.parse(env.SWAGAT_DEMO_CLOCK)}:{})});
  await accounts.migrate();
  if(demoAccountsEnabled){const {provisionDemoAccounts}=await import('../api/persistence/demo-accounts.mjs');await provisionDemoAccounts(pool);}
  const supervisorExists=(await pool.query("SELECT 1 FROM swagat_accounts WHERE role='supervisor' AND (NOT is_demo OR $1) LIMIT 1",[demoAccountsEnabled||sixDigitDemo])).rowCount>0;
  if(!supervisorExists && !env.SUPERVISOR_SETUP_CODE)throw Error('Set SUPERVISOR_SETUP_CODE to at least 32 characters to create the first supervisor.');
  if(env.SWAGAT_DEMO_CLOCK&&!Number.isFinite(Date.parse(env.SWAGAT_DEMO_CLOCK)))throw Error('SWAGAT_DEMO_CLOCK must be an ISO timestamp.');
  await new Promise((resolve,reject)=>{internal.once('error',reject);internal.listen(0,'127.0.0.1',resolve);});
  const apiOrigin='http://127.0.0.1:'+internal.address().port;
  whatsapp=createApplicationWhatsApp({env,apiOrigin,serviceToken,pool});
  browserVoice=createBrowserVoice({env,accounts,apiOrigin,serviceToken,origin,readJson,json});
  const phoneNumber=env.SWAGAT_RECEPTION_PHONE??'080 4027 0332';
  const web=createWebHandler({patientApiOrigin:apiOrigin,phoneNumber,environment:'production',
   deployedVoiceOrigin:browserVoice.enabled?new URL(env.SWAGAT_BROWSER_VOICE_WSS).origin:null});
  const browserVoiceClient=browserVoice.enabled
   ?await readFile(new URL('../phone-agent/local_voice_client.js',import.meta.url)):null;
  server=createServer(async(request,response)=>{
   response.setHeader('X-Content-Type-Options','nosniff');response.setHeader('Cache-Control','no-store');response.setHeader('Referrer-Policy','same-origin');response.setHeader('Permissions-Policy','microphone=(), camera=(), geolocation=()');response.setHeader('X-Frame-Options','SAMEORIGIN');
   const path=request.url.split('?')[0];
   try{
    if(path==='/webhooks/whatsapp'&&whatsapp)return await whatsapp.webhook(request,response);
    if(path==='/health'&&request.method==='GET'){await pool.query('SELECT 1');return json(response,200,{ok:true,service:'swagat-application',backendConfigured:true,calling:browserVoice.enabled?'deployed-voice':'placeholder'});}
    if(path==='/frontend-config'&&request.method==='GET')return json(response,200,{environment:'production',backendConfigured:true,authMode:'accounts',calling:browserVoice.enabled?'deployed-voice':'placeholder'});
    if(path==='/patient-mode'&&request.method==='GET')return json(response,200,{authMode:'accounts',patientPin:false,profile:'care',diagnostics:true,mode:'postgres',...(clock||env.SWAGAT_DEMO_CLOCK?{referenceTime:new Date(clock?clock():Date.parse(env.SWAGAT_DEMO_CLOCK)).toISOString()}:{})});
    if(path==='/auth/config'&&request.method==='GET')return json(response,200,await accounts.config());
    if(path==='/index.html'&&request.method==='GET')return response.writeHead(302,{Location:'/patient'}).end();
    if(path==='/triage'&&request.method==='GET')return response.writeHead(302,{Location:'/nurse'}).end();
    const token=cookieToken(request),session=token?await accounts.context(token):null;
    if(path.startsWith('/exotel-handoff/'))return await exotel.handle(path,request,response,session);
    if(path.startsWith('/browser-voice/'))return await browserVoice.handle(path,request,response,session);
    if(path==='/browser-voice-client.js'&&request.method==='GET'&&browserVoiceClient)return response.writeHead(200,{'content-type':'text/javascript; charset=utf-8'}).end(browserVoiceClient);
    if(path==='/calling-config'&&request.method==='GET'){
     const config=callingConfiguration({phoneNumber,phoneEnabled:env.SWAGAT_PHONE_CALLS_ENABLED!=='false'});
     if(browserVoice.enabled)config.browser=session?.user.role==='patient'&&!session.user.passwordChangeRequired
      ?{available:true,mode:'deployed-voice',callerUrl:'/browser-call.html',message:'Ready for a browser call.'}
      :{...config.browser,message:'Sign in to an eligible patient account to use browser calling.'};
     return json(response,200,config);
    }
    const home={patient:'/patient',supervisor:'/reception',triage:'/nurse'};
    const portal={patient:'patient',pin:'patient',reception:'supervisor',hospital:'supervisor',staff:'supervisor',supervisor:'supervisor',nurse:'triage',triage:'triage'}[path.slice(1).replace(/\.html$/,'')];
    if(request.method==='GET'&&session&&portal&&portal!==session.user.role){
      return response.writeHead(302,{'Cache-Control':'no-store',Location:home[session.user.role]+'?switch=sign-out-required'}).end();
    }
    if(path==='/hospital-directory'&&request.method==='GET'){
     const {hospitalFixture}=await import('../api/hospital/synthetic-fixtures.mjs');
     return json(response,200,hospitalFixture.directory??[]);
    }
    if(path==='/auth/profile'&&request.method==='GET'){
     if(session?.user.role!=='patient')throw new AccountError(403,'FORBIDDEN','Patient access required.');
     if(session.user.passwordChangeRequired)throw new AccountError(403,'PASSWORD_CHANGE_REQUIRED','Set a new password to continue.');
     const {rows}=await pool.query('SELECT name,mobile,gender,extract(year from age(date_of_birth))::int AS age FROM swagat_patients WHERE patient_id=$1',[session.user.patientId]);
     return json(response,200,{...rows[0],patientId:session.user.patientId});
    }
    if(path.startsWith('/auth/')){
     if(path==='/auth/me'&&request.method==='GET'){if(!session)return json(response,401,{message:'Sign in to continue.'});return json(response,200,{user:session.user,csrfToken:session.csrfToken});}
     if(request.method!=='POST')return json(response,405,{message:'Method not allowed.'});checkOrigin(request);
     const body=await readJson(request);const ip=request.socket.remoteAddress??'unknown';
     let result;
     if(session&&(path==='/auth/login'||path.endsWith('/register')))throw new AccountError(409,'SIGNED_IN','Sign out before starting another session.');
     if(path==='/auth/login')result=await accounts.login(body,ip);
     else if(['/auth/patient/register','/auth/supervisor/register','/auth/triage/register'].includes(path))result=await accounts.register(body,path.split('/')[2],ip);
     else{
      if(!session)throw new AccountError(401,'AUTH_REQUIRED','Sign in to continue.');
      if(request.headers['x-csrf-token']!==session.csrfToken)throw new AccountError(403,'CSRF_REJECTED','Refresh the page and try again.');
      if(path==='/auth/logout'){await accounts.logout(token);exotel.revoke(token);response.setHeader('Set-Cookie',cookie('',true));return json(response,200,{success:true});}
      if(path==='/auth/password'){return json(response,200,await accounts.changePassword(session.user,token,body));}
      if(path==='/auth/patients/issue'){await accounts.limit('issue:'+session.user.id,20);return json(response,201,await accounts.issuePatient(session.user,body));}
      if(path==='/auth/invitations'){await accounts.limit('invite:'+session.user.id,20);return json(response,201,await accounts.invite(session.user,body));}
      return json(response,404,{message:'Route unavailable.'});
     }
     response.setHeader('Set-Cookie',cookie(result.token));return json(response,path==='/auth/login'?200:201,{user:result.user,csrfToken:result.csrfToken});
    }
    if(path.startsWith('/v1/')||path.startsWith('/patient-api/')){
     if(session?.user.passwordChangeRequired)throw new AccountError(403,'PASSWORD_CHANGE_REQUIRED','Set a new password to continue.');
     const route=path.replace(/^\/patient-api/,'/v1');
     if(/^\/v1\/(?:verification(?:\/|$)|patients(?:\/|$)|staff\/voice-pin)/.test(route))return json(response,403,{message:'Use the account registration and login forms.'});
     const publicRead=request.method==='GET'&&/^\/v1\/(?:directory\/(?:departments|doctors)|slots)$/.test(route);
     if(!publicRead&&!session)throw new AccountError(401,'AUTH_REQUIRED','Sign in to continue.');
     if(['POST','PATCH','DELETE','PUT'].includes(request.method)){checkOrigin(request);if(request.headers['x-csrf-token']!==session?.csrfToken)throw new AccountError(403,'CSRF_REJECTED','Refresh the page and try again.');}
     delete request.headers.authorization;if(session)request.headers.authorization='Bearer '+session.token;
    }
    return await web(request,response);
   }catch(error){if(error instanceof AccountError)return json(response,error.status,{code:error.code,message:error.message});console.error('Application request failed',error.code??error.name);if(!response.headersSent)return json(response,503,{message:'Service temporarily unavailable. Please try again.'});response.destroy();}
  });
  await new Promise((resolve,reject)=>{server.once('error',reject);server.listen(port,env.HOST??'0.0.0.0',resolve);});
  whatsapp?.start();
  let stopped;return {server,accounts,stop(){return stopped??=(async()=>{browserVoice.shutdown();await new Promise(resolve=>{server.close(resolve);server.closeIdleConnections();});await whatsapp?.stop();await new Promise(resolve=>internal.close(resolve));pool.off('error',onPoolError);if(!testPool)await pool.end();})();}};
 }catch(error){browserVoice?.shutdown();await whatsapp?.stop();if(server?.listening)await new Promise(resolve=>server.close(resolve));if(internal?.listening)await new Promise(resolve=>internal.close(resolve));pool.off('error',onPoolError);if(!testPool)await pool.end();throw error;}
}
