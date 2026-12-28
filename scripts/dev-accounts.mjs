// Local rehearsal only. Deployment uses npm start with DATABASE_URL and APP_ORIGIN.
import {fileURLToPath} from 'node:url';
import {existsSync} from 'node:fs';
import {mkdir,writeFile,readFile} from 'node:fs/promises';
import {randomBytes} from 'node:crypto';
import {Pool} from 'pg';
import EmbeddedPostgres from '../tmp/whatsapp-pg/node_modules/embedded-postgres/dist/index.js';
import {startApplication} from '../apps/web/application-server.mjs';
const root=fileURLToPath(new URL('../.local/',import.meta.url));await mkdir(root,{recursive:true});
const file=root+'first-supervisor-setup-code';let code;
if(existsSync(file))code=(await readFile(file,'utf8')).trim();else{code=randomBytes(32).toString('base64url');await writeFile(file,code,{mode:0o600});}
const directory=root+'connected-postgres';
const db=new EmbeddedPostgres({databaseDir:directory,port:55459,user:'swagat',password:'local-frontend-rehearsal-only',persistent:true,postgresFlags:['-h','127.0.0.1'],onLog(){},onError(){}});if(!existsSync(directory+'/PG_VERSION'))await db.initialise();await db.start();
const pool=new Pool({connectionString:'postgresql://swagat:local-frontend-rehearsal-only@127.0.0.1:55459/postgres'});let app;
try{app=await startApplication({pool,env:{PORT:'4211',HOST:'127.0.0.1',APP_ORIGIN:'http://127.0.0.1:4211',ALLOW_INSECURE_LOCALHOST:'true',SWAGAT_DEMO_ACCOUNTS:process.argv.includes('--shared-demo-accounts')?'true':'false',SWAGAT_LOCAL_DEMO_PASSWORDS:process.argv.includes('--six-digit-demo-passwords')?'true':'false',SUPERVISOR_SETUP_CODE:code,SWAGAT_DEMO_CLOCK:'2026-12-27T00:00:00Z'}});console.log('Account-backed Care preview: http://127.0.0.1:4211 · Setup code is in ignored .local/first-supervisor-setup-code. Calling remains disabled.');
const stop=async()=>{await app.stop();await pool.end();await db.stop();};for(const signal of ['SIGINT','SIGTERM'])process.once(signal,()=>void stop());
}catch(error){await pool.end();await db.stop();throw error;}
