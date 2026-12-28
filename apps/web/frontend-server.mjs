import {pathToFileURL} from 'node:url';
import {createServer} from 'node:http';
import {createWebHandler} from './server.mjs';

export async function startFrontend({env=process.env}={}){
 if(env.DATABASE_URL){if(env.SWAGAT_API_ORIGIN)throw Error('Use DATABASE_URL or SWAGAT_API_ORIGIN, not both.');return (await import('./application-server.mjs')).startApplication({env});}
 const port=Number(env.PORT??env.WEB_PORT??4173);
 if(!Number.isInteger(port)||port<0||port>65535)throw Error('PORT must be an integer between 0 and 65535.');
 let apiOrigin=null;
 if(env.SWAGAT_API_ORIGIN){const url=new URL(env.SWAGAT_API_ORIGIN);if(!['http:','https:'].includes(url.protocol)||url.username||url.password||url.pathname!=='/'||url.search||url.hash)throw Error('SWAGAT_API_ORIGIN must be an HTTP(S) origin without a path or credentials.');apiOrigin=url.origin;}
 const handler=createWebHandler({patientApiOrigin:apiOrigin,phoneNumber:env.SWAGAT_RECEPTION_PHONE??'080 4027 0332',localVoiceUrl:env.SWAGAT_LOCAL_VOICE_URL,environment:'production'});
 const server=createServer((request,response)=>{
  if(request.url?.split('?')[0]==='/health'&&['GET','HEAD'].includes(request.method)){response.writeHead(200,{'content-type':'application/json','cache-control':'no-store','x-content-type-options':'nosniff'});return response.end(request.method==='HEAD'?undefined:JSON.stringify({ok:true,service:'swagat-frontend',backendConfigured:!!apiOrigin,calling:'placeholder'}));}
  return handler(request,response);
 });
 server.requestTimeout=30000;server.headersTimeout=15000;
 await new Promise((resolve,reject)=>{server.once('error',reject);server.listen(port,env.HOST??'0.0.0.0',()=>{server.off('error',reject);resolve();});});
 let stopping;return {server,stop(){return stopping??=new Promise(resolve=>{server.close(resolve);server.closeIdleConnections();});}};
}
if(process.argv[1]&&import.meta.url===pathToFileURL(process.argv[1]).href){try{const runtime=await startFrontend();console.log('Swagat frontend listening on port '+runtime.server.address().port+' · Calling placeholders only');for(const signal of ['SIGINT','SIGTERM'])process.once(signal,()=>void runtime.stop());}catch(error){console.error('Frontend startup failed: '+error.message);process.exitCode=1;}}
