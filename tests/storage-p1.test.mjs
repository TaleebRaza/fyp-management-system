import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import vm from 'node:vm';
import ts from 'typescript';

function load(file, dependencies = {}) {
  const source = readFileSync(new URL(`../lib/${file}.ts`, import.meta.url), 'utf8');
  const code = ts.transpileModule(source, {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, esModuleInterop: true },
  }).outputText;
  const exports = {};
  vm.runInNewContext(code, { exports, Date, URL, Uint8Array, require(name) {
    assert.ok(Object.hasOwn(dependencies, name), `Unexpected import: ${name}`);
    return dependencies[name];
  } });
  return exports;
}

const validation = load('storageValidation');

function fixture({ kind = 'pdf', response = {}, bytes, claimed = true, commitError, ledgerAvailable = true, getError, deleteError, uncertainCommitError } = {}) {
  const ownerId = 'student';
  const key = validation.buildStorageStagingKey(kind, ownerId, 'staged');
  const expectedBytes = bytes ?? 32;
  const expectedContentType = kind === 'pdf' ? 'application/pdf' : 'audio/webm';
  const reservation = { _id: 'reservation', key, ownerId, kind, expectedBytes, expectedContentType,
    state: 'pending', expiresAt: new Date(Date.now() + 60_000) };
  const prefixLength = Math.min(expectedBytes, 8);
  const magic = kind === 'pdf' ? [37, 80, 68, 70, 45, 0, 0, 0] : [26, 69, 223, 163, 0, 0, 0, 0];
  const commands = [];
  const operations = [];
  let finalization = null;
  let destroyed = false;
  const session = {};
  class GetObjectCommand { constructor(input) { this.input = input; } }
  class HeadObjectCommand { constructor(input) { this.input = input; } }
  class CopyObjectCommand { constructor(input) { this.input = input; } }
  class DeleteObjectCommand { constructor(input) { this.input = input; } }
  const query = { select: () => query, limit: () => query, session: () => query,
    lean: async () => [{ usedBytes: 0, reservedBytes: expectedBytes }] };
  const api = load('storageProtocol', {
    '@aws-sdk/client-s3': { GetObjectCommand, HeadObjectCommand, CopyObjectCommand, DeleteObjectCommand },
    'node:crypto': { randomUUID: () => 'promoted' },
    '../models/SystemConfig': { find: () => query, updateOne: async () => { operations.push('ledger'); return { modifiedCount: ledgerAvailable ? 1 : 0 }; } },
    '../models/UploadReservation': {
      findOne: filter => {
        if (filter.key) return { select: async () => reservation, session: async () => null };
        operations.push('reservation-read');
        return { session: async () => ({ ...reservation, save: async () => operations.push('reservation-save') }) };
      },
      updateOne: async (filter, update, opts) => {
        operations.push('reservation-update');
        assert.equal(opts.session, session);
        finalization = { filter, update };
        return { modifiedCount: claimed ? 1 : 0 };
      },
    },
    '../models/StorageDeletionOutbox': {
      updateOne: async (filter, update, opts) => { operations.push('outbox-update'); assert.equal(opts.session, session); assert.equal(opts.upsert, true); assert.ok([key, validation.buildStorageKey(kind, ownerId, 'promoted')].includes(filter.key)); assert.equal(update.$set.adjustUsedBytes, false); },
      findOneAndUpdate: async () => { operations.push('outbox-read-write'); },
    },
    '../config/appSettings': { APP_SETTINGS: {} },
    './s3-client': { BUCKET_NAME: 'bucket', MAX_STORAGE_BYTES: 1000, getS3Client: () => ({ send: async command => {
      commands.push(command);
      if (command instanceof HeadObjectCommand) return { ContentLength: expectedBytes, ContentType: expectedContentType, ETag: '"verified"' };
      if (command instanceof DeleteObjectCommand && deleteError) throw deleteError;
      if (command instanceof GetObjectCommand && getError) throw getError;
      if (command instanceof GetObjectCommand) return {
        ContentRange: `bytes 0-${prefixLength - 1}/${expectedBytes}`, ContentLength: prefixLength,
        ContentType: expectedContentType, ETag: '"verified"',
        Body: { transformToByteArray: async () => Uint8Array.from(magic.slice(0, prefixLength)), destroy: () => { destroyed = true; } },
        ...response,
      };
      return {};
    } }) },
    './transaction': { withTransaction: async fn => fn(session), withSharedWriteTransaction: async fn => { const result = await fn(session); if (uncertainCommitError) throw uncertainCommitError; return result; } },
    './storageReferenceSafety': { findSharedStorageKeys: async () => new Set() },
    './storageValidation': validation,
  });
  return { commands, operations, reservation, get finalization() { return finalization; }, get destroyed() { return destroyed; },
    run: () => api.finalizeUploadReservation({ key, ownerId, kind, commit: async (tx, object) => {
      assert.equal(tx, session);
      assert.equal(object.actualBytes, expectedBytes);
      operations.push('commit');
      if (commitError) throw commitError;
      return 'saved';
    } }) };
}

for (const kind of ['pdf', 'broadcast', 'student-message']) {
  test(`${kind}: one ranged GET verifies the object, copy is conditional, reservation is updated atomically`, async () => {
    const f = fixture({ kind });
    const result = await f.run();
    assert.equal(result.result, 'saved');
    assert.deepEqual(f.commands.map(c => c.constructor.name), ['GetObjectCommand', 'CopyObjectCommand']);
    assert.equal(f.commands[0].input.Range, 'bytes=0-7');
    assert.equal(f.commands[1].input.CopySourceIfMatch, '"verified"');
    assert.deepEqual(f.operations, ['reservation-update', 'ledger', 'commit', 'outbox-update']);
    assert.equal(f.finalization.filter.state, 'pending');
    assert.equal(f.finalization.filter.expectedBytes, 32);
    assert.ok(f.finalization.filter.expiresAt.$gt instanceof Date);
    assert.equal(f.finalization.update.$set.state, 'finalized');
    assert.equal(f.finalization.update.$set.finalKey, result.finalKey);
  });
}

test('a short valid file requests only its available bytes', async () => {
  const f = fixture({ bytes: 5 });
  await f.run();
  assert.equal(f.commands[0].input.Range, 'bytes=0-4');
});

for (const response of [
  { ContentRange: 'bytes 0-7/33' }, { ContentRange: undefined }, { ContentLength: 32 },
  { ContentType: 'text/plain' }, { ETag: undefined },
]) {
  test(`invalid range metadata prevents promotion: ${JSON.stringify(response)}`, async () => {
    const f = fixture({ response });
    await assert.rejects(f.run());
    assert.ok(!f.commands.some(c => c.constructor.name === 'CopyObjectCommand'));
    assert.equal(f.destroyed, true);
    assert.ok(!f.operations.includes('commit'));
  });
}

test('invalid signature prevents promotion', async () => {
  const f = fixture({ response: { Body: { transformToByteArray: async () => new Uint8Array(8) } } });
  await assert.rejects(f.run(), /invalid file signature/);
  assert.ok(!f.commands.some(c => c.constructor.name === 'CopyObjectCommand'));
});

test('lost reservation claim prevents commit and removes the unreferenced promoted object', async () => {
  const f = fixture({ claimed: false, ledgerAvailable: false });
  await assert.rejects(f.run(), error => error.statusCode === 409);
  assert.ok(!f.operations.includes('commit'));
  assert.ok(!f.operations.includes('ledger'));
  assert.equal(f.commands.at(-1).constructor.name, 'DeleteObjectCommand');
});

test('failed business commit propagates the error and removes the promoted object', async () => {
  const failure = new Error('business failure');
  const f = fixture({ commitError: failure });
  await assert.rejects(f.run(), error => error === failure);
  assert.equal(f.commands.at(-1).constructor.name, 'DeleteObjectCommand');
  assert.ok(!f.operations.includes('outbox-update'));
});

 test('missing staged object is a recoverable 409 and is never promoted', async () => {
  const f = fixture({ getError: { name: 'NoSuchKey', $metadata: { httpStatusCode: 404 } } });
  await assert.rejects(f.run(), error => error.statusCode === 409 && /Upload the file again/.test(error.message));
  assert.deepEqual(f.commands.map(c => c.constructor.name), ['GetObjectCommand']);
});

test('failed business commit and failed compensation queue the uncharged promoted key for cleanup', async () => {
  const failure = new Error('business failure');
  const f = fixture({ commitError: failure, deleteError: new Error('delete unavailable') });
  await assert.rejects(f.run(), error => error === failure);
  assert.equal(f.commands.at(-1).constructor.name, 'DeleteObjectCommand');
  assert.ok(f.operations.includes('outbox-update'));
});

test('uncertain commit outcome never deletes or enqueues the potentially referenced promoted key', async () => {
  const failure = new Error('commit outcome uncertain');
  const f = fixture({ uncertainCommitError: failure });
  await assert.rejects(f.run(), error => error === failure);
  assert.deepEqual(f.commands.map(c => c.constructor.name), ['GetObjectCommand', 'CopyObjectCommand']);
  assert.deepEqual(f.operations, ['reservation-update', 'ledger', 'commit', 'outbox-update']);
});

for (const lookupFails of [false, true]) test(`deletion worker preserves objects and quota when ${lookupFails ? 'reference lookup fails' : 'a live reference exists'}`, async () => {
  const target = { _id: 'job', adjustUsedBytes: false, key: 'proposals/student/file.pdf', nextAttemptAt: new Date(), attempts: 1 };
  const commands = [];
  const query = (value) => ({ limit() { return this; }, session() { return this; }, select() { return this; }, sort() { return this; }, lean: async () => value });
  const api = load('storageProtocol', {
    '@aws-sdk/client-s3': { DeleteObjectCommand: class {}, HeadObjectCommand: class {} },
    'node:crypto': { randomUUID: () => 'lease' },
    '../models/SystemConfig': { find: () => query([{ usedBytes: 32, reservedBytes: 0 }]), updateOne: () => assert.fail('must preserve quota') },
    '../models/UploadReservation': {},
    '../models/StorageDeletionOutbox': {
      aggregate: () => query([]), findOneAndUpdate: () => query(target),
      findOne: () => query(null), updateOne: async () => ({ modifiedCount: 1 }),
      deleteOne: () => assert.fail('must retain job for recovery'),
    },
    '../config/appSettings': { APP_SETTINGS: {} },
    './s3-client': { getS3Client: () => ({ send: async (command) => commands.push(command) }) },
    './transaction': { withSharedWriteTransaction: async (fn) => fn({}), withTransaction: async (fn) => fn({}) },
    './storageReferenceSafety': { findSharedStorageKeys: async () => { if (lookupFails) throw new Error('database unavailable'); return new Set([target.key]); } },
    './storageValidation': validation,
  });
  const result = await api.processStorageDeletionOutbox(1);
  assert.equal(commands.length, 0);
  assert.equal(result.deleted, 0);
  assert.equal(result.retried, 1);
});
