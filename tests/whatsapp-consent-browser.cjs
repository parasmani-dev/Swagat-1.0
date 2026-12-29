const {chromium}=require('@playwright/test');
const {Pool}=require('pg');
const {randomUUID}=require('node:crypto');
const assert=require('node:assert/strict');
const net=require('node:net');
process.env.SWAGAT_HOSPITAL_DATASET='care';
(async()=>{
 if(!process.env.TEST_DATABASE_URL)throw Error('Set a disposable TEST_DATABASE_URL.');
 const admin=new Pool({connectionString:process.env.TEST_DATABASE_URL});
 const schema='wa_browser_'+randomUUID().replaceAll('-','');
 await admin.query('CREATE SCHEMA '+schema);
 const pool=new Pool({connectionString:process.env.TEST_DATABASE_URL,options:'-c search_path='+schema});
 let app,browser;
 try{
  const {startApplication}=await import('../apps/web/application-server.mjs');
  const reserve=net.createServer();await new Promise(resolve=>reserve.listen(0,'127.0.0.1',resolve));const port=reserve.address().port;await new Promise(resolve=>reserve.close(resolve));
  const origin='http://127.0.0.1:'+port;
  app=await startApplication({pool,env:{PORT:String(port),HOST:'127.0.0.1',APP_ORIGIN:origin,ALLOW_INSECURE_LOCALHOST:'true',SUPERVISOR_SETUP_CODE:randomUUID()+randomUUID()}});
  browser=await chromium.launch({headless:true,...(process.platform==='win32'?{channel:'msedge'}:{})});
  const page=await browser.newPage({viewport:{width:390,height:844}});
  const errors=[];page.on('pageerror',e=>errors.push(e.message));
  await page.goto(origin+'/patient');
  assert.equal(await page.locator('#patient-notifications').count(),0);
  await page.getByRole('button',{name:'Create an account',exact:true}).click();
  await page.getByLabel('Full name',{exact:true}).fill('Fictional Consent Tester');
  await page.getByLabel('Phone with country code').fill('+12025559869');
  await page.getByLabel('Date of birth').fill('1995-01-01');
  await page.getByLabel('Sex / gender').selectOption('undisclosed');
  await page.getByRole('button',{name:'Create account',exact:true}).click();
  await page.getByRole('heading',{name:'Set your new password'}).waitFor();
  assert.equal(await page.locator('#patient-notifications').count(),0);
  await page.getByLabel('Current password').fill('123456');
  await page.getByLabel('New password').fill('Private Consent Test Password 42!');
  await page.getByRole('button',{name:'Set new password'}).click();
  const panel=page.locator('#patient-notifications'),box=panel.getByRole('checkbox');
  await panel.getByText('WhatsApp updates are off.',{exact:true}).waitFor();
  await box.check();await panel.getByRole('button',{name:'Save notification preference'}).click();
  await panel.getByText('Saved. WhatsApp updates are enabled.',{exact:true}).waitFor();
  await page.reload();await panel.getByText('WhatsApp updates are enabled.',{exact:true}).waitFor();assert(await box.isChecked());
  await box.uncheck();await panel.getByRole('button',{name:'Save notification preference'}).click();
  await panel.getByText('Saved. WhatsApp updates are off.',{exact:true}).waitFor();
  await page.reload();await panel.getByText('WhatsApp updates are off.',{exact:true}).waitFor();assert(!await box.isChecked());
  assert.deepEqual(errors,[]);
  console.log('Consent browser test passed: verification gate, opt-in, opt-out, mobile rendering, reload persistence.');
 }finally{
  await browser?.close();await app?.stop();await pool.end();await admin.query('DROP SCHEMA '+schema+' CASCADE');await admin.end();
 }
})().catch(error=>{console.error(error.message);process.exitCode=1;});
