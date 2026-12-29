const {chromium}=require('@playwright/test');const {Pool}=require('pg');const {randomUUID}=require('node:crypto');const net=require('node:net');const assert=require('node:assert/strict');const path=require('node:path');
process.env.SWAGAT_HOSPITAL_DATASET='care';
(async()=>{
 if(!process.env.TEST_DATABASE_URL)throw Error('Set TEST_DATABASE_URL to a local test PostgreSQL database.');
 const admin=new Pool({connectionString:process.env.TEST_DATABASE_URL});const schema='browser_accounts_'+randomUUID().replaceAll('-','');await admin.query('CREATE SCHEMA '+schema);const pool=new Pool({connectionString:process.env.TEST_DATABASE_URL,options:'-c search_path='+schema});
 const reserve=net.createServer();await new Promise(resolve=>reserve.listen(0,'127.0.0.1',resolve));const port=reserve.address().port;await new Promise(resolve=>reserve.close(resolve));const origin='http://127.0.0.1:'+port,setupCode=randomUUID()+randomUUID();let app,browser;
 try{
  const {startApplication}=await import('../apps/web/application-server.mjs');app=await startApplication({pool,env:{PORT:String(port),HOST:'127.0.0.1',APP_ORIGIN:origin,ALLOW_INSECURE_LOCALHOST:'true',SUPERVISOR_SETUP_CODE:setupCode},clock:()=>Date.parse('2026-12-27T00:00:00Z')});
  browser=await chromium.launch({headless:true,...(process.platform==='win32'?{channel:'msedge'}:{})});const errors=[];const observe=p=>p.on('pageerror',e=>errors.push(e.message));
  const supervisorContext=await browser.newContext({reducedMotion:'reduce',viewport:{width:1440,height:1000}}),supervisor=await supervisorContext.newPage();observe(supervisor);await supervisor.goto(origin+'/reception');await supervisor.getByRole('button',{name:'Create an account',exact:true}).click();await supervisor.getByLabel('Full name',{exact:true}).fill('Demo Supervisor');await supervisor.getByLabel('Email',{exact:true}).fill('supervisor@example.test');await supervisor.getByLabel('Password',{exact:true}).fill('Demo Secure Password 42!');await supervisor.getByLabel('First-supervisor setup code').fill(setupCode);await supervisor.getByRole('button',{name:'Create account',exact:true}).click();await supervisor.locator('#auth').waitFor({state:'hidden'});await supervisor.locator('#metrics').getByText('3162',{exact:true}).waitFor();
  const patientContext=await browser.newContext({reducedMotion:'reduce',viewport:{width:1440,height:1000}}),patient=await patientContext.newPage();observe(patient);patient.on('dialog',dialog=>dialog.accept());await patient.goto(origin+'/patient');await patient.getByRole('button',{name:'Create an account',exact:true}).click();await patient.getByLabel('Full name',{exact:true}).fill('New Patient');await patient.getByLabel('Phone with country code').fill('+12025559891');await patient.getByLabel('Date of birth').fill('1996-02-03');await patient.getByLabel('Sex / gender').selectOption('undisclosed');await patient.getByRole('button',{name:'Create account',exact:true}).click();await patient.getByRole('heading',{name:'Set your new password'}).waitFor();const patientId=await patient.evaluate(()=>window.swagatAccountUser.patientId);await patient.getByLabel('Current password').fill('123456');await patient.getByLabel('New password').fill('Demo Secure Password 42!');await patient.getByRole('button',{name:'Set new password'}).click();await patient.locator('#auth-card').waitFor({state:'hidden'});await patient.locator('.ds-sidebar a[href="#book-consultation"]').click();await patient.locator('#booking-department option:not([disabled])').first().waitFor({state:'attached'});await patient.locator('#booking-department').selectOption(await patient.locator('#booking-department option:not([disabled])').first().getAttribute('value'));await patient.locator('#booking-doctor option:not([disabled])').first().waitFor({state:'attached'});await patient.locator('#booking-doctor').selectOption(await patient.locator('#booking-doctor option:not([disabled])').first().getAttribute('value'));await patient.locator('#find-slots').click();await patient.locator('.booking-date').first().click();await patient.locator('#booking-slots .slot').first().click();await patient.locator('#confirm-booking').click();await patient.getByText('Appointment confirmed. You can view it below.',{exact:true}).waitFor();await patient.locator('.ds-sidebar a[href="#appointment-list"]').click();await patient.locator('#appointment-list article').first().waitFor();await patient.reload();await patient.locator('#auth-card').waitFor({state:'hidden'});await patient.locator('#appointment-list article').first().waitFor();

  const original=await patient.evaluate(()=>fetch('/patient-api/appointments').then(r=>r.json()).then(rows=>rows.find(row=>row.kind==='CONSULTATION'&&row.status==='CONFIRMED')));
  const appointmentCard=patient.locator('[data-appointment-id="'+original.appointmentId+'"]');
  await appointmentCard.getByRole('button',{name:'Reschedule appointment',exact:true}).click();
  const slotChoice=appointmentCard.getByLabel('New appointment time',{exact:true});
  await slotChoice.locator('option').nth(1).waitFor({state:'attached'});
  const newSlot=await slotChoice.locator('option').nth(1).getAttribute('value');await slotChoice.selectOption(newSlot);
  await appointmentCard.getByRole('button',{name:'Keep current appointment'}).click();
  assert(await appointmentCard.locator('.reschedule-panel').isHidden());
  assert.equal(await patient.evaluate(id=>fetch('/patient-api/appointments/'+id).then(r=>r.json()).then(row=>row.slotId),original.appointmentId),original.slotId);
  await appointmentCard.getByRole('button',{name:'Reschedule appointment',exact:true}).click();await slotChoice.selectOption(newSlot);
  await appointmentCard.getByRole('button',{name:'Confirm new time'}).click();
  await patient.getByText('Appointment rescheduled. Your original appointment reference is unchanged.',{exact:true}).waitFor();
  await patient.reload();await patient.locator('#auth-card').waitFor({state:'hidden'});await patient.locator('[data-appointment-id="'+original.appointmentId+'"]').waitFor();
  assert.equal(await patient.evaluate(id=>fetch('/patient-api/appointments/'+id).then(r=>r.json()).then(row=>row.slotId),original.appointmentId),newSlot);
  const currentCard=patient.locator('[data-appointment-id="'+original.appointmentId+'"]');await currentCard.getByRole('button',{name:'Reschedule appointment',exact:true}).click();
  const currentChoice=currentCard.getByLabel('New appointment time',{exact:true});await currentChoice.locator('option').nth(1).waitFor({state:'attached'});await currentChoice.selectOption(await currentChoice.locator('option').nth(1).getAttribute('value'));
  await patient.route('**/patient-api/appointments/*/reschedule',route=>route.fulfill({status:409,contentType:'application/json',body:JSON.stringify({message:'That slot has just been reserved.'})}),{times:1});
  await currentCard.getByRole('button',{name:'Confirm new time'}).click();await currentCard.getByRole('alert').filter({hasText:'That slot has just been reserved.'}).waitFor();
  assert.equal(await patient.evaluate(id=>fetch('/patient-api/appointments/'+id).then(r=>r.json()).then(row=>row.slotId),original.appointmentId),newSlot);
  await currentCard.getByRole('button',{name:'Keep current appointment'}).click();
  await patient.route('**/patient-api/slots?doctorId=*',route=>route.fulfill({status:200,contentType:'application/json',body:'[]'}),{times:1});
  await currentCard.getByRole('button',{name:'Reschedule appointment',exact:true}).click();
  await currentCard.getByText('No alternative times are available for this doctor. Your current appointment is unchanged.',{exact:true}).waitFor();
  await currentCard.getByRole('button',{name:'Keep current appointment'}).click();

  const hospital=await supervisor.evaluate(()=>fetch('/v1/staff/hospital').then(r=>r.json()));await supervisor.getByRole('button',{name:'Account access',exact:true}).click();const inviteForm=supervisor.locator('#account-invitation');await inviteForm.locator('[name=role]').selectOption('triage');await inviteForm.locator('[name=email]').fill('nurse@example.test');await inviteForm.locator('[name=target]').fill(hospital.nurses[0].staffId);await inviteForm.getByRole('button',{name:'Create private invitation'}).click();await supervisor.locator('#invitation-result').waitFor({state:'visible'});const url=await supervisor.locator('#invitation-result input').inputValue();
  const nurseContext=await browser.newContext({reducedMotion:'reduce',viewport:{width:1440,height:1000}}),nurse=await nurseContext.newPage();observe(nurse);await nurse.goto(url);await nurse.getByLabel('Full name',{exact:true}).fill('Demo Nurse');await nurse.getByLabel('Email',{exact:true}).fill('nurse@example.test');await nurse.getByLabel('Password',{exact:true}).fill('Demo Secure Password 42!');await nurse.getByRole('button',{name:'Create account',exact:true}).click();await nurse.locator('#queue-status').getByText('No requests assigned to your account.',{exact:true}).waitFor();
  await patient.locator('.ds-sidebar a[href="#patient-details"]').click();
  await patient.locator('#patient-details h2').waitFor();
  assert.match(await patient.locator('#patient-details dl.profile-grid').innerText(),/New Patient/);
  await patient.locator('.ds-sidebar a[href="#patient-directory"]').click();await patient.locator('#patient-directory summary').first().click();
  await supervisor.locator('[data-view=nursing]').click();
  assert((await supervisor.locator('#events .recent-booking').count())<=3);
  await supervisor.locator('#events .recent-booking').first().waitFor();
  const latestReservations=supervisor.waitForResponse(response=>response.url().endsWith('/v1/staff/hospital'));
  await supervisor.locator('[data-view=reservations]').click();
  await latestReservations;
  await supervisor.locator('#reservation-list summary').first().click();
  assert.match(await supervisor.locator('#reservation-list').innerText(),/New Patient/);
  await supervisor.locator('[data-view=schedule]').click();
  await supervisor.locator('#roster summary').first().click();
  await supervisor.locator('#roster details[open] tbody tr').first().waitFor();
  for(const [page,own,identity] of [[supervisor,'/reception','supervisor@example.test'],[patient,'/patient',patientId],[nurse,'/nurse','nurse@example.test']]){
   for(const other of ['/patient','/reception','/nurse'].filter(path=>path!==own)){
    await page.goto(origin+'/workspaces.html#workspaces');await page.locator('#workspaces a[href="'+other+'"]').click();
    await page.getByRole('button',{name:'Sign in',exact:true}).waitFor();assert.equal(new URL(page.url()).pathname,other);
    assert.equal(await page.evaluate(()=>fetch('/auth/me').then(r=>r.status)),401);
    assert.equal(await page.evaluate(()=>fetch('/v1/staff/hospital').then(r=>r.status)),401);
    await page.goto(origin+own);await page.getByLabel(own==='/patient'?'Patient ID':'Email',{exact:true}).fill(identity);
    await page.getByLabel('Password',{exact:true}).fill('Demo Secure Password 42!');await page.getByRole('button',{name:'Sign in',exact:true}).click();
    await page.locator(own==='/patient'?'#auth-card':own==='/reception'?'#auth':'#nurse-auth').waitFor({state:'hidden'});
   }
  }
  await supervisor.locator('[data-view=reservations]').click();
  let continueSession;
  const holdSession=new Promise(resolve=>{continueSession=resolve;});
  await supervisor.route('**/auth/me',async route=>{await holdSession;await route.continue();},{times:1});
  const checkingSession=supervisor.waitForRequest(request=>new URL(request.url()).pathname==='/auth/me');
  try{
    await supervisor.reload({waitUntil:'domcontentloaded'});
    await checkingSession;
    assert(await supervisor.locator('#auth').isHidden());
    assert.equal(await supervisor.locator('.account-form').count(),0);
    assert.equal(await supervisor.locator('.view:visible').count(),0);
  } finally {continueSession();}
  await supervisor.locator('html:not(.session-pending)').waitFor({state:'attached'});
  assert.equal(await supervisor.locator('.view:visible').count(),1);
  assert(await supervisor.locator('#reservations').isVisible());
  await pool.query("INSERT INTO swagat_escalations(case_id,call_id,priority,summary,status) VALUES('browser-test-case','browser-test-call','EMERGENCY','Browser test handoff','OPEN')");
  await supervisor.locator('.handoff-alert strong').getByText(/New triage request/).waitFor();
  await supervisor.locator('[data-view=calls]').click();
  await supervisor.locator('[data-nurse-for="browser-test-case"]').selectOption(hospital.nurses[0].staffId);
  const assignment = supervisor.waitForResponse(r=>r.url().endsWith('/browser-test-case/assign'));
  await supervisor.locator('[data-assign-case="browser-test-case"]').click();
  const assigned=await assignment;
  assert.equal(assigned.status(),200,await assigned.text());
  await nurse.locator('.handoff-alert strong').getByText(/New nurse assignment/).waitFor();
  const accept=nurse.getByRole('button',{name:'Accept request'});
  const originalButton=await accept.elementHandle();
  const refreshed=nurse.waitForResponse(r=>r.url().endsWith('/v1/escalations')&&r.request().method()==='GET');
  await nurse.locator('#refresh').click();
  await refreshed;
  await nurse.locator('#refresh:enabled').waitFor();
  assert(await originalButton.evaluate(button=>button.isConnected),'Polling replaced the accept button');
  const acceptance=nurse.waitForResponse(r=>r.url().endsWith('/browser-test-case')&&r.request().method()==='PATCH');
  await accept.click();
  assert.equal((await acceptance).status(),200);
  await nurse.getByText('Request accepted.',{exact:true}).waitFor();
  await nurse.getByRole('button',{name:'Mark resolved'}).waitFor();
  await nurse.locator('.handoff-alert').waitFor({state:'hidden'});
  let checks=0;for(const p of [supervisor,patient,nurse])for(const width of [1440,834,390]){await p.setViewportSize({width,height:900});assert(!await p.evaluate(()=>document.documentElement.scrollWidth>innerWidth+1),`${p.url()} overflow at ${width}`);checks++;}
  await patient.setViewportSize({width:1440,height:1000});await patient.locator('.ds-sidebar .ds-sign-out').click();
  await patient.waitForURL(origin+'/workspaces.html#workspaces');
  assert.equal(await patient.evaluate(()=>fetch('/auth/me').then(response=>response.status)),401);
  await patient.locator('#workspaces a[href="/patient"]').click();
  await patient.getByLabel('Patient ID').fill(patientId);await patient.getByLabel('Password',{exact:true}).fill('Demo Secure Password 42!');await patient.getByRole('button',{name:'Sign in',exact:true}).click();await patient.locator('#auth-card').waitFor({state:'hidden'});
  await supervisor.setViewportSize({width:1440,height:1000});await supervisor.screenshot({path:path.resolve(__dirname,'../.local/accounts-supervisor.png'),fullPage:true});await patient.screenshot({path:path.resolve(__dirname,'../.local/accounts-patient.png'),fullPage:true});
  assert.equal(await nurse.locator('.ds-brand').getAttribute('href'),'/workspaces.html');
  await nurse.setViewportSize({width:1440,height:1000});
  await nurse.locator('.ds-switch-account').click();
  await nurse.waitForURL(origin+'/workspaces.html#workspaces');
  assert.equal((await nurse.evaluate(()=>fetch('/auth/me').then(response=>response.status))),200);
  await nurse.locator('#workspaces a[href="/reception"]').click();
  await nurse.getByRole('heading',{name:'Switch workspaces?'}).waitFor();
  assert.equal((await nurse.evaluate(()=>fetch('/auth/me').then(response=>response.status))),200);
  await nurse.getByRole('link',{name:'Return to current workspace'}).click();
  await nurse.waitForURL(origin+'/nurse');
  await nurse.locator('.ds-switch-account').click();
  await nurse.waitForURL(origin+'/workspaces.html#workspaces');
  await nurse.locator('#workspaces a[href="/reception"]').click();
  await nurse.getByRole('button',{name:'Sign out and continue'}).click();
  await nurse.getByRole('button',{name:'Sign in',exact:true}).waitFor();
  assert.equal(new URL(nurse.url()).pathname,'/reception');
  assert.equal((await nurse.evaluate(()=>fetch('/auth/me').then(response=>response.status))),401);
  assert.deepEqual(errors,[]);console.log(JSON.stringify({supervisor:'registered and loaded the Care dataset',patient:'registered, booked, rescheduled, tested keep-current/conflict/empty states, restored session and signed in again',nurse:'registered from supervisor invitation',responsiveChecks:checks,pageErrors:errors},null,2));
 }finally{await browser?.close();await app?.stop();await pool.end();await admin.query('DROP SCHEMA '+schema+' CASCADE');await admin.end();}
})().catch(error=>{console.error(error);process.exitCode=1;});
