const {chromium}=require('@playwright/test');const {Pool}=require('pg');const {randomUUID}=require('node:crypto');const net=require('node:net');const assert=require('node:assert/strict');
process.env.SWAGAT_HOSPITAL_DATASET='care';
(async()=>{
 if(!process.env.TEST_DATABASE_URL)throw Error('Set TEST_DATABASE_URL to a test PostgreSQL database.');
 const admin=new Pool({connectionString:process.env.TEST_DATABASE_URL}),schema='demo_browser_'+randomUUID().replaceAll('-','');await admin.query('CREATE SCHEMA '+schema);const pool=new Pool({connectionString:process.env.TEST_DATABASE_URL,options:'-c search_path='+schema});
 const reserve=net.createServer();await new Promise(r=>reserve.listen(0,'127.0.0.1',r));const port=reserve.address().port;await new Promise(r=>reserve.close(r));const origin='http://127.0.0.1:'+port;let app,browser;
 try{
  const {startApplication}=await import('../apps/web/application-server.mjs');const {DEMO_ACCOUNTS,DEMO_PASSWORD}=await import('../apps/api/persistence/demo-account-definitions.mjs');
  app=await startApplication({pool,env:{PORT:String(port),HOST:'127.0.0.1',APP_ORIGIN:origin,ALLOW_INSECURE_LOCALHOST:'true',SWAGAT_DEMO_ACCOUNTS:'true',SWAGAT_DEMO_CLOCK:'2026-12-27T00:00:00Z',NODE_ENV:'production'}});
  browser=await chromium.launch({headless:true,...(process.platform==='win32'?{channel:'msedge'}:{})});const errors=[];let responsiveChecks=0;
  for(const target of DEMO_ACCOUNTS){
   const context=await browser.newContext({reducedMotion:'reduce'}),page=await context.newPage();page.on('pageerror',e=>errors.push(e.message));
   await page.goto(origin+({supervisor:'/reception',triage:'/nurse',patient:'/patient'}[target.role]));
   assert.equal(await page.locator('#shared-demo-banner').count(),0);await page.getByLabel('Password',{exact:true}).waitFor();assert.equal(await page.getByLabel('Password',{exact:true}).getAttribute('minlength'),'6');
   await page.getByRole('button',{name:'Create an account',exact:true}).click();if(target.role==='patient')assert.equal(await page.getByLabel('Email',{exact:true}).count(),0);else assert.equal(await page.getByLabel('Password',{exact:true}).getAttribute('minlength'),'12');await page.getByRole('button',{name:'Already registered? Sign in',exact:true}).click();
   await page.getByLabel(target.role==='patient'?'Patient ID':'Email',{exact:true}).fill(target.role==='patient'?target.patientId:target.email);await page.getByLabel('Password',{exact:true}).fill(DEMO_PASSWORD);
   const responsePromise=page.waitForResponse(r=>r.url().endsWith('/auth/login')&&r.request().method()==='POST');await page.getByRole('button',{name:'Sign in',exact:true}).click();const response=await responsePromise;assert.equal(response.status(),200);assert.equal((await response.json()).user.role,target.role);await page.waitForFunction(()=>!!window.swagatAccountUser);
   if(target.role==='supervisor')await page.locator('#metrics').getByText('3162',{exact:true}).waitFor();
   if(target.role==='patient')await page.locator('#auth-card').waitFor({state:'hidden'});
   if(target.role!=='patient'||target.patientId==='200001')for(const width of [390,834,1440]){await page.setViewportSize({width,height:900});assert(!await page.evaluate(()=>document.documentElement.scrollWidth>innerWidth+1),target.email+' overflow at '+width);responsiveChecks++;}
   await page.evaluate(()=>fetch('/auth/logout',{method:'POST',headers:{'content-type':'application/json','x-csrf-token':window.swagatCsrf},body:'{}'}));await context.close();
  }
  assert.deepEqual(errors,[]);console.log(JSON.stringify({sharedDemoLogins:7,responsiveChecks,pageErrors:errors}));
 }finally{await browser?.close();await app?.stop();await pool.end();await admin.query('DROP SCHEMA '+schema+' CASCADE');await admin.end();}
})().catch(e=>{console.error(e);process.exitCode=1;});
