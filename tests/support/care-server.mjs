import { createMockApi,createPostgresApi } from '../../apps/api/server.mjs';
const clock=()=>Date.parse('2026-12-27T00:00:00Z');
let pool;
try{
  if(process.env.CARE_DATABASE_URL){const {Pool}=await import('pg');pool=new Pool({connectionString:process.env.CARE_DATABASE_URL});}
  const server=pool?await createPostgresApi({pool,clock,serviceToken:'mock-service'}):createMockApi({clock});
  server.listen(0,'127.0.0.1',()=>process.send?.({origin:`http://127.0.0.1:${server.address().port}`}));
  process.on('message',async message=>{if(message==='stop'){await new Promise(resolve=>server.close(resolve));await pool?.end();process.disconnect();}});
}catch(error){process.send?.({error:error.code??error.message});await pool?.end();process.exitCode=1;process.disconnect?.();}
