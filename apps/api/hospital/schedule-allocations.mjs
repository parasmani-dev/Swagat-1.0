import { createHash } from 'node:crypto';
import { hospitalFixture as fixture } from './synthetic-fixtures.mjs';
import { parseCsv, toCsv } from './care-dataset.mjs';
import { transaction } from './synthetic-adapter.mjs';

const hash=value=>createHash('sha256').update(JSON.stringify(value)).digest('hex');
export function createScheduleAllocations(pool,reject){
  const canonical=new Map((fixture.sourceRows??[]).map(row=>[row.slot_id,row]));
  async function snapshot(db=pool){
    const {rows:allocations}=await db.query('SELECT slot_id,allocation_status,allocated_patient_id,allocation_version FROM swagat_slots ORDER BY slot_id');
    const {rows:appointments}=await db.query("SELECT appointment_id,patient_id,slot_id,status FROM swagat_appointments WHERE status<>'CANCELLED' ORDER BY appointment_id");
    return {allocations,appointments};
  }
  async function patients(db=pool){return (await db.query('SELECT patient_id AS "patientId",name FROM swagat_patients ORDER BY patient_id')).rows;}
  function parse(csv){
    if(!canonical.size)reject(409,'CARE_DATASET_REQUIRED','CSV sync requires the Swagat Care dataset.');
    let rows;try{rows=parseCsv(csv);}catch(error){reject(400,'INVALID_CSV',error.message);}
    if(rows.length!==canonical.size||new Set(rows.map(r=>r.slot_id)).size!==rows.length)reject(400,'INCOMPLETE_ROSTER','Keep every canonical slot exactly once.');
    for(const row of rows){
      const source=canonical.get(row.slot_id);
      if(!source||Object.keys(source).some(key=>row[key]!==source[key]))reject(400,'ROSTER_CHANGED','Only booking_status and patient_id can change.');
      if(Object.keys(row).some(key=>!Object.hasOwn(source,key)&&!['booking_status','patient_id'].includes(key)))reject(400,'INVALID_CSV','Unknown allocation column.');
      if(typeof row.patient_id!=='string'||!['available','booked','blocked'].includes(row.booking_status)||(row.booking_status==='booked')!==!!row.patient_id)reject(400,'INVALID_ALLOCATION','Include booking_status and patient_id. Booked requires a patient ID; other statuses require it blank.');
    }
    return rows;
  }
  async function changes(db,rows,state){
    const known=new Set((await patients(db)).map(p=>p.patientId));const current=new Map(state.allocations.map(r=>[r.slot_id,r]));const changes=[];const byPatient=new Map();
    const slots=new Map([...fixture.slots,...fixture.diagnosticSlots].map(s=>[s.slotId,s]));
    for(const row of rows){
      if(row.patient_id&&!known.has(row.patient_id))reject(400,'PATIENT_UNKNOWN','Use a patient ID registered in this database.');
      if(row.patient_id){
        const start=Date.parse(row.start_iso),end=Date.parse(row.end_iso);const intervals=byPatient.get(row.patient_id)??[];
        if(intervals.some(i=>i.start<end&&i.end>start)||state.appointments.some(a=>{const s=slots.get(a.slot_id);return a.patient_id===row.patient_id&&s&&Date.parse(s.startsAt)<end&&Date.parse(s.endsAt)>start;}))reject(409,'PATIENT_OVERLAP','The patient already has an overlapping allocation or appointment.');
        intervals.push({start,end});byPatient.set(row.patient_id,intervals);
      }
      const old=current.get(row.slot_id);
      if(!old)reject(409,'SLOT_UNKNOWN','Restart the API with the new roster before syncing.');
      if(old.allocation_status!==row.booking_status||(old.allocated_patient_id??'')!==row.patient_id){
        if(state.appointments.some(a=>a.slot_id===row.slot_id))reject(409,'APP_RESERVATION','Use the app cancellation/replacement workflow for this slot.');
        changes.push(row);
      }
    }
    return changes;
  }
  async function recordChanges(db,proposed,actorId){
    for(const row of proposed)await db.query('UPDATE swagat_slots SET allocation_status=$2,allocated_patient_id=$3,allocation_version=allocation_version+1 WHERE slot_id=$1',[row.slot_id,row.booking_status,row.patient_id||null]);
    await db.query('INSERT INTO swagat_events(event_id,payload) VALUES(gen_random_uuid()::text,$1)',[{type:'schedule.synced',actorId,changedSlots:proposed.length,occurredAt:new Date().toISOString()}]);
  }
  async function sheetBaseline(sourceId,db=pool){
    const result=await db.query('SELECT revision,sheet_rows FROM swagat_google_schedule_baselines WHERE source_id=$1',[sourceId]);
    return result.rows[0]??null;
  }
  return {
    async googleSheetRevision(sourceId){
      return (await sheetBaseline(sourceId))?.revision??'0';
    },
    async syncGoogleSheetEdits({sourceId,expectedRevision,csv}){
      const rows=parse(csv);
      const latest=Object.fromEntries(rows.map(row=>[row.slot_id,[row.booking_status,row.patient_id]]));
      return transaction(pool,async db=>{
        await db.query('SELECT pg_advisory_xact_lock(821027)');
        const baseline=await sheetBaseline(sourceId,db);
        if((baseline?.revision??'0')!==expectedRevision)return {changedSlots:0,stale:true};
        if(!baseline){
          await db.query('INSERT INTO swagat_google_schedule_baselines(source_id,sheet_rows) VALUES($1,$2)',[sourceId,latest]);
          return {changedSlots:0,initialized:true};
        }
        const edited=new Set(rows.filter(row=>{
          const previous=baseline.sheet_rows[row.slot_id];
          return !previous||previous[0]!==row.booking_status||previous[1]!==row.patient_id;
        }).map(row=>row.slot_id));
        if(!edited.size)return {changedSlots:0};
        // Match the manual sync's lock order and validate against the live database.
        await db.query('SELECT slot_id FROM swagat_slots ORDER BY slot_id FOR UPDATE');
        const state=await snapshot(db);
        const existing=new Map(state.allocations.map(row=>[row.slot_id,row]));
        const merged=rows.map(row=>{
          if(edited.has(row.slot_id))return row;
          const saved=existing.get(row.slot_id);
          if(!saved)reject(409,'SLOT_UNKNOWN','A roster slot is missing.');
          return {...row,booking_status:saved.allocation_status,patient_id:saved.allocated_patient_id??''};
        });
        const proposed=await changes(db,merged,state);
        if(proposed.length)await recordChanges(db,proposed,'google-sheets-auto-sync');
        await db.query('UPDATE swagat_google_schedule_baselines SET revision=revision+1,sheet_rows=$2 WHERE source_id=$1',[sourceId,latest]);
        return {changedSlots:proposed.length};
      });
    },
    async hospitalOverview(){
      const state=await snapshot();const byId=new Map(state.allocations.map(r=>[r.slot_id,r]));const appById=new Map(state.appointments.map(r=>[r.slot_id,r]));
      const {rows:events}=await pool.query('SELECT sequence,payload FROM swagat_events ORDER BY sequence DESC LIMIT 50');
      const {rows:appointments}=await pool.query(`
        SELECT a.appointment_id AS "appointmentId", a.patient_id AS "patientId", a.slot_id AS "slotId", a.status,
          CASE WHEN l.scan_appointment_id=a.appointment_id THEN 'Scan'
               WHEN l.review_appointment_id=a.appointment_id THEN 'Review'
               ELSE 'Consultation' END AS kind,
          e.confirmation AS "bookedAt"
        FROM swagat_appointments a
        LEFT JOIN swagat_linked_bookings l ON a.appointment_id IN (l.scan_appointment_id,l.review_appointment_id)
        LEFT JOIN (
          SELECT payload->>'appointmentId' AS appointment_id, MIN(payload->>'occurredAt') AS confirmation
          FROM swagat_events WHERE payload->>'type'='appointment.confirmed'
          GROUP BY payload->>'appointmentId'
        ) e ON e.appointment_id=a.appointment_id
        ORDER BY e.confirmation DESC NULLS LAST, a.appointment_id LIMIT 50
      `);
      const bookings=appointments.map(appointment=>{
        const slot=canonical.get(appointment.slotId);
        return {...appointment, doctorId:slot?.doctor_id??null, doctorName:slot?.doctor_name??null,
          department:slot?.department_name??null, startsAt:slot?.start_iso??null};
      });
      const {rows:accounts}=await pool.query("SELECT staff_id,enabled FROM swagat_staff WHERE role='triage'");
      const nurses=fixture.staff.filter(member=>member.role==='triage').map(member=>({staffId:member.staffId,name:member.name,enabled:accounts.find(account=>account.staff_id===member.staffId)?.enabled===true,coverageDepartmentIds:member.coverageDepartmentIds??[],dutyStatus:'NOT_CONFIGURED'}));
      const slots=[...canonical.values()].map(r=>({...r,booking_status:byId.get(r.slot_id)?.allocation_status??'available',patient_id:byId.get(r.slot_id)?.allocated_patient_id??'',application_status:appById.get(r.slot_id)?.status??null}));
      return {hospital:fixture.hospital??{name:'Legacy test hospital',fictional:true},departments:fixture.departments,doctors:fixture.doctors,nurses,directory:fixture.directory??[],patients:await patients(),reservations:state.appointments,slots,bookings,events,storage:'postgresql',csv:toCsv(slots.map(({application_status:_status,...row})=>row))};
    },
    async validateSchedule({body}){
      const rows=parse(body.csv);const state=await snapshot();const proposed=await changes(pool,rows,state);
      return {valid:true,rows:rows.length,changedSlots:proposed.length,booked:rows.filter(r=>r.booking_status==='booked').length,validationToken:hash({rows,state})};
    },
    async syncSchedule({body,actor}){
      const rows=parse(body.csv);
      return transaction(pool,async db=>{
        await db.query('SELECT pg_advisory_xact_lock(821027)');
        // Lock canonical slots in the same order as booking before reading reservations.
        await db.query('SELECT slot_id FROM swagat_slots ORDER BY slot_id FOR UPDATE');
        const state=await snapshot(db);
        if(body.validationToken!==hash({rows,state}))reject(409,'VALIDATION_STALE','Availability changed. Validate again.');
        const proposed=await changes(db,rows,state);
        await recordChanges(db,proposed,actor.id);
        return {synced:true,changedSlots:proposed.length};
      });
    },
  };
}
