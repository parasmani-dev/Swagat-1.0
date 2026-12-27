const {createRequire}=require('node:module');const path=require('node:path');const assert=require('node:assert/strict');
const {chromium}=require('@playwright/test');const origin='http://127.0.0.1:4211';
(async()=>{const browser=await chromium.launch({headless:true,channel:'msedge'});const context=await browser.newContext({reducedMotion:'reduce'});const page=await context.newPage();const errors=[];page.on('pageerror',e=>errors.push(e.message));
await page.goto(origin+'/reception');await page.locator('#token').fill('mock-supervisor');await page.locator('#connect').click();await page.locator('#auth').waitFor({state:'hidden'});await page.locator('#metrics .metric').first().waitFor();
for(const mode of ['dark','light']){const dark=mode==='dark';const current=await page.locator('html').evaluate(e=>e.classList.contains('dark'));if(current!==dark)await page.locator('.ds-theme').click();assert.equal(await page.locator('html').evaluate(e=>e.classList.contains('dark')),dark);await page.reload();await page.locator('#auth').waitFor({state:'hidden'});assert.equal(await page.locator('html').evaluate(e=>e.classList.contains('dark')),dark);assert.equal(await page.locator('.ds-topbar').evaluate(e=>getComputedStyle(e).backgroundColor),dark?'rgb(17, 17, 17)':'rgb(255, 255, 255)');await page.setViewportSize({width:1440,height:1000});await page.evaluate(()=>scrollTo(0,0));await page.screenshot({path:path.resolve(__dirname,'../.local/reception-'+mode+'.png'),fullPage:true});}
await page.locator('.ds-resize').focus();await page.keyboard.press('ArrowRight');assert.equal(await page.evaluate(()=>localStorage.getItem('swagat.sidebarWidth')),'272');await page.reload();assert.equal(await page.locator('.ds-sidebar').evaluate(e=>Math.round(e.getBoundingClientRect().width)),272);
let checks=0;
for(const route of ['/patient','/reception','/nurse','/workspaces.html']){
 await page.goto(origin+route);await page.evaluate(()=>document.fonts.ready);
 assert(await page.evaluate(()=>document.fonts.check('14px "Radio Canada Big"')));
 for(const mode of ['dark','light']){
  if(await page.locator('html').evaluate(e=>e.classList.contains('dark'))!==(mode==='dark'))await page.locator(route==='/workspaces.html'?'#welcome-theme':'.ds-theme').click();
  for(const width of [1440,834,390]){await page.setViewportSize({width,height:900});await page.evaluate(()=>scrollTo(0,0));assert(!await page.evaluate(()=>document.documentElement.scrollWidth>innerWidth+1),`${route} ${mode} ${width} overflow`);checks++;}
  if(route==='/patient')await page.screenshot({path:path.resolve(__dirname,'../.local/patient-auth-'+mode+'.png'),fullPage:true});
 }
 if(route!=='/workspaces.html'){
  await page.locator('.ds-menu').click();assert(await page.locator('.ds-shell').evaluate(e=>e.classList.contains('nav-open')));
  await page.locator('.ds-close').click();assert(!await page.locator('.ds-shell').evaluate(e=>e.classList.contains('nav-open')));
 }
}
await page.goto(origin+'/reception');await page.locator('#auth').waitFor({state:'hidden'});await page.setViewportSize({width:1440,height:1000});await page.locator('#sign-out').click();await page.locator('#auth').waitFor({state:'visible'});assert.equal(await page.evaluate(()=>sessionStorage.getItem('swagat1.supervisor')),null);
assert.deepEqual(errors,[]);console.log(JSON.stringify({themeViewportChecks:checks,themePersistence:'passed',sidebarResizePersistence:'passed',mobileNavigation:'passed',receptionLogout:'passed',pageErrors:errors},null,2));await browser.close();})().catch(e=>{console.error(e);process.exit(1);});
