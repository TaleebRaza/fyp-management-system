import assert from 'node:assert/strict';
import { chromium } from 'playwright';
const base = process.env.MOBILE_TEST_URL || 'http://localhost:3100';
assert.ok(['localhost','127.0.0.1'].includes(new URL(base).hostname));
const browser = await chromium.launch({ channel: 'chrome', headless: true });
// Bound delayed-route failures so a regression cannot leave a browser running forever.
const timeout = setTimeout(() => { void browser.close(); }, 120_000);
try {
 const page = await browser.newPage({viewport:{width:390,height:844}});
 let pending, release;
 const session={user:{id:'mobile-test-student',role:'student',name:'Dummy Student',rollNo:'F26-0001'},expires:new Date(Date.now()+3600000).toISOString(),authMethod:'student-rollno',studentLoginStatus:'active'};
 await page.route('**/api/**', async route=>{
  const path=new URL(route.request().url()).pathname;
  if(path==='/api/auth/session') {
   if(route.request().method()==='POST') {pending?.(); await new Promise(r=>{release=r});}
   return route.fulfill({json:session});
  }
  if(path==='/api/auth/csrf')return route.fulfill({json:{csrfToken:'test'}});
  if(path==='/api/portal-status')return route.fulfill({json:{paused:false,passwordChangesPaused:false,profileUpdatesPaused:false,studentPasswordlessLoginEnabled:true}});
  if(path==='/api/dashboard/student')return route.fulfill({json:{student:{_id:session.user.id,name:'Dummy Student',rollNo:'F26-0001',program:'BSCS',batch:'Fall 2026',supervisorId:'supervisor',status:'Pending'},supervisor:{_id:'supervisor',name:'Dummy Supervisor'},project:{_id:'dummy-project',members:[],stage:'PROPOSAL',status:'Pending',domains:[],version:0},projectSubmissionsOpen:true}});
  return route.fulfill({json:{}});
 });
 await page.goto(base);
 await page.getByRole('button',{name:'My Project',exact:true}).first().click({timeout:60000});
 const input=await page.locator('input[type=file]').elementHandle();
 await page.getByPlaceholder('Enter project title').fill('Unsaved picker title');
 const started=new Promise(r=>{pending=r});
 await page.evaluate(()=>document.dispatchEvent(new Event('visibilitychange')));
 await started;
 await page.waitForTimeout(150);
 const connected=await input.evaluate(node=>node.isConnected);
 if(process.env.EXPECT_BUG==='1') {
  assert.equal(connected,false,'Expected old implementation to remove input');
  console.log('REPRODUCED: visibility session update detached the file input before picker returned');
  release();
 } else {
  assert.equal(connected,true,'Session update detached the pending native picker input');
  await input.setInputFiles({name:'dummy.pdf',mimeType:'application/pdf',buffer:Buffer.from('%PDF-1.4\nDummy\n%%EOF')});
  release();
  await page.getByText('Selected: dummy.pdf',{exact:false}).waitFor();
  assert.equal(await input.evaluate(node=>node.isConnected),true);
  assert.equal(await page.getByPlaceholder('Enter project title').inputValue(),'Unsaved picker title');
  const second=new Promise(r=>{pending=r});
  await page.evaluate(()=>document.dispatchEvent(new Event('visibilitychange')));
  await second;
  assert.equal(await input.evaluate(node=>node.isConnected),true);
  release();
  await page.waitForTimeout(200);
  assert.equal(await input.evaluate(node=>node.files[0].name),'dummy.pdf');
  console.log('PASS: same input remains connected during and after two session updates; selected PDF and text retained');
  // A new identity must create a new dashboard instead of inheriting the previous input.
  session.user.id='another-mobile-student';
  const identityChange=new Promise(r=>{pending=r});
  await page.evaluate(()=>document.dispatchEvent(new Event('visibilitychange')));
  await identityChange;release();
  await page.waitForFunction(node=>!node.isConnected,input);
  await page.getByRole('button',{name:'My Project',exact:true}).first().click();
  const replacement=await page.locator('input[type=file]').elementHandle();
  assert.ok(replacement);
  console.log('PASS: changing identity removes the previous account file input');
  session.studentLoginStatus='unavailable';
  const unavailable=new Promise(r=>{pending=r});
  await page.evaluate(()=>document.dispatchEvent(new Event('visibilitychange')));
  await unavailable;release();await page.waitForTimeout(200);
  assert.equal(await replacement.evaluate(node=>node.isConnected),true);
  session.studentLoginStatus='revoked';
  const revoked=new Promise(r=>{pending=r});
  await page.evaluate(()=>document.dispatchEvent(new Event('visibilitychange')));
  await revoked;release();
  await page.waitForFunction(()=>!document.querySelector('input[type=file]'));
  assert.equal(await replacement.evaluate(node=>node.isConnected),false);
  console.log('PASS: transient policy unavailability retains input; revoked temporary access removes it');
 }
} finally { clearTimeout(timeout); await browser.close(); }
