import {createHash,randomUUID,timingSafeEqual} from 'node:crypto';
import {transaction} from '../api/hospital/synthetic-adapter.mjs';

export function createPhoneHandoff({secret,pool,accounts,readJson,json}) {
  const expected=typeof secret==='string'&&secret.length>=32?Buffer.from(secret):null;
  return async function phoneHandoff(path,request,response) {
    if (!expected) return json(response,404,{message:'Phone handoff is unavailable.'});
    if (request.method!=='POST') return json(response,405,{message:'Use POST.'});
    const supplied=Buffer.from(request.headers['x-swagat-phone-key']??'');
    if (supplied.length!==expected.length||!timingSafeEqual(supplied,expected)) {
      return json(response,403,{message:'Phone service authentication required.'});
    }
    if (!['/phone-handoff/cases','/phone-handoff/status'].includes(path)) {
      return json(response,404,{message:'Phone handoff route unavailable.'});
    }
    const body=await readJson(request);
    if (typeof body.callId!=='string'||!(/^[a-zA-Z0-9_-]{1,128}$/).test(body.callId)) {
      return json(response,400,{message:'Invalid phone call reference.'});
    }
    // Keep the provider's call reference out of the staff queue.
    const callId='phone:'+createHash('sha256').update(body.callId).digest('hex');
    if (path==='/phone-handoff/status') {
      if (typeof body.caseId!=='string'||!(/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i).test(body.caseId)) {
        return json(response,400,{message:'Invalid case reference.'});
      }
      const {rows:[record]}=await pool.query(
        'SELECT status FROM swagat_escalations WHERE case_id=$1 AND call_id=$2',[body.caseId,callId],
      );
      return record?json(response,200,record):json(response,404,{message:'Case unavailable.'});
    }
    const {priority}=body;
    if (!['ROUTINE','EMERGENCY'].includes(priority)) {
      return json(response,400,{message:'Choose a supported phone handoff priority.'});
    }
    await accounts.limit('phone-handoff:create',120);
    const summary=priority==='EMERGENCY'?'Phone caller requested urgent staff assistance.':'Phone caller requested staff assistance.';
    const record=await transaction(pool,async db=>{
      await db.query('SELECT pg_advisory_xact_lock(hashtextextended($1,821019))',[callId]);
      const {rows:[existing]}=await db.query(
        'SELECT case_id AS "caseId",status,priority FROM swagat_escalations WHERE call_id=$1 ORDER BY requested_at DESC LIMIT 1 FOR UPDATE',[callId],
      );
      if (existing&&existing.status!=='RESOLVED') {
        if (existing.priority!=='EMERGENCY'&&priority==='EMERGENCY') {
          await db.query('UPDATE swagat_escalations SET priority=$2,summary=$3 WHERE case_id=$1',[existing.caseId,priority,summary]);
        }
        return {caseId:existing.caseId,status:existing.status};
      }
      if (existing&&(priority!=='EMERGENCY'||existing.priority==='EMERGENCY')) {
        return {caseId:existing.caseId,status:existing.status};
      }
      const {rows:[created]}=await db.query(
        'INSERT INTO swagat_escalations (case_id,summary,priority,call_id,status,requested_at) VALUES ($1,$2,$3,$4,\'OPEN\',now()) RETURNING case_id AS "caseId",status',
        [randomUUID(),summary,priority,callId],
      );
      return created;
    });
    return json(response,200,record);
  };
}
