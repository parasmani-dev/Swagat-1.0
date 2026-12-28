import {createHash,randomBytes,randomUUID,scrypt as scryptCallback,timingSafeEqual} from 'node:crypto';
import {promisify} from 'node:util';
import {readFile} from 'node:fs/promises';
import {isDemoEmail} from './demo-account-definitions.mjs';
const scrypt=promisify(scryptCallback);
const hash=value=>createHash('sha256').update(value).digest('hex');
const equal=(a,b)=>timingSafeEqual(Buffer.from(hash(a)),Buffer.from(hash(b)));
const roleSet=new Set(['patient','supervisor','triage']);
export class AccountError extends Error{constructor(status,code,message){super(message);this.status=status;this.code=code;}}
const fail=(status,code,message)=>{throw new AccountError(status,code,message);};
const normalizeEmail=value=>typeof value==='string'?value.trim().toLowerCase():'';
function identity(body,allowSixDigitDemoPasswords=false){const email=normalizeEmail(body.email);if(!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)||email.length>254)fail(400,'INVALID_INPUT','Enter a valid email address.');const demo=allowSixDigitDemoPasswords&&typeof body.password==='string'&&/^\d{6}$/.test(body.password);if(!demo&&(typeof body.password!=='string'||body.password.length<12||body.password.length>128))fail(400,'INVALID_INPUT',allowSixDigitDemoPasswords?'Use six digits for the local demo, or a password between 12 and 128 characters.':'Use a password between 12 and 128 characters.');return email;}
function displayName(value){if(typeof value!=='string'||!value.trim()||value.length>120)fail(400,'INVALID_INPUT','Enter a name of up to 120 characters.');return value.trim();}
export async function passwordHash(password){const salt=randomBytes(16).toString('hex');const key=await scrypt(password,salt,64,{N:32768,r:8,p:1,maxmem:64*1024*1024});return ['scrypt',salt,key.toString('hex')].join('$');}
export async function passwordMatches(password,encoded){const [type,salt,hex]=encoded.split('$');if(type!=='scrypt'||!salt||!hex)return false;const key=await scrypt(password,salt,64,{N:32768,r:8,p:1,maxmem:64*1024*1024});const expected=Buffer.from(hex,'hex');return key.length===expected.length&&timingSafeEqual(key,expected);}
const user=row=>({id:row.account_id,name:row.name,email:row.email,role:row.role,patientId:row.patient_id??null,staffId:row.staff_id??null});
export function createAccountStore(pool,{setupCode='',sessionSeconds=3600,clock=()=>Date.now(),allowSixDigitDemoPasswords=false,demoAccountsEnabled=false}={}){
 let dummyHash;
 async function migrate(){const db=await pool.connect();try{await db.query('BEGIN');await db.query('SELECT pg_advisory_xact_lock(821016)');await db.query(await readFile(new URL('./016-accounts.sql',import.meta.url),'utf8'));await db.query('COMMIT');}catch(error){await db.query('ROLLBACK');throw error;}finally{db.release();}dummyHash=await passwordHash(randomBytes(24).toString('base64url'));}
 async function limit(key,maximum=10){
  const window=Math.floor(clock()/60000),digest=hash(key),db=await pool.connect();let count;
  try{await db.query('BEGIN');await db.query('SELECT pg_advisory_xact_lock(hashtextextended($1,821018))',[digest]);await db.query(`INSERT INTO swagat_auth_limits(limit_key,window_start) VALUES($1,$2) ON CONFLICT(limit_key,window_start) DO UPDATE SET attempts=swagat_auth_limits.attempts+1`,[digest,window]);count=(await db.query('SELECT COALESCE(sum(attempts),0)::int AS count FROM swagat_auth_limits WHERE limit_key=$1 AND window_start >= $2',[digest,window-14])).rows[0].count;await db.query('COMMIT');}catch(error){await db.query('ROLLBACK');throw error;}finally{db.release();}
  // Bound cleanup work per request, including throttled requests. Skip rows
  // another instance is pruning and retain every bucket in the active window.
  await pool.query(`WITH expired AS (
    SELECT limit_key,window_start FROM swagat_auth_limits WHERE window_start < $1
    ORDER BY window_start LIMIT 500 FOR UPDATE SKIP LOCKED
  ) DELETE FROM swagat_auth_limits a USING expired e
    WHERE a.limit_key=e.limit_key AND a.window_start=e.window_start`,[window-14]);
  if(count>maximum)fail(429,'RATE_LIMITED','Too many attempts. Try again later.');
 }
 async function makeSession(db,account){const token=randomBytes(32).toString('base64url'),csrfToken=randomBytes(24).toString('base64url');await db.query('INSERT INTO swagat_account_sessions(token_hash,account_id,csrf_token,expires_at) VALUES($1,$2,$3,now()+$4*interval \'1 second\')',[hash(token),account.account_id,csrfToken,sessionSeconds]);return {token,csrfToken,user:user(account)};}
 async function context(token){if(typeof token!=='string'||token.length>256)return null;const {rows:[row]}=await pool.query(`SELECT a.*,s.csrf_token FROM swagat_account_sessions s JOIN swagat_accounts a USING(account_id) LEFT JOIN swagat_staff f ON f.staff_id=a.staff_id WHERE s.token_hash=$1 AND s.expires_at>now() AND a.enabled AND (NOT a.is_demo OR $2) AND (a.role='patient' OR f.enabled)`,[hash(token),demoAccountsEnabled||allowSixDigitDemoPasswords]);return row?{token,csrfToken:row.csrf_token,user:user(row)}:null;}
 async function authenticate(token,required){const session=await context(token);if(!session)return null;const u=session.user;if(required!==u.role&&!(required==='staff'&&['supervisor','triage'].includes(u.role)))return null;return {id:u.role==='patient'?u.patientId:u.staffId,role:u.role};}
 async function register(body,role,ip){if(!roleSet.has(role))fail(400,'INVALID_ROLE','Choose a valid account type.');const email=identity(body,allowSixDigitDemoPasswords),name=displayName(body.name);await limit('register:'+ip,10);const encoded=await passwordHash(body.password);const db=await pool.connect();try{
  await db.query('BEGIN');await db.query('SELECT pg_advisory_xact_lock(821017)');
  let invite=null;
  if(body.invitation){if(typeof body.invitation!=='string'||body.invitation.length>128)fail(403,'INVITE_REQUIRED','A valid invitation is required.');invite=(await db.query('SELECT * FROM swagat_account_invites WHERE token_hash=$1 AND consumed_at IS NULL AND expires_at>now() FOR UPDATE',[hash(body.invitation)])).rows[0];if(!invite||invite.role!==role||invite.email!==email)fail(403,'INVITE_REQUIRED','The invitation is invalid, expired, or for a different email.');}
  if(role==='supervisor'&&!invite){const count=(await db.query("SELECT count(*)::int AS n FROM swagat_accounts WHERE role='supervisor' AND (NOT is_demo OR $1)",[demoAccountsEnabled||allowSixDigitDemoPasswords])).rows[0].n;if(count||setupCode.length<32||typeof body.setupCode!=='string'||!equal(body.setupCode,setupCode))fail(403,'INVITE_REQUIRED','Use the first-supervisor setup code or a supervisor invitation.');}
  if(role==='triage'&&!invite)fail(403,'INVITE_REQUIRED','Nurse accounts require a supervisor invitation.');
  let patientId=invite?.patient_id??null,staffId=invite?.staff_id??null;
  if(role==='patient'&&!patientId){
   if(typeof body.mobile!=='string'||!/^\+[1-9][0-9]{7,14}$/.test(body.mobile))fail(400,'INVALID_INPUT','Enter a phone number with country code.');
   if(typeof body.dateOfBirth!=='string'||!/^\d{4}-\d{2}-\d{2}$/.test(body.dateOfBirth)||!Number.isFinite(Date.parse(body.dateOfBirth))||new Date(body.dateOfBirth).toISOString().slice(0,10)!==body.dateOfBirth||body.dateOfBirth>'9999'||Date.parse(body.dateOfBirth)>Date.now()||body.dateOfBirth<'1900-01-01')fail(400,'INVALID_INPUT','Enter a valid date of birth.');
   const gender=body.gender;
   if(!['female','male','other','undisclosed'].includes(gender))fail(400,'INVALID_INPUT','Select a sex / gender option.');
   patientId=(await db.query('INSERT INTO swagat_patients(name,mobile,date_of_birth,gender) VALUES($1,$2,$3,$4) RETURNING patient_id',[name,body.mobile,body.dateOfBirth,gender])).rows[0].patient_id;
  }
  if(role==='supervisor'){staffId='SUP-'+randomUUID();await db.query("INSERT INTO swagat_staff(staff_id,role,token_hash,coverage_departments) VALUES($1,'supervisor',$2,'{}')",[staffId,hash(randomBytes(32))]);}
  if(role==='triage'){const member=(await db.query("SELECT 1 FROM swagat_staff WHERE staff_id=$1 AND role='triage' AND enabled",[staffId])).rowCount;if(!member)fail(403,'INVITE_REQUIRED','This nurse assignment is not available.');}
  const account=(await db.query('INSERT INTO swagat_accounts(account_id,email,name,password_hash,role,patient_id,staff_id) VALUES($1,$2,$3,$4,$5,$6,$7) RETURNING *',[randomUUID(),email,name,encoded,role,patientId,staffId])).rows[0];
  if(invite)await db.query('UPDATE swagat_account_invites SET consumed_at=now() WHERE token_hash=$1',[invite.token_hash]);
  const session=await makeSession(db,account);await db.query("INSERT INTO swagat_account_audit(account_id,event) VALUES($1,'registered')",[account.account_id]);await db.query('COMMIT');return session;
 }catch(error){await db.query('ROLLBACK');if(error.code==='23505')fail(409,'ACCOUNT_EXISTS','An account or patient record already exists. Sign in or contact reception for an invitation.');throw error;}finally{db.release();}}
 async function login(body,ip){const email=identity(body,allowSixDigitDemoPasswords||(demoAccountsEnabled&&isDemoEmail(normalizeEmail(body.email))));if(!roleSet.has(body.role))fail(400,'INVALID_ROLE','Choose a valid account type.');await limit('login-ip:'+ip,40);await limit('login:'+email+':'+ip,8);const row=(await pool.query('SELECT * FROM swagat_accounts WHERE email=$1 AND role=$2',[email,body.role])).rows[0];const matches=await passwordMatches(body.password,row?.password_hash??dummyHash);if(!matches||!row?.enabled||(row.is_demo&&!demoAccountsEnabled&&!allowSixDigitDemoPasswords))fail(401,'INVALID_LOGIN','Email or password is incorrect.');if(row.staff_id&&!(await pool.query('SELECT 1 FROM swagat_staff WHERE staff_id=$1 AND enabled',[row.staff_id])).rowCount)fail(401,'INVALID_LOGIN','Email or password is incorrect.');const db=await pool.connect();try{await db.query('BEGIN');const session=await makeSession(db,row);await db.query("INSERT INTO swagat_account_audit(account_id,event) VALUES($1,'login')",[row.account_id]);await db.query('COMMIT');return session;}catch(error){await db.query('ROLLBACK');throw error;}finally{db.release();}}
 async function logout(token){await pool.query('DELETE FROM swagat_account_sessions WHERE token_hash=$1',[hash(token)]);}
 async function invite(actor,body){if(actor?.role!=='supervisor')fail(403,'FORBIDDEN','Supervisor access required.');const email=normalizeEmail(body.email);if(!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)||email.length>254||!roleSet.has(body.role))fail(400,'INVALID_INPUT','Enter a valid role and email.');if(body.role==='patient'&&(!/^\d+$/.test(body.patientId??'')||!(await pool.query('SELECT 1 FROM swagat_patients WHERE patient_id=$1',[body.patientId])).rowCount))fail(400,'INVALID_INPUT','Choose an existing patient ID.');if(body.role==='triage'&&!(await pool.query("SELECT 1 FROM swagat_staff WHERE staff_id=$1 AND role='triage' AND enabled",[body.staffId??''])).rowCount)fail(400,'INVALID_INPUT','Choose an enabled nurse from the hospital dataset.');const token=randomBytes(32).toString('base64url');await pool.query('INSERT INTO swagat_account_invites(token_hash,email,role,patient_id,staff_id,created_by) VALUES($1,$2,$3,$4,$5,$6)',[hash(token),email,body.role,body.role==='patient'?body.patientId:null,body.role==='triage'?body.staffId:null,actor.id]);return {invitation:token,role:body.role,email,expiresIn:86400};}
 async function config(){return {mode:'accounts',passwordMinLength:allowSixDigitDemoPasswords?6:12,sixDigitDemoPasswords:allowSixDigitDemoPasswords,demoAccountsEnabled,loginPasswordMinLength:demoAccountsEnabled||allowSixDigitDemoPasswords?6:12,firstSupervisorSetupAvailable:setupCode.length>=32&&!(await pool.query("SELECT 1 FROM swagat_accounts WHERE role='supervisor' AND (NOT is_demo OR $1) LIMIT 1",[demoAccountsEnabled||allowSixDigitDemoPasswords])).rowCount};}
 return {migrate,register,login,logout,context,authenticate,invite,config,limit};
}
