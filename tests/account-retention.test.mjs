import test from 'node:test';
import assert from 'node:assert/strict';
import {postgresEnvironment} from './support/postgres-environment.mjs';
import {createAccountStore} from '../apps/api/persistence/accounts.mjs';

test('auth rate-limit retention prunes bounded expired batches while preserving active throttling',{skip:!process.env.TEST_DATABASE_URL},async t=>{
 const {db,start}=await postgresEnvironment(t);await start();
 let minute=30_000_000;
 const accounts=createAccountStore(db,{clock:()=>minute*60000});await accounts.migrate();
 await accounts.limit('active',3);
 await db.query('INSERT INTO swagat_auth_limits(limit_key,window_start,attempts) SELECT limit_key,$1,1 FROM swagat_auth_limits',[minute-14]);
 await db.query("INSERT INTO swagat_auth_limits(limit_key,window_start) SELECT 'expired-'||n,$1 FROM generate_series(1,600) n",[minute-15]);
 await accounts.limit('active',3);
 assert.equal((await db.query('SELECT count(*)::int AS n FROM swagat_auth_limits WHERE window_start < $1',[minute-14])).rows[0].n,100);
 assert.equal((await db.query('SELECT count(*)::int AS n FROM swagat_auth_limits WHERE window_start >= $1',[minute-14])).rows[0].n,2);
 await assert.rejects(accounts.limit('active',3),{code:'RATE_LIMITED',status:429});
 assert.equal((await db.query('SELECT count(*)::int AS n FROM swagat_auth_limits WHERE window_start < $1',[minute-14])).rows[0].n,0);
 await assert.rejects(accounts.limit('active',3),{code:'RATE_LIMITED'});
 minute+=15;await accounts.limit('active',3);
 assert.deepEqual((await db.query('SELECT window_start::text,attempts FROM swagat_auth_limits')).rows,[{window_start:String(minute),attempts:1}]);
});
