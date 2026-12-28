import connectToDatabase from './mongodb';
import SystemConfig from '../models/SystemConfig';
import { PORTAL_CONFIG_KEY } from './portalPause';

export type StudentLoginPolicy = { enabled: boolean; version: number };

type PolicyDocument = {
  studentPasswordlessLoginEnabled?: boolean;
  studentPasswordlessLoginVersion?: number;
};

const PROJECTION = 'studentPasswordlessLoginEnabled studentPasswordlessLoginVersion';

function serializePolicy(config: PolicyDocument | null): StudentLoginPolicy {
  return {
    enabled: config?.studentPasswordlessLoginEnabled === true,
    version: config?.studentPasswordlessLoginVersion ?? 0,
  };
}

// Authentication must see OFF across every server instance, independently of the UI cache.
export async function getStudentLoginPolicy(): Promise<StudentLoginPolicy> {
  await connectToDatabase();
  const config = await SystemConfig.findOne({ configKey: PORTAL_CONFIG_KEY })
    .select(PROJECTION).lean<PolicyDocument>();
  return serializePolicy(config);
}

export function isStudentLoginSessionAllowed(
  policy: StudentLoginPolicy,
  token: { role?: unknown; studentLoginVersion?: unknown }
): boolean {
  return token.role === 'student'
    && typeof token.studentLoginVersion === 'number'
    && Number.isSafeInteger(token.studentLoginVersion)
    && token.studentLoginVersion > 0
    && policy.enabled
    && token.studentLoginVersion === policy.version;
}

export async function updateStudentLoginPolicy(enabled: boolean, expectedVersion: number) {
  await connectToDatabase();
  try {
    await SystemConfig.updateOne(
      { configKey: PORTAL_CONFIG_KEY },
      { $setOnInsert: { configKey: PORTAL_CONFIG_KEY } },
      { upsert: true }
    );
  } catch (error) {
    // Concurrent creation is harmless; the versioned update below still decides the winner.
    if ((error as { code?: number }).code !== 11000) throw error;
  }

  const current = await getStudentLoginPolicy();
  if (current.version !== expectedVersion) return null;
  const changed = current.enabled !== enabled;
  const updated = await SystemConfig.findOneAndUpdate(
    {
      configKey: PORTAL_CONFIG_KEY,
      studentPasswordlessLoginVersion: expectedVersion === 0
        ? { $in: [0, null] } : expectedVersion,
    },
    { $set: {
      studentPasswordlessLoginEnabled: enabled,
      studentPasswordlessLoginVersion: expectedVersion + (changed ? 1 : 0),
    } },
    { returnDocument: 'after' }
  ).select(PROJECTION).lean<PolicyDocument>();
  return updated ? { policy: serializePolicy(updated), changed } : null;
}
