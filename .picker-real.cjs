const {chromium}=require('playwright');
const {expect}=require('@playwright/test');
const {PDFDocument}=require('pdf-lib');
(async()=>{
 const browser=await chromium.launch({channel:'chrome',headless:true});
 const admin=await browser.newPage(); const context=await browser.newContext({viewport:{width:390,height:844}});const student=await context.newPage();
 let original;
 try{
 await admin.goto('http://localhost:3101');
 await admin.locator('#login-roll-no').waitFor();
 if(!await admin.locator('#login-password').count())await admin.getByRole('button',{name:'Supervisor / Admin',exact:true}).click();
 await admin.locator('#login-roll-no').fill('A26-0001');await admin.locator('#login-password').fill('Local-only-2026!');await admin.locator('form button[type=submit]').click();
 await admin.getByRole('button',{name:'Portal status',exact:false}).click({timeout:60000});
 original=await(await admin.request.get('http://localhost:3101/api/admin/portal-status')).json();
 if(!original.enabled){const r=await admin.request.patch('http://localhost:3101/api/admin/portal-status',{data:{studentPasswordlessLoginEnabled:true,expectedVersion:original.version}});if(!r.ok())throw new Error(await r.text());}
 await student.goto('http://localhost:3101');
 await expect(student.locator('#login-password')).toHaveCount(0);
 await student.locator('#login-roll-no').fill('F26-0003');await student.locator('form button[type=submit]').click();
 await student.getByRole('button',{name:'My Project',exact:true}).first().click({timeout:60000});
 const pdf=await PDFDocument.create();pdf.addPage().drawText('Local mobile picker regression PDF');const bytes=Buffer.from(await pdf.save());
 const picker=await student.locator('input[type=file]').elementHandle();
 let entered, release;
 await student.route('**/api/auth/session',async route=>{
 if(route.request().method()==='POST'){const response=await route.fetch();entered?.();await new Promise(r=>{release=r});await route.fulfill({response});}else await route.continue();
 });
 const updating=new Promise(r=>{entered=r});await student.evaluate(()=>document.dispatchEvent(new Event('visibilitychange')));await updating;
 if(!await picker.evaluate(n=>n.isConnected))throw new Error('Picker detached');
 await picker.setInputFiles({name:'local-mobile-regression.pdf',mimeType:'application/pdf',buffer:bytes});release();
 await expect(student.getByText('Selected: local-mobile-regression.pdf',{exact:false})).toBeVisible();
 await student.unroute('**/api/auth/session');
 const responsePromise=student.waitForResponse(r=>r.url().includes('/api/dashboard/student')&&r.request().method()==='POST',{timeout:60000});
 await student.getByRole('button',{name:'Submit for review'}).click();
 const response=await responsePromise;if(!response.ok())throw new Error('Submit failed: '+await response.text());
 const state=await(await student.request.get('http://localhost:3101/api/dashboard/student')).json();
 if(!state.project?.pdfUrl)throw new Error('Saved PDF missing');
 const {S3Client,GetObjectCommand}=require('@aws-sdk/client-s3');
 const s3=new S3Client({endpoint:'http://127.0.0.1:9000',region:'us-east-1',forcePathStyle:true,credentials:{accessKeyId:'fyp-local',secretAccessKey:'fyp-local-secret'}});
 const saved=await s3.send(new GetObjectCommand({Bucket:'fyp-local',Key:state.project.pdfUrl}));
 const data=Buffer.from(await saved.Body.transformToByteArray());if(!data.equals(bytes))throw new Error('Saved bytes mismatch');s3.destroy();
 console.log('PASS: real local signed PUT, final submission and stored PDF bytes verified after picker-return session update');
 }finally{
 if(original){const latest=await(await admin.request.get('http://localhost:3101/api/admin/portal-status')).json();if(latest.enabled!==original.enabled)await admin.request.patch('http://localhost:3101/api/admin/portal-status',{data:{studentPasswordlessLoginEnabled:original.enabled,expectedVersion:latest.version}});}
 await browser.close();
 }
})().catch(e=>{console.error(e.message);process.exit(1)});
