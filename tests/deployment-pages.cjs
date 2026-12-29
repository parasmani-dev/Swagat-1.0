const {chromium}=require('@playwright/test');
const assert=require('node:assert/strict');
const path=require('node:path');
const fs=require('node:fs/promises');

(async()=>{
 const {startFrontend}=await import('../apps/web/frontend-server.mjs');
 const runtime=await startFrontend({env:{PORT:'0',HOST:'127.0.0.1'}});
 const origin='http://127.0.0.1:'+runtime.server.address().port;
 let browser;
 try{
  browser=await chromium.launch({headless:true,...(process.platform==='win32'?{channel:'msedge'}:{})});
  const context=await browser.newContext({reducedMotion:'reduce'});
  const page=await context.newPage();const errors=[],external=[],sockets=[],brokenAssets=[];
  page.on('pageerror',error=>errors.push(error.message));
  page.on('websocket',socket=>sockets.push(socket.url()));
  page.on('request',request=>{if(!request.url().startsWith(origin)&&!request.url().startsWith('data:'))external.push(request.url());});
  page.on('response',response=>{if(response.status()>=400&&/\.(?:js|css|woff2|png|svg)(?:\?|$)/.test(response.url()))brokenAssets.push(response.url());});
  await context.addInitScript(()=>{window.microphoneRequests=0;window.cspViolations=[];addEventListener('securitypolicyviolation',event=>window.cspViolations.push(event.violatedDirective));if(navigator.mediaDevices)navigator.mediaDevices.getUserMedia=()=>{window.microphoneRequests++;throw Error('Microphone is disabled in the frontend preview.');};});
  const routes=['/','/workspaces.html','/patient','/pin','/reception','/hospital','/nurse','/calling','/browser-call.html','/index.html'];
  const links=new Set();let combinations=0;
  for(const route of routes){
   const response=await page.goto(origin+route);assert.equal(response.status(),200,route);
   await page.evaluate(()=>document.fonts.ready);
   assert(await page.locator('h1').count(),route+' needs a heading');
   await page.waitForTimeout(50);
   if(!['/','/workspaces.html','/calling','/browser-call.html'].includes(route))await page.getByText('You’re viewing the deployment-ready frontend. Patient and staff services are not connected yet. Phone and browser calling are placeholders.',{exact:true}).waitFor();
   for(const theme of ['light','dark']){
    await page.evaluate(theme=>{localStorage.setItem('swagat.theme',theme);document.documentElement.classList.toggle('dark',theme==='dark');},theme);
    for(const width of [1440,834,390]){
     await page.setViewportSize({width,height:900});await page.evaluate(()=>scrollTo(0,0));
     assert(!await page.evaluate(()=>document.documentElement.scrollWidth>innerWidth+1),`${route} ${theme} ${width} overflow`);
     assert.equal(await page.locator('a[href^="tel:"]').count(),0,'Phone calling must remain a placeholder');combinations++;
    }
   }
   for(const href of await page.locator('a[href]').evaluateAll(nodes=>nodes.map(node=>node.getAttribute('href'))))if(href.startsWith('/')&&!href.startsWith('//'))links.add(href.split('#')[0]);
   assert.equal(await page.evaluate(()=>window.microphoneRequests),0);assert.deepEqual(await page.evaluate(()=>window.cspViolations),[]);
  }
  for(const link of links){const response=await context.request.get(origin+link);assert.equal(response.status(),200,'Broken local link: '+link);}
  await page.goto(origin+'/patient#browser-calling');
  const frame=page.frameLocator('iframe[title="Swagat browser voice receptionist"]');
  await frame.getByText('Browser calling is not connected yet.',{exact:false}).waitFor();assert(await frame.locator('#start').isDisabled());assert(await frame.locator('#stop').isDisabled());
  assert.equal(await frame.locator('body').evaluate(()=>window.microphoneRequests),0);
  await page.goto(origin+'/patient');assert(await page.locator('#submit').isDisabled());
  await page.goto(origin+'/reception');assert(await page.locator('#connect').isDisabled());
  await page.setViewportSize({width:390,height:844});await page.locator('.ds-menu').click();assert(await page.locator('.ds-shell').evaluate(el=>el.classList.contains('nav-open')));await page.locator('.ds-close').click();
  await page.goto(origin+'/nurse');assert(await page.locator('#nurse-connect').isDisabled());
  assert.equal((await page.goto(origin+'/missing-page')).status(),404);await page.getByRole('heading',{name:'Let’s find your next step.'}).waitFor();
  await fs.mkdir(path.resolve(__dirname,'../.local'),{recursive:true});
  await page.goto(origin+'/');await page.setViewportSize({width:1440,height:1000});await page.screenshot({path:path.resolve(__dirname,'../.local/deployment-home.png'),fullPage:true});
  await page.goto(origin+'/patient#browser-calling');await page.screenshot({path:path.resolve(__dirname,'../.local/deployment-patient.png'),fullPage:true});
  assert.deepEqual(errors,[]);assert.deepEqual(external,[]);assert.deepEqual(sockets,[]);assert.deepEqual(brokenAssets,[]);
  console.log(JSON.stringify({pages:routes.length,themeViewportCombinations:combinations,localLinks:links.size,phone:'visible but inactive',browserCalling:'disabled placeholder',externalRequests:external.length,websockets:sockets.length,pageErrors:errors,brokenAssets},null,2));
 }finally{await browser?.close();await runtime.stop();}
})().catch(error=>{console.error(error);process.exitCode=1;});
