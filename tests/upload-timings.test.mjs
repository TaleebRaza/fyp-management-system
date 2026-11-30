import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { readFileSync } from 'node:fs';
import { createServer, request } from 'node:http';
import { EventEmitter } from 'node:events';
import test from 'node:test';
import vm from 'node:vm';
import ts from 'typescript';

const require = createRequire(import.meta.url);

function load(file, dependencies = {}, globals = {}) {
  const source = readFileSync(new URL(`../lib/${file}.ts`, import.meta.url), 'utf8');
  const compiled = ts.transpileModule(source, {
    compilerOptions: { module: ts.ModuleKind.CommonJS, esModuleInterop: true },
  }).outputText;
  const exports = {};
  vm.runInNewContext(compiled, {
    exports, process: { env: { FYP_TEST_TIMINGS: '1' } }, performance, console,
    require: (name) => Object.hasOwn(dependencies, name) ? dependencies[name] : require(name),
    ...globals,
  });
  return exports;
}

const timings = load('testTimings');

test('shared writes measure queue wait separately from transaction work and preserve results/errors', async () => {
  let now = 0;
  const clock = { now: () => now };
  let releaseFirst;
  let enteredFirst;
  const firstEntered = new Promise(resolve => { enteredFirst = resolve; });
  const firstGate = new Promise(resolve => { releaseFirst = resolve; });
  const failure = new Error('test failure');
  const transaction = load('transaction', {
    './testTimings': timings,
    mongoose: { startSession: async () => ({ withTransaction: async callback => callback(), endSession: async () => {} }) },
  }, { performance: clock });
  const firstMetrics = timings.createTestTimings();
  const secondMetrics = timings.createTestTimings();
  const first = timings.testTimings.run(firstMetrics, () => transaction.withSharedWriteTransaction(async () => {
    enteredFirst();
    await firstGate;
    now += 20;
    return 'saved';
  }));
  await firstEntered;
  now = 5;
  const second = timings.testTimings.run(secondMetrics, () => transaction.withSharedWriteTransaction(async () => {
    now += 10;
    throw failure;
  }));
  const rejected = assert.rejects(second, error => error === failure);
  now = 30;
  releaseFirst();
  assert.equal(await first, 'saved');
  await rejected;
  assert.equal(firstMetrics.sharedWriteWait.count, 1);
  assert.equal(firstMetrics.sharedWriteWait.ms, 0);
  assert.equal(firstMetrics.transaction.count, 1);
  assert.equal(firstMetrics.transaction.ms, 50);
  assert.equal(secondMetrics.sharedWriteWait.count, 1);
  assert.equal(secondMetrics.sharedWriteWait.ms, 45);
  assert.equal(secondMetrics.transaction.count, 1);
  assert.equal(secondMetrics.transaction.ms, 10);
});

test('R2 sends count failures and actual SDK calls, but obtaining a client for signing counts nothing', async () => {
  let now = 0;
  class S3Client {
    async send(command) {
      now += command.elapsed;
      if (command.fail) throw new Error('failed');
      return 'ok';
    }
  }
  const storage = load('s3-client', { './testTimings': timings, '@aws-sdk/client-s3': { S3Client } }, {
    performance: { now: () => now },
    process: { env: { FYP_TEST_TIMINGS: '1', STORAGE_S3_ENDPOINT: 'http://127.0.0.1', R2_ACCESS_KEY_ID: 'test', R2_SECRET_ACCESS_KEY: 'test', R2_BUCKET_NAME: 'test' } },
  });
  const metrics = timings.createTestTimings();
  await timings.testTimings.run(metrics, async () => {
    const client = storage.getS3Client();
    assert.equal(metrics.storage.count, 0);
    for (const [commandName, elapsed] of [['HeadObjectCommand', 5], ['GetObjectCommand', 7], ['CopyObjectCommand', 11]]) {
      const command = { constructor: { name: commandName }, elapsed };
      assert.equal(await client.send(command), 'ok');
    }
    await assert.rejects(client.send({ constructor: { name: 'DeleteObjectCommand' }, elapsed: 13, fail: true }));
    await client.send({ constructor: { name: 'UnknownCommand' }, elapsed: 3 });
  });
  assert.equal(metrics.storage.count, 5);
  assert.equal(metrics.storage.ms, 39);
  assert.equal(metrics.storageHead.ms, 5);
  assert.equal(metrics.storageGet.ms, 7);
  assert.equal(metrics.storageCopy.ms, 11);
  assert.equal(metrics.storageDelete.ms, 13);
});

test('voice and Viva routes emit request-scoped timing logs without query strings', async () => {
  const logs = [];
  const { registerTestTimings } = load('registerTestTimings', { './testTimings': timings }, {
    console: { info: line => logs.push(line) },
  });
  registerTestTimings();
  const server = createServer(async (req, res) => {
    await Promise.resolve();
    timings.recordTestTiming('sharedWriteWait', req.url.startsWith('/api/voice/upload') ? 7 : 13);
    res.end('ok');
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  try {
    await Promise.all(['/api/voice/upload?secret=not-for-logs', '/api/dashboard/supervisor/broadcast', '/api/dashboard/supervisor/viva?scope=active'].map(path => new Promise((resolve, reject) => {
      request({ hostname: '127.0.0.1', port: server.address().port, path, method: 'POST' }, res => {
        res.resume();
        res.on('end', resolve);
        res.on('error', reject);
      }).on('error', reject).end();
    })));
    assert.equal(logs.length, 3);
    const records = logs.map(line => JSON.parse(line.replace('fyp_test_timing ', '')));
    assert.ok(records.every(row => row.method === 'POST' && row.status === 200 && row.outcome === 'finished'));
    assert.ok(records.some(row => row.route === '/api/dashboard/supervisor/viva'));
    assert.equal(records.find(row => row.route === '/api/voice/upload').sharedWriteWait.ms, 7);
    assert.equal(records.find(row => row.route === '/api/dashboard/supervisor/broadcast').sharedWriteWait.ms, 13);
    assert.ok(logs.every(line => !line.includes('not-for-logs')));
  } finally {
    await new Promise(resolve => server.close(resolve));
  }
});

test('disabled timing does not read the clock or instrument the storage client', async () => {
  const disabled = load('testTimings', {}, { process: { env: {} } });
  const clock = { now: () => { throw new Error('timing should be disabled'); } };
  const transaction = load('transaction', {
    './testTimings': disabled,
    mongoose: { startSession: async () => ({ withTransaction: async callback => callback(), endSession: async () => {} }) },
  }, { performance: clock });
  const metrics = disabled.createTestTimings();
  assert.equal(await disabled.testTimings.run(metrics, () => transaction.withSharedWriteTransaction(async () => 'saved')), 'saved');
  assert.ok(Object.values(metrics).every(metric => metric.count === 0 && metric.ms === 0));
  class S3Client {
    middlewareStack = { add: () => { throw new Error('middleware should not be installed'); } };
  }
  load('s3-client', { './testTimings': disabled, '@aws-sdk/client-s3': { S3Client } });
});

test('aborted requests emit once with an explicit outcome instead of a false success', () => {
  const logs = [];
  let onStart;
  const { registerTestTimings } = load('registerTestTimings', {
    './testTimings': timings,
    'node:diagnostics_channel': { subscribe: (_name, listener) => { onStart = listener; } },
  }, { console: { info: line => logs.push(line) } });
  registerTestTimings();
  const response = Object.assign(new EventEmitter(), { statusCode: 200, writableFinished: false, headersSent: false });
  timings.testTimings.run(timings.createTestTimings(), () => {
    onStart({ request: { url: '/api/dashboard/supervisor/viva?scope=history', method: 'GET' }, response });
    response.emit('close');
    response.emit('finish');
  });
  assert.equal(logs.length, 1);
  const row = JSON.parse(logs[0].replace('fyp_test_timing ', ''));
  assert.equal(row.outcome, 'aborted');
  assert.equal(row.status, null);
  assert.equal(row.route, '/api/dashboard/supervisor/viva');
});

test('Viva transaction metrics include callback retries and preserve the result', async () => {
  let now = 0;
  let ended = false;
  const api = load('vivaPersistence', {
    './testTimings': timings,
    '../models/VivaAuditEvent': {},
    mongoose: { startSession: async () => ({
      withTransaction: async fn => { await fn(); await fn(); },
      endSession: async () => { ended = true; now += 3; },
    }) },
  }, { performance: { now: () => now } });
  const metrics = timings.createTestTimings();
  const result = await timings.testTimings.run(metrics, () => api.withVivaTransaction(async () => { now += 5; return 'saved'; }));
  assert.equal(result, 'saved');
  assert.ok(ended);
  assert.equal(metrics.vivaTransaction.count, 1);
  assert.equal(metrics.vivaTransaction.ms, 13);
  assert.equal(metrics.vivaTransactionRetry.count, 1);
});
