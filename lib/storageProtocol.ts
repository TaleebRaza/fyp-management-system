import {
  CopyObjectCommand,
  DeleteObjectCommand,
  GetObjectCommand,
  HeadObjectCommand,
} from '@aws-sdk/client-s3';
import { type ClientSession } from 'mongoose';
import { randomUUID } from 'node:crypto';

import StorageDeletionOutbox from '../models/StorageDeletionOutbox';
import SystemConfig from '../models/SystemConfig';
import UploadReservation from '../models/UploadReservation';
import { findSharedStorageKeys } from './storageReferenceSafety';
import { APP_SETTINGS } from '../config/appSettings';
import { BUCKET_NAME, getS3Client, MAX_STORAGE_BYTES } from './s3-client';
import { withTransaction, withSharedWriteTransaction } from './transaction';
import {
  buildStorageKey,
  getStorageObjectKind,
  hasExpectedStorageMagic,
  normalizeStorageKey,
  type StorageUploadKind,
} from './storageValidation';

const MAX_DELETION_ATTEMPTS = 8;
const MAX_DELETION_BATCH_SIZE = 100;
const DELETION_WORKER_LEASE_MS = 5 * 60 * 1000;

export class StorageProtocolError extends Error {
  constructor(message: string, readonly statusCode: number) {
    super(message);
    this.name = 'StorageProtocolError';
  }
}

type ReserveUploadInput = {
  key: string | ((objectId: string) => string);
  ownerId: string;
  kind: StorageUploadKind;
  projectId?: string;
  expectedBytes: number;
  expectedContentType: string;
  idempotencyKey: string;
  expiresAt: Date;
};

type FinalizeUploadInput<T> = {
  key: string;
  ownerId: string;
  kind: StorageUploadKind;
  projectId?: string;
  commit: (
    session: ClientSession,
    uploadedObject: { key: string; actualBytes: number; actualContentType: string }
  ) => Promise<T>;
};

type FinalizedUpload<T> =
  | { finalizedNow: false; finalKey: string }
  | { finalizedNow: true; finalKey: string; result: T };

export const withStorageTransaction = withTransaction;

// Reject corrupt counters in the write itself, without a preceding transactional read.
const validLedger = {
  $cond: [
    { $and: [{ $isNumber: '$usedBytes' }, { $isNumber: '$reservedBytes' }] },
    { $and: ['usedBytes', 'reservedBytes'].flatMap((field) => [
      { $gte: [`$${field}`, 0] },
      { $lte: [`$${field}`, Number.MAX_SAFE_INTEGER] },
      { $eq: [`$${field}`, { $floor: `$${field}` }] },
    ]) },
    false,
  ],
};

export async function assertStorageLedgerReady(session?: ClientSession) {
  const configs = await SystemConfig.find({ configKey: 'storage' })
    .select('usedBytes reservedBytes')
    .limit(2)
    .session(session ?? null)
    .lean();
  const config = configs[0];
  if (
    configs.length !== 1
    || !config
    || !Number.isSafeInteger(config.usedBytes)
    || config.usedBytes < 0
    || !Number.isSafeInteger(config.reservedBytes)
    || config.reservedBytes < 0
  ) {
    throw new StorageProtocolError(
      'Storage ledger is not initialized. Run the storage integrity audit before using uploads.',
      503
    );
  }
}

function assertReservationInput(input: ReserveUploadInput, key: string) {
  const expectedObjectKind = input.kind === 'pdf' ? 'proposal' : input.kind;
  if (
    !key
    || normalizeStorageKey(key) !== key
    || getStorageObjectKind(key) !== expectedObjectKind
    || !input.ownerId
    || !input.idempotencyKey
    || input.idempotencyKey.length > 128
  ) {
    throw new StorageProtocolError('Invalid upload reservation.', 400);
  }
  if (!Number.isSafeInteger(input.expectedBytes) || input.expectedBytes <= 0) {
    throw new StorageProtocolError('A valid upload size is required.', 400);
  }
  if (
    input.kind === 'student-message'
    && (
      input.expectedBytes > APP_SETTINGS.STUDENT_MESSAGE.MAX_AUDIO_BYTES
      || input.expectedContentType !== APP_SETTINGS.STUDENT_MESSAGE.AUDIO_CONTENT_TYPE
    )
  ) {
    throw new StorageProtocolError('Invalid student message audio reservation.', 400);
  }
}

function isSameReservation(existing: {
  key: unknown;
  kind: unknown;
  projectId?: unknown;
  expectedBytes: unknown;
  expectedContentType: unknown;
}, input: ReserveUploadInput) {
  const keyMatches = typeof input.key === 'function' || String(existing.key) === input.key;
  return keyMatches
    && String(existing.kind) === input.kind
    && String(existing.projectId || '') === String(input.projectId || '')
    && Number(existing.expectedBytes) === input.expectedBytes
    && String(existing.expectedContentType) === input.expectedContentType;
}

export async function reserveUpload(input: ReserveUploadInput) {
  if (!input.ownerId || !input.idempotencyKey || input.idempotencyKey.length > 128) {
    throw new StorageProtocolError('Invalid upload reservation.', 400);
  }
  if (!Number.isSafeInteger(input.expectedBytes) || input.expectedBytes <= 0) {
    throw new StorageProtocolError('A valid upload size is required.', 400);
  }
  await assertStorageLedgerReady();

  if (input.kind === 'student-message') {
    const expired = await UploadReservation.findOne({
      ownerId: input.ownerId,
      kind: 'student-message',
      state: 'pending',
      expiresAt: { $lte: new Date() },
    }).select('key ownerId').lean();
    if (expired) {
      await cancelUploadReservation(expired.key, String(expired.ownerId), 'expired-upload');
    }
  }

  try {
    return await withSharedWriteTransaction(async (session) => {
      const existing = await UploadReservation.findOne({
        ownerId: input.ownerId,
        idempotencyKey: input.idempotencyKey,
      }).session(session);
      if (existing) {
        if (!isSameReservation(existing, input)) {
          throw new StorageProtocolError('Upload idempotency key was reused with different data.', 409);
        }
        if (input.kind === 'student-message') {
          if (existing.state !== 'pending') {
            throw new StorageProtocolError('This message upload is no longer active.', 409);
          }
          if (existing.expiresAt.getTime() <= Date.now()) {
            throw new StorageProtocolError('Upload reservation has expired. Record the message again.', 409);
          }
        }
        return existing;
      }

      const key = typeof input.key === 'function' ? input.key(randomUUID()) : input.key;
      assertReservationInput(input, key);

      const capacity = await SystemConfig.updateOne(
        {
          configKey: 'storage',
          $expr: { $cond: [validLedger, {
            $lte: [
              {
                $add: [
                  { $ifNull: ['$usedBytes', 0] },
                  { $ifNull: ['$reservedBytes', 0] },
                  input.expectedBytes,
                ],
              },
              MAX_STORAGE_BYTES,
            ],
          }, false] },
        },
        { $inc: { reservedBytes: input.expectedBytes } },
        { session }
      );
      if (capacity.modifiedCount !== 1) {
        await assertStorageLedgerReady(session);
        throw new StorageProtocolError('System storage capacity reached.', 403);
      }

      if (input.kind === 'student-message') {
        const pending = await UploadReservation.findOne({
          ownerId: input.ownerId, kind: 'student-message', state: 'pending',
        }).session(session);
        if (pending) {
          throw new StorageProtocolError(
            pending.expiresAt.getTime() > Date.now()
              ? 'Another message upload is already in progress.'
              : 'The previous upload expired. Try again.',
            409
          );
        }
      }

      const reservation = new UploadReservation({ ...input, key });
      await reservation.save({ session });
      return reservation;
    });
  } catch (error) {
    if (
      input.kind === 'student-message'
      && typeof error === 'object'
      && error !== null
      && 'code' in error
      && error.code === 11000
    ) {
      throw new StorageProtocolError('Another message upload is already in progress.', 409);
    }
    throw error;
  }
}

export async function enqueueStorageDeletion(
  target: {
    key: string;
    bytes: number;
    reservedBytes?: number;
    adjustUsedBytes?: boolean;
    reason: string;
  },
  session: ClientSession
) {
  const reservedBytes = target.reservedBytes ?? 0;
  if (
    !target.key
    || normalizeStorageKey(target.key) !== target.key
    || !Number.isSafeInteger(target.bytes)
    || target.bytes < 0
    || !Number.isSafeInteger(reservedBytes)
    || reservedBytes < 0
  ) {
    throw new StorageProtocolError('Invalid storage deletion target.', 400);
  }

  await StorageDeletionOutbox.updateOne(
    { key: target.key },
    {
      $max: { bytes: target.bytes, reservedBytes },
      $set: { adjustUsedBytes: target.adjustUsedBytes ?? true },
      $setOnInsert: {
        reason: target.reason.slice(0, 100),
        verifiedBytes: null,
        state: 'pending',
        attempts: 0,
        nextAttemptAt: new Date(),
        lockedUntil: null,
        lockToken: null,
        lastErrorCode: '',
        deadLetteredAt: null,
      },
    },
    { upsert: true, session }
  );
}

async function cancelUploadReservationInSession(
  reservation: InstanceType<typeof UploadReservation>,
  reason: string,
  session: ClientSession
) {
  await enqueueStorageDeletion(
    {
      key: reservation.key,
      bytes: 0,
      reservedBytes: reservation.expectedBytes,
      adjustUsedBytes: false,
      reason,
    },
    session
  );

  reservation.state = 'cancelled';
  await reservation.save({ session });
}

export async function cancelUploadReservation(
  key: string,
  ownerId: string,
  reason: string
) {
  return await withStorageTransaction(async (session) => {
    await assertStorageLedgerReady(session);
    const reservation = await UploadReservation.findOne({ key, ownerId }).session(session);
    if (!reservation || reservation.state !== 'pending') return false;

    await cancelUploadReservationInSession(reservation, reason, session);
    return true;
  });
}

async function verifyUploadObject(reservation: {
  key: string;
  kind: StorageUploadKind;
  expectedBytes: number;
  expectedContentType: string;
}) {
  const actualBytes = reservation.expectedBytes;
  if (!Number.isSafeInteger(actualBytes) || actualBytes <= 0) {
    throw new StorageProtocolError('Uploaded object does not match its reservation.', 400);
  }

  // The ranged response supplies the full object size, type and ETag for the
  // same bytes being inspected. ContentLength alone is only the range length.
  const prefixLength = Math.min(actualBytes, 8);
  const prefix = await getS3Client().send(new GetObjectCommand({
    Bucket: BUCKET_NAME,
    Key: reservation.key,
    Range: `bytes=0-${prefixLength - 1}`,
  }));
  const actualContentType = String(prefix.ContentType || '').split(';', 1)[0];
  const validMetadata = prefix.ContentRange === `bytes 0-${prefixLength - 1}/${actualBytes}`
    && prefix.ContentLength === prefixLength
    && actualContentType === reservation.expectedContentType;
  if (!validMetadata || !prefix.ETag) {
    // Do not buffer a full response if a storage provider ignores the range.
    if (prefix.Body && 'destroy' in prefix.Body && typeof prefix.Body.destroy === 'function') {
      prefix.Body.destroy();
    }
    if (!validMetadata) {
      throw new StorageProtocolError('Uploaded object does not match its reservation.', 400);
    }
    throw new StorageProtocolError('Storage did not return an object identity.', 503);
  }

  const bytes = prefix.Body ? await prefix.Body.transformToByteArray() : new Uint8Array();
  if (bytes.length !== prefixLength || !hasExpectedStorageMagic(reservation.kind, bytes)) {
    throw new StorageProtocolError('Uploaded object has an invalid file signature.', 400);
  }

  return { actualBytes, actualContentType, etag: prefix.ETag };
}

export async function finalizeUploadReservation<T>(input: FinalizeUploadInput<T>) {
  const reservation = await UploadReservation.findOne({
    key: input.key,
    ownerId: input.ownerId,
    kind: input.kind,
    ...(input.projectId ? { projectId: input.projectId } : {}),
  }).select('key finalKey ownerId kind expectedBytes expectedContentType state expiresAt');
  if (!reservation) throw new StorageProtocolError('Upload reservation not found.', 404);
  if (reservation.state === 'finalized' && reservation.finalKey) {
    return { finalizedNow: false, finalKey: reservation.finalKey } satisfies FinalizedUpload<T>;
  }
  if (reservation.state !== 'pending') throw new StorageProtocolError('Upload reservation is no longer active.', 409);
  if (reservation.expiresAt.getTime() <= Date.now()) {
    await cancelUploadReservation(input.key, input.ownerId, 'expired-upload');
    throw new StorageProtocolError('Upload reservation has expired. Upload the file again.', 409);
  }
  await assertStorageLedgerReady();

  let verified: { actualBytes: number; actualContentType: string; etag: string };
  try {
    verified = await verifyUploadObject({
      key: reservation.key,
      kind: reservation.kind,
      expectedBytes: reservation.expectedBytes,
      expectedContentType: reservation.expectedContentType,
    });
  } catch (error) {
    await cancelUploadReservation(input.key, input.ownerId, 'invalid-upload');
    if (isMissingStorageObject(error)) {
      throw new StorageProtocolError('Uploaded file is missing. Upload the file again.', 409);
    }
    throw error;
  }

  const finalKey = buildStorageKey(reservation.kind, input.ownerId, randomUUID());
  try {
    await getS3Client().send(new CopyObjectCommand({
      Bucket: BUCKET_NAME,
      Key: finalKey,
      CopySource: `${BUCKET_NAME}/${reservation.key.split('/').map(encodeURIComponent).join('/')}`,
      CopySourceIfMatch: verified.etag,
      ContentType: verified.actualContentType,
      MetadataDirective: 'REPLACE',
    }));
  } catch (error) {
    if (isStoragePreconditionFailure(error)) {
      throw new StorageProtocolError('Upload changed during finalization. Upload the file again.', 409);
    }
    throw new StorageProtocolError('Storage promotion failed. Try again.', 503);
  }

  let callbackCompleted = false;
  try {
    return await withSharedWriteTransaction(async (session) => {
      callbackCompleted = false;
      // Claim and finalize in one conditional write. The transaction rolls this
      // back together with quota accounting if the business commit fails.
      const claimed = await UploadReservation.updateOne(
        {
          _id: reservation._id,
          expectedBytes: reservation.expectedBytes,
          state: 'pending',
          expiresAt: { $gt: new Date() },
        },
        {
          $set: {
            actualBytes: verified.actualBytes,
            actualContentType: verified.actualContentType,
            finalKey,
            state: 'finalized',
          },
        },
        { session, runValidators: true }
      );
      if (claimed.modifiedCount !== 1) {
        throw new StorageProtocolError('Upload finalization was already completed.', 409);
      }

      const converted = await SystemConfig.updateOne(
        { configKey: 'storage', reservedBytes: { $gte: reservation.expectedBytes }, $expr: validLedger },
        { $inc: { reservedBytes: -reservation.expectedBytes, usedBytes: verified.actualBytes } },
        { session }
      );
      if (converted.modifiedCount !== 1) {
        await assertStorageLedgerReady(session);
        throw new Error('Storage reservation ledger is inconsistent.');
      }

      const uploadedObject = { ...verified, key: finalKey };
      const result = await input.commit(session, uploadedObject);

      await enqueueStorageDeletion({
        key: reservation.key,
        bytes: 0,
        adjustUsedBytes: false,
        reason: 'upload-promoted',
      }, session);

      callbackCompleted = true;
      return { finalizedNow: true, finalKey, result };
    });
  } catch (error) {
    // A callback that completed may have committed even if commit/session cleanup
    // reported an error. Never delete its potentially live file on an ambiguous outcome.
    if (callbackCompleted) {
      console.error('storage_promotion_commit_outcome_uncertain');
      throw error;
    }
    // This attempt did not finish its transactional writes. Its random promoted key
    // cannot be referenced by a committed reservation from a different attempt.
    try {
      await getS3Client().send(new DeleteObjectCommand({ Bucket: BUCKET_NAME, Key: finalKey }));
    } catch {
      try {
        await withStorageTransaction(async (session) => {
          await enqueueStorageDeletion({ key: finalKey, bytes: 0, adjustUsedBytes: false,
            reason: 'upload-promotion-compensation' }, session);
        });
      } catch {
        // Do not mask the original failure; a failed outbox write requires reconciliation.
        console.error('storage_promotion_compensation_enqueue_failed');
      }
    }
    throw error;
  }
}

function retryDelay(attempts: number) {
  return Math.min(6 * 60 * 60 * 1000, 60_000 * (2 ** Math.min(attempts, 8)));
}

function isMissingStorageObject(error: unknown) {
  if (!error || typeof error !== 'object') return false;
  const storageError = error as { name?: unknown; $metadata?: { httpStatusCode?: unknown } };
  return storageError.name === 'NotFound'
    || storageError.name === 'NoSuchKey'
    || storageError.$metadata?.httpStatusCode === 404;
}

function isStoragePreconditionFailure(error: unknown) {
  if (!error || typeof error !== 'object') return false;
  return (error as { $metadata?: { httpStatusCode?: unknown } }).$metadata?.httpStatusCode === 412;
}

async function getDeletionBytes(target: {
  _id: unknown;
  key: string;
  bytes: number;
  reservedBytes?: number | null;
  adjustUsedBytes?: boolean | null;
  verifiedBytes?: number | null;
  lockToken?: string | null;
}) {
  if (normalizeStorageKey(target.key) !== target.key) {
    throw new Error('Storage deletion target has an invalid object key.');
  }
  if (target.adjustUsedBytes === false) return 0;
  // Reservation cancellations were never added to usedBytes. Their quota is
  // released separately after deletion, so subtracting object bytes here would
  // undercount live data. The reservation lookup also protects legacy outbox
  // rows created before reservedBytes was recorded on the deletion target.
  const unfinalizedReservation = await UploadReservation.exists({
    key: target.key,
    state: { $in: ['pending', 'cancelled'] },
  });
  if (Number(target.reservedBytes || 0) > 0 || unfinalizedReservation) return 0;

  if (Number.isSafeInteger(target.verifiedBytes) && Number(target.verifiedBytes) >= 0) {
    return Number(target.verifiedBytes);
  }

  let verifiedBytes = 0;
  try {
    const object = await getS3Client().send(
      new HeadObjectCommand({ Bucket: BUCKET_NAME, Key: target.key })
    );
    verifiedBytes = Number(object.ContentLength);
    if (!Number.isSafeInteger(verifiedBytes) || verifiedBytes < 0) {
      throw new Error('Storage object returned an invalid size.');
    }
  } catch (error) {
    if (!isMissingStorageObject(error)) throw error;
  }

  const saved = await StorageDeletionOutbox.updateOne(
    { _id: target._id, state: 'processing', lockToken: target.lockToken },
    { $set: { verifiedBytes } }
  );
  if (saved.modifiedCount !== 1) throw new Error('Storage deletion lease was lost.');
  return verifiedBytes;
}

export async function processStorageDeletionOutbox(limit = 25, deadline = Infinity) {
  await withStorageTransaction(async (session) => {
    await assertStorageLedgerReady(session);
    const duplicateKeys = await StorageDeletionOutbox.aggregate([
      { $group: { _id: '$key', count: { $sum: 1 } } },
      { $match: { count: { $gt: 1 } } },
      { $limit: 1 },
    ]).session(session);
    if (duplicateKeys.length > 0) {
      throw new StorageProtocolError(
        'Duplicate storage deletion targets exist. Run the storage integrity audit before cleanup.',
        503
      );
    }
    return true;
  });
  const batchSize = Math.min(Math.max(Math.trunc(limit), 1), MAX_DELETION_BATCH_SIZE);
  let claimed = 0;
  let deleted = 0;
  let retried = 0;
  let deadLettered = 0;
  let maxJobLagMs = 0;

  for (let index = 0; index < batchSize && Date.now() < deadline; index += 1) {
    const now = new Date();
    const lockToken = randomUUID();
    const target = await StorageDeletionOutbox.findOneAndUpdate(
      {
        $or: [
          { state: 'pending', nextAttemptAt: { $lte: now } },
          { state: 'processing', lockedUntil: { $lte: now } },
        ],
      },
      {
        $set: {
          state: 'processing',
          lockedUntil: new Date(now.getTime() + DELETION_WORKER_LEASE_MS),
          lockToken,
        },
        $inc: { attempts: 1 },
      },
      { returnDocument: 'after', sort: { nextAttemptAt: 1, _id: 1 } }
    ).lean();
    if (!target) break;

    claimed += 1;
    maxJobLagMs = Math.max(maxJobLagMs, Math.max(now.getTime() - target.nextAttemptAt.getTime(), 0));

    try {
      // A queued compensation can become stale after a successful commit or replay.
      const referenced = await withStorageTransaction((session) =>
        findSharedStorageKeys({ keys: [target.key], session })
      );
      if (referenced.has(target.key)) {
        throw new Error('Storage deletion target is still referenced.');
      }
      const deletionBytes = await getDeletionBytes(target);
      await getS3Client().send(new DeleteObjectCommand({ Bucket: BUCKET_NAME, Key: target.key }));
      await withStorageTransaction(async (session) => {
        const activeTarget = await StorageDeletionOutbox.findOne({
          _id: target._id,
          state: 'processing',
          lockToken,
        }).session(session);
        if (!activeTarget) return;

        await assertStorageLedgerReady(session);
        await SystemConfig.updateOne(
          { configKey: 'storage' },
          [
            {
              $set: {
                usedBytes: {
                  $max: [0, { $subtract: [{ $ifNull: ['$usedBytes', 0] }, deletionBytes] }],
                },
                reservedBytes: {
                  $max: [
                    0,
                    {
                      $subtract: [
                        { $ifNull: ['$reservedBytes', 0] },
                        Number(activeTarget.reservedBytes || 0),
                      ],
                    },
                  ],
                },
              },
            },
          ],
          { session, updatePipeline: true }
        );
        await StorageDeletionOutbox.deleteOne({ _id: activeTarget._id }).session(session);
      });
      deleted += 1;
    } catch (error) {
      const isDeadLetter = target.attempts >= MAX_DELETION_ATTEMPTS;
      await StorageDeletionOutbox.updateOne(
        { _id: target._id, state: 'processing', lockToken },
        {
          $set: {
            state: isDeadLetter ? 'dead-letter' : 'pending',
            nextAttemptAt: new Date(Date.now() + retryDelay(target.attempts)),
            lockedUntil: null,
            lockToken: null,
            lastErrorCode: error instanceof Error && error.name === 'TimeoutError'
              ? 'storage_delete_timeout'
              : 'storage_delete_failed',
            deadLetteredAt: isDeadLetter ? new Date() : null,
          },
        }
      );
      if (isDeadLetter) {
        deadLettered += 1;
      } else {
        retried += 1;
      }
    }
  }

  const oldestDeadLetter = await StorageDeletionOutbox.findOne({ state: 'dead-letter' })
    .select('deadLetteredAt updatedAt')
    .sort({ deadLetteredAt: 1, _id: 1 })
    .lean();
  const oldestDeadLetterAt = oldestDeadLetter?.deadLetteredAt || oldestDeadLetter?.updatedAt;

  return {
    claimed,
    deleted,
    retried,
    deadLettered,
    maxJobLagMs,
    oldestDeadLetterAgeMs: oldestDeadLetterAt
      ? Math.max(Date.now() - oldestDeadLetterAt.getTime(), 0)
      : 0,
  };
}

export async function expireUploadReservations(limit = 25, deadline = Infinity) {
  const reservations = await UploadReservation.find({
    state: 'pending',
    expiresAt: { $lte: new Date() },
  })
    .sort({ expiresAt: 1, _id: 1 })
    .limit(Math.min(Math.max(limit, 1), 100))
    .select('key ownerId')
    .lean();

  let cancelled = 0;
  let processed = 0;
  for (const reservation of reservations) {
    if (Date.now() >= deadline) break;
    processed++;
    if (await cancelUploadReservation(reservation.key, String(reservation.ownerId), 'expired-upload')) {
      cancelled += 1;
    }
  }

  return { processed, cancelled };
}
