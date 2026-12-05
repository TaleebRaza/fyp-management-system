import mongoose, { type ClientSession } from 'mongoose';

import { recordTestTiming, testTimingsEnabled } from './testTimings';
import VivaAuditEvent, { type VivaAuditEventType } from '../models/VivaAuditEvent';

export type VivaAuditEventInput = {
  roundId: string;
  sessionId?: string | null;
  event: VivaAuditEventType;
  actorId: string;
  actorRole: 'admin' | 'supervisor' | 'student' | 'system';
  actorName: string;
  actorRollNo: string;
  occurredAt?: Date;
};

export async function withVivaTransaction<T>(operation: (session: ClientSession) => Promise<T>) {
  const started = testTimingsEnabled ? performance.now() : 0;
  try {
    const session = await mongoose.startSession();
    try {
      let result!: T;
      let attempts = 0;
      await session.withTransaction(async () => {
        if (testTimingsEnabled && attempts++ > 0) recordTestTiming('vivaTransactionRetry', 0);
        result = await operation(session);
      });
      return result;
    } finally {
      await session.endSession();
    }
  } finally {
    if (testTimingsEnabled) recordTestTiming('vivaTransaction', performance.now() - started);
  }
}

export async function recordVivaAuditEvent(input: VivaAuditEventInput, session: ClientSession) {
  const event = new VivaAuditEvent(input);
  await event.save({ session });
  return event;
}
