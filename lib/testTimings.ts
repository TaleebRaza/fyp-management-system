import { AsyncLocalStorage } from 'node:async_hooks';

export const testTimingsEnabled = process.env.FYP_TEST_TIMINGS === '1';

const metric = () => ({ count: 0, ms: 0 });

export function createTestTimings() {
  return {
    mongo: metric(), storage: metric(), smtp: metric(),
    sharedWriteWait: metric(), transaction: metric(),
    proposalOverflow: metric(), proposalExpired: metric(), mongoCheckoutTimeout: metric(),
    vivaTransaction: metric(), vivaTransactionRetry: metric(),
    transactionRetry: metric(), // count only: transaction callback reruns; ms is always zero.
    storageHead: metric(), storageGet: metric(), storageCopy: metric(), storageDelete: metric(),
  };
}

type Timings = ReturnType<typeof createTestTimings>;
const shared = globalThis as typeof globalThis & { fypTestTimings?: AsyncLocalStorage<Timings> };
export const testTimings = shared.fypTestTimings ??= new AsyncLocalStorage<Timings>();

export function recordTestTiming(kind: keyof Timings, duration: number) {
  const metric = testTimings.getStore()?.[kind];
  if (!metric) return;
  metric.count++;
  metric.ms += duration;
}
