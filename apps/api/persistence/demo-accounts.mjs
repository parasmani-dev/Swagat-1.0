import {randomBytes,randomUUID,createHash} from 'node:crypto';
import {passwordHash,passwordMatches} from './accounts.mjs';
import {DEMO_ACCOUNTS,DEMO_PASSWORD} from './demo-account-definitions.mjs';

export async function provisionDemoAccounts(pool){
 const db=await pool.connect();
 try{
  await db.query('BEGIN');
  // Share the registration lock so concurrent instances cannot claim a target
  // record while another instance is creating its demo account.
  await db.query('SELECT pg_advisory_xact_lock(821017)');
  for(const target of DEMO_ACCOUNTS.filter(a=>a.patientId)){
   const {rows:[patient]}=await db.query('SELECT name FROM swagat_patients WHERE patient_id=$1',[target.patientId]);
   if(patient?.name!==target.name)throw Error('Demo accounts require the unmodified fictional Care patient records.');
  }
  const nurse=(await db.query("SELECT 1 FROM swagat_staff WHERE staff_id='NUR001' AND role='triage' AND enabled")).rowCount;
  if(!nurse)throw Error('Demo accounts require the enabled Care nurse NUR001.');
  for(const target of DEMO_ACCOUNTS){
   const {rows:[existing]}=await db.query('SELECT * FROM swagat_accounts WHERE email=$1 FOR UPDATE',[target.email]);
   if(existing){
    const same=existing.role===target.role && existing.patient_id===(target.patientId??null) && (target.role==='supervisor'?!!existing.staff_id:existing.staff_id===(target.staffId??null));
    if(!same || (!existing.is_demo && (existing.name!==target.name || !await passwordMatches(DEMO_PASSWORD,existing.password_hash))))throw Error('Demo account conflicts with an existing account: '+target.email);
    // Adopt the previously created local demo accounts only when their identity
    // and password match. Never reset existing passwords, status or assignments.
    if(!existing.is_demo)await db.query('UPDATE swagat_accounts SET is_demo=true WHERE account_id=$1',[existing.account_id]);
    continue;
   }
   let staffId=target.staffId??null;
   if(target.role==='supervisor'){
    staffId='DEMO-SUPERVISOR';
    await db.query("INSERT INTO swagat_staff(staff_id,role,token_hash,coverage_departments) VALUES($1,'supervisor',$2,'{}')",[staffId,createHash('sha256').update(randomBytes(32)).digest('hex')]);
   }
   const accountId=randomUUID();
   await db.query('INSERT INTO swagat_accounts(account_id,email,name,password_hash,role,patient_id,staff_id,is_demo) VALUES($1,$2,$3,$4,$5,$6,$7,true)',[accountId,target.email,target.name,await passwordHash(DEMO_PASSWORD),target.role,target.patientId??null,staffId]);
   await db.query("INSERT INTO swagat_account_audit(account_id,event) VALUES($1,'demo_provisioned')",[accountId]);
  }
  await db.query('COMMIT');
 }catch(error){await db.query('ROLLBACK');throw error;}finally{db.release();}
}
