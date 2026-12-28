import connectToDatabase from './mongodb';
import SystemConfig from '../models/SystemConfig';

export const PORTAL_CONFIG_KEY = 'portal';
export const DEFAULT_PORTAL_PAUSE_REASON =
  'The portal is temporarily unavailable while the administrator performs maintenance.';

export type PortalStatus = {
  paused: boolean;
  reason: string;
  passwordChangesPaused: boolean;
  studentPasswordlessLoginEnabled: boolean;
  allowThreePersonTeamsWithoutApproval: boolean;
  profileUpdatesPaused: boolean;
};

const PORTAL_PAUSE_CACHE_MS = 5_000;
let cachedPortalPause: { value: PortalStatus; expiresAt: number } | null = null;
let portalPauseRead: Promise<PortalStatus> | null = null;
let portalPauseCacheGeneration = 0;

export function invalidatePortalPauseCache(): void {
  cachedPortalPause = null;
  portalPauseRead = null;
  portalPauseCacheGeneration += 1;
}

// A profile edit must see the latest admin decision even on another server instance.
export async function areStudentProfileEditsLocked(): Promise<boolean> {
  await connectToDatabase();
  const config = await SystemConfig.findOne({ configKey: PORTAL_CONFIG_KEY })
    .select('profileUpdatesPaused').lean();
  return config?.profileUpdatesPaused === true;
}

export async function getPortalPause(): Promise<PortalStatus> {
  if (cachedPortalPause && cachedPortalPause.expiresAt > Date.now()) {
    return cachedPortalPause.value;
  }
  if (portalPauseRead) return portalPauseRead;

  const readGeneration = portalPauseCacheGeneration;
  const read = (async () => {
    await connectToDatabase();
    const config = await SystemConfig.findOne({ configKey: PORTAL_CONFIG_KEY })
      .select('portalPaused portalPauseReason passwordChangesPaused profileUpdatesPaused allowThreePersonTeamsWithoutApproval studentPasswordlessLoginEnabled')
      .lean();
    const value = {
      allowThreePersonTeamsWithoutApproval: config?.allowThreePersonTeamsWithoutApproval === true,
      paused: config?.portalPaused === true,
      reason: String(config?.portalPauseReason || DEFAULT_PORTAL_PAUSE_REASON),
      passwordChangesPaused: config?.passwordChangesPaused === true,
      studentPasswordlessLoginEnabled: config?.studentPasswordlessLoginEnabled === true,
      profileUpdatesPaused: config?.profileUpdatesPaused === true,
    };
    if (readGeneration === portalPauseCacheGeneration) {
      cachedPortalPause = { value, expiresAt: Date.now() + PORTAL_PAUSE_CACHE_MS };
    }
    return value;
  })();
  portalPauseRead = read;

  try {
    return await read;
  } finally {
    if (portalPauseRead === read) portalPauseRead = null;
  }
}
