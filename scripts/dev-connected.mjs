import {once} from 'node:events';
import {fileURLToPath} from 'node:url';
import {mkdir} from 'node:fs/promises';
import {existsSync} from 'node:fs';
import {execFileSync} from 'node:child_process';
import {Pool} from 'pg';
import EmbeddedPostgres from '../tmp/whatsapp-pg/node_modules/embedded-postgres/dist/index.js';
import {createWebServer} from '../apps/web/server.mjs';
process.env.SWAGAT_HOSPITAL_PROFILE='care';
const revision=execFileSync('git',['rev-parse','HEAD'],{cwd:fileURLToPath(new URL('../../Swagat-1.0-pr9-local',import.meta.url)),encoding:'utf8'}).trim();
if(!revision.startsWith('6fe5794'))throw Error('Expected PR #9 revision 6fe5794');
const {createPostgresApi}=await import('../../Swagat-1.0-pr9-local/apps/api/server.mjs');
const directory=fileURLToPath(new URL('../.local/connected-postgres',import.meta.url));
await mkdir(directory,{recursive:true});
const db=new EmbeddedPostgres({databaseDir:directory,port:55459,user:'swagat',password:'local-frontend-rehearsal-only',persistent:true,postgresFlags:['-h','127.0.0.1'],onLog(){},onError(message){console.error(message);}});
if(!existsSync(directory+'/PG_VERSION'))await db.initialise();await db.start();
const pool=new Pool({connectionString:'postgresql://swagat:local-frontend-rehearsal-only@127.0.0.1:55459/postgres'});
let api,web;
async function stop(){await Promise.all([web,api].filter(Boolean).map(server=>new Promise(resolve=>server.close(resolve))));await pool.end();await db.stop();}
try{
 api=await createPostgresApi({pool,clock:()=>Date.parse('2026-12-27T00:00:00Z'),serviceToken:'mock-service'});
 api.listen(4210,'127.0.0.1');await once(api,'listening');
 web=createWebServer({patientApiOrigin:'http://127.0.0.1:4210'});web.listen(4211,'127.0.0.1');await once(web,'listening');
 const cases=await fetch('http://127.0.0.1:4210/v1/escalations',{headers:{authorization:'Bearer mock-supervisor'}}).then(r=>r.json());
 if(!cases.some(c=>c.callId==='local-frontend-rehearsal')){const result=await fetch('http://127.0.0.1:4210/v1/escalations',{method:'POST',headers:{authorization:'Bearer mock-service','content-type':'application/json'},body:JSON.stringify({callId:'local-frontend-rehearsal',priority:'ROUTINE',summary:'Local integration rehearsal: patient requests a staff callback'})});if(!result.ok)throw Error('Cannot seed local rehearsal case');}
 console.log(JSON.stringify({backendRevision:revision,patient:'http://127.0.0.1:4211/patient',reception:'http://127.0.0.1:4211/reception',nurse:'http://127.0.0.1:4211/nurse',database:'PostgreSQL on loopback:55459',profile:'care',fixtureClock:'2026-12-27',externalMessaging:'disabled'}));
 process.once('SIGINT',()=>void stop());process.once('SIGTERM',()=>void stop());
}catch(error){await stop();throw error;}
