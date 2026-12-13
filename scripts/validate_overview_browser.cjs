// Run against the dashboard dev server. Set DASHBOARD_BROWSER_MODULE_ROOT when
// dependencies are installed in an isolated checkout, and BROWSER_CHANNEL=chrome
// to use installed Chrome instead of Playwright's browser download.
const {createRequire}=require('node:module');
const path=require('node:path');
const requireBrowser=createRequire(path.resolve(process.env.DASHBOARD_BROWSER_MODULE_ROOT||'dashboard','package.json'));
const{chromium}=requireBrowser('@playwright/test');
const assert=require('node:assert/strict');
(async()=>{
 const browser=await chromium.launch({headless:true,...(process.env.BROWSER_CHANNEL?{channel:process.env.BROWSER_CHANNEL}:{})});
 try {
  const page=await browser.newPage({viewport:{width:1600,height:1000}}),errors=[];
  page.on('pageerror',e=>errors.push(e.message));
  let failActivity=false,retryAnalytics=false,attempts=0;
  const series=Array.from({length:13},(_,i)=>({date:`2026-12-${String(i+1).padStart(2,'0')}`,pins:49,alerts:4,al:1,wrong_plan:24,less_visit:1,over_visit:1}));
  const daily_scope=series.map(d=>({...d,region:'R8',dealer:'BTB1',checkin:d.pins,miss:d.alerts}));
  await page.route('**/api/**',async route=>{
   const url=route.request().url();
   if(url.includes('/analytics')){attempts++;if(retryAnalytics&&attempts===1)return route.abort('failed');return route.fulfill({json:{schema_version:2,series,daily_scope,wrong_plan_available:true}})}
   if(url.includes('/activity')&&failActivity)return route.fulfill({status:503,json:{detail:'Temporary feed outage'}});
   return route.fulfill({json:url.includes('/mode')?{preview:false,auth_required:false}:url.includes('/workspace')?{now:'2026-12-13T12:00:00',online:true,roster:[],groups:[],controllers:[],settings:{},counts:{}}:{rows:[],total:0}});
  });
  await page.goto((process.env.DASHBOARD_TEST_URL||'http://127.0.0.1:5187')+'/#overview');
  await page.waitForSelector('.perf-card');
  assert.equal(await page.locator('.perf-card').count(),6);
  assert.equal(await page.locator('.perf-table-scroll').count(),0);
  assert.equal(await page.getByText('Overall Mix · Pie Chart').count(),0);
  assert.equal(await page.locator('.chart-legend span').count(),6);
  for(const card of await page.locator('.perf-card').all())assert.deepEqual(await card.locator('.pie-legend-row span').allTextContents(),['R1','R2','R3','R4','R5','R6','R7','R8']);
  assert.equal(await page.locator('.overview-trend-values svg circle').count(),78);
  assert.ok((await page.locator('.overview-trend-values svg circle').first().boundingBox())?.width>0);
  await page.getByRole('group',{name:'Line chart period'}).getByRole('button',{name:'Weekly'}).click();
  assert.equal(await page.locator('.overview-trend-values svg circle').count(),12);
  await page.getByRole('group',{name:'Line chart period'}).getByRole('button',{name:'Monthly'}).click();
  assert.equal(await page.locator('.overview-trend-values svg circle').count(),6);
  assert.ok((await page.locator('.overview-trend-values svg').textContent()).includes('637'));
  failActivity=true;retryAnalytics=true;attempts=0;
  await page.reload();
  await page.getByText(/Activity feed · Temporary feed outage/).waitFor();
  assert.equal((await page.locator('.perf-card').first().locator('.perf-total').textContent()).trim(),'637');
  assert.equal(attempts,2);
  assert.deepEqual(errors,[]);
  console.log('OVERVIEW_BROWSER_OK: six metrics, visible values, R1–R8, weekly/monthly, retry and partial failure.');
 }finally{await browser.close()}
})().catch(error=>{console.error(error);process.exitCode=1});
