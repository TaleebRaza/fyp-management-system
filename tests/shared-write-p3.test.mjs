import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import vm from 'node:vm';
import ts from 'typescript';

const source = readFileSync(new URL('../lib/transaction.ts', import.meta.url), 'utf8');
const code = ts.transpileModule(source, {
  compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, esModuleInterop: true },
}).outputText;
const tick = () => new Promise(resolve => setImmediate(resolve));
const gate = () => { let release; const promise = new Promise(resolve => { release = resolve; }); return { promise, release }; };

function load(width, { enabled = false, timings = [], startSession } = {}) {
  const exports = {};
  vm.runInNewContext(code, {
    exports, process: { env: { FYP_SHARED_WRITE_CONCURRENCY: width } }, performance,
    require(name) {
      if (name === './testTimings') return { testTimingsEnabled: enabled, recordTestTiming: (kind, ms) => timings.push({ kind, ms }) };
      assert.equal(name, 'mongoose');
      return { startSession: startSession ?? (async () => ({ withTransaction: async run => run(), endSession: async () => {} })) };
    },
  });
  return exports;
}

for (const value of [undefined, '1', '0', '3', 'invalid']) {
  test(`one-slot fallback for ${String(value)}`, async () => {
    const { withSharedWriteTransaction } = load(value);
    const hold = gate();
    const entered = [];
    const jobs = [0, 1].map(i => withSharedWriteTransaction(async () => { entered.push(i); await hold.promise; return i; }));
    try { await tick(); assert.deepEqual(entered, [0]); }
    finally { hold.release(); await Promise.all(jobs); }
    assert.deepEqual(entered, [0, 1]);
  });
}

test('two slots admit FIFO, do not jump waiting jobs, and release on rejection', async () => {
  const { withSharedWriteTransaction } = load('2');
  const holds = Array.from({ length: 4 }, gate);
  const entered = [];
  const error = new Error('rollback');
  const run = i => withSharedWriteTransaction(async () => { entered.push(i); await holds[i].promise; if (i === 1) throw error; return i; });
  const first = run(0), second = run(1), third = run(2);
  const rejected = assert.rejects(second, err => err === error);
  let fourth;
  try {
    await tick(); assert.deepEqual(entered, [0, 1]);
    holds[1].release(); await rejected;
    fourth = run(3); await tick(); assert.deepEqual(entered, [0, 1, 2]);
    holds[2].release(); assert.equal(await third, 2);
    await tick(); assert.deepEqual(entered, [0, 1, 2, 3]);
  } finally {
    holds.forEach(h => h.release());
    await Promise.all([first, rejected, third, fourth]);
  }
  assert.equal(await withSharedWriteTransaction(async () => 'recovered'), 'recovered');
});

test('two-slot mode still caps active plus queued transactions at 256', async () => {
  const { withSharedWriteTransaction } = load('2');
  const hold = gate();
  let active = 0, peak = 0;
  const jobs = Array.from({ length: 256 }, (_, i) => withSharedWriteTransaction(async () => {
    peak = Math.max(peak, ++active);
    try { await hold.promise; return i; } finally { active--; }
  }));
  try {
    await assert.rejects(withSharedWriteTransaction(async () => {}), err => err.statusCode === 503);
    await tick(); assert.equal(peak, 2);
  } finally { hold.release(); await Promise.all(jobs); }
  assert.equal(peak, 2);
});

test('telemetry counts callback retries from driver and invite collisions, not separate transactions', async () => {
  const timings = [];
  let calls = 0;
  const collision = Object.assign(new Error('duplicate invite'), { code: 11000, keyPattern: { inviteCode: 1 } });
  const transient = new Error('transient');
  const { withSharedWriteTransaction } = load('2', {
    enabled: true, timings,
    startSession: async () => ({
      async withTransaction(run) { try { return await run(); } catch (error) { if (error !== transient) throw error; return run(); } },
      async endSession() {},
    }),
  });
  assert.equal(await withSharedWriteTransaction(async () => {
    if (++calls === 1) throw transient;
    if (calls === 2) throw collision;
    return 'saved';
  }), 'saved');
  assert.equal(await withSharedWriteTransaction(async () => 'again'), 'again');
  assert.equal(calls, 3);
  assert.equal(timings.filter(t => t.kind === 'transactionRetry').length, 2);
  assert.equal(timings.filter(t => t.kind === 'transaction').length, 2);
  assert.equal(timings.filter(t => t.kind === 'sharedWriteWait').length, 2);
});
