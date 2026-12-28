from pathlib import Path
p=Path('tests/mobile-session-picker.browser.mjs');s=p.read_text(encoding='utf-8-sig').replace('let pending, release, requests=0;','let pending, release;').replace('requests++; pending?.();','pending?.();')
s=s.replace("  console.log('PASS: same input remains connected during and after two session updates; selected PDF and text retained');", """  console.log('PASS: same input remains connected during and after two session updates; selected PDF and text retained');
  session.studentLoginStatus='unavailable';
  const unavailable=new Promise(r=>{pending=r});
  await page.evaluate(()=>document.dispatchEvent(new Event('visibilitychange')));
  await unavailable;release();await page.waitForTimeout(200);
  assert.equal(await input.evaluate(node=>node.isConnected),true);
  session.studentLoginStatus='revoked';
  const revoked=new Promise(r=>{pending=r});
  await page.evaluate(()=>document.dispatchEvent(new Event('visibilitychange')));
  await revoked;release();
  await page.waitForFunction(()=>!document.querySelector('input[type=file]'));
  assert.equal(await input.evaluate(node=>node.isConnected),false);
  console.log('PASS: transient policy unavailability retains input; revoked temporary access removes it');""")
p.write_bytes(s.encode('utf-8'))
