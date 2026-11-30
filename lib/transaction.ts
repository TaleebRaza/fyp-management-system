import mongoose, { type ClientSession } from 'mongoose';
import { recordTestTiming, testTimingsEnabled } from './testTimings';

export class TransactionBusyError extends Error {
  readonly statusCode = 503;
  constructor() {
    super('Too many changes are in progress. Please try again shortly.');
  }
}

export async function withTransaction<T>(operation: (session: ClientSession) => Promise<T>): Promise<T> {
  const started = testTimingsEnabled ? performance.now() : 0;
  try {
    const session = await mongoose.startSession();
    try {
      let callbackAttempts = 0;
      // An invite collision aborts the transaction; retry the entire operation.
      for (let attempt = 0; ; attempt++) {
        try {
          let value!: T;
          await session.withTransaction(async () => {
            if (testTimingsEnabled && callbackAttempts++ > 0) {
              recordTestTiming('transactionRetry', 0);
            }
            value = await operation(session);
          });
          return value;
        } catch (error) {
          const duplicate = error as { code?: unknown; keyPattern?: { inviteCode?: unknown } };
          if (attempt >= 4 || duplicate?.code !== 11000 || !duplicate.keyPattern?.inviteCode) throw error;
        }
      }
    } finally {
      await session.endSession();
    }
  } finally {
    if (testTimingsEnabled) recordTestTiming('transaction', performance.now() - started);
  }
}

const transactionGlobal = globalThis as typeof globalThis & {
  sharedWriteAdmission?: { width: number; pending: number; waiting: Array<() => void> };
};
// Default to the proven one-slot limit. Only an explicit opt-in enables the trial.
const queue = transactionGlobal.sharedWriteAdmission ??= {
  width: process.env.FYP_SHARED_WRITE_CONCURRENCY === '2' ? 2 : 1,
  pending: 0,
  waiting: [],
};

export async function withSharedWriteTransaction<T>(operation: (session: ClientSession) => Promise<T>) {
  if (queue.pending >= 256) throw new TransactionBusyError();
  const queuedAt = testTimingsEnabled ? performance.now() : 0;
  queue.pending++;
  const admission = queue.pending > queue.width
    ? new Promise<void>((resolve) => { queue.waiting.push(resolve); })
    : Promise.resolve();
  try {
    await admission;
    if (testTimingsEnabled) recordTestTiming('sharedWriteWait', performance.now() - queuedAt);
    // shortcut: admission is per process; add distributed admission if cross-instance contention stays high.
    return await withTransaction(operation);
  } finally {
    queue.pending--;
    // Hand off directly to the oldest waiter; pending includes its reserved slot.
    queue.waiting.shift()?.();
  }
}
