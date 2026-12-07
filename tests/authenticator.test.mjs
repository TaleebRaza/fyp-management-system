import assert from 'node:assert/strict';
import test from 'node:test';
import { importTypeScriptModuleWithDependencies } from './support/importTypeScript.mjs';

test('authenticator codes match RFC 6238 and tolerate one adjacent time step', async () => {
  const { matchAuthenticatorStep, toBase32 } = await importTypeScriptModuleWithDependencies('lib/auth/authenticator.ts');
  const secret = Buffer.from('12345678901234567890');
  assert.equal(toBase32(secret), 'GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ');
  assert.equal(matchAuthenticatorStep(secret, '287082', 59_000), 1);
  assert.equal(matchAuthenticatorStep(secret, '287082', 60_000), 1);
  assert.equal(matchAuthenticatorStep(secret, '287082', 90_000), null);
  assert.equal(matchAuthenticatorStep(secret, '07081804', 1_111_111_109_000), null);
  assert.equal(matchAuthenticatorStep(secret, '081804', 1_111_111_109_000), 37_037_036);
});
