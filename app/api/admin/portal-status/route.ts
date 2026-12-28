import { NextRequest, NextResponse } from 'next/server';
import { requireCurrentUser } from '../../../../lib/security/auth';
import { JSON_BODY_LIMITS, readBoundedJson } from '../../../../lib/security/request';
import connectToDatabase from '../../../../lib/mongodb';
import {
  DEFAULT_PORTAL_PAUSE_REASON,
  invalidatePortalPauseCache,
  PORTAL_CONFIG_KEY,
} from '../../../../lib/portalPause';
import SystemConfig from '../../../../models/SystemConfig';
import { getStudentLoginPolicy, updateStudentLoginPolicy } from '../../../../lib/studentLoginPolicy';
import { recordCurrentUserActivity } from '../../../../lib/portalActivityLog';

export async function GET(req: NextRequest) {
  try {
    if (!await requireCurrentUser(req, ['admin'])) {
      return NextResponse.json({ error: 'Administrator access is required.' }, { status: 403 });
    }
    return NextResponse.json(await getStudentLoginPolicy(), {
      headers: { 'Cache-Control': 'no-store, max-age=0' },
    });
  } catch (error) {
    console.error('Student login setting read error:', error);
    return NextResponse.json({ error: 'Unable to load the student login setting.' }, { status: 500 });
  }
}

export async function PUT(req: NextRequest) {
  try {
    if (!await requireCurrentUser(req, ['admin'])) {
      return NextResponse.json({ error: 'Administrator access is required.' }, { status: 403 });
    }

    const json = await readBoundedJson(req, JSON_BODY_LIMITS.control);
    if (!json.ok) return json.response;
    const body = json.value as Record<string, unknown>;
    if (typeof body?.paused !== 'boolean') {
      return NextResponse.json({ error: 'Portal status must be paused or active.' }, { status: 400 });
    }

    const reason = String(body.reason || '').trim().slice(0, 500)
      || DEFAULT_PORTAL_PAUSE_REASON;

    await connectToDatabase();
    await SystemConfig.updateOne(
      { configKey: PORTAL_CONFIG_KEY },
      { $set: { portalPaused: body.paused, portalPauseReason: reason } },
      { upsert: true }
    );
    invalidatePortalPauseCache();

    return NextResponse.json({ paused: body.paused, reason });
  } catch (error) {
    console.error('Portal status update error:', error);
    return NextResponse.json({ error: 'Unable to update portal status.' }, { status: 500 });
  }
}

export async function PATCH(req: NextRequest) {
  try {
    const admin = await requireCurrentUser(req, ['admin']);
    if (!admin) {
      return NextResponse.json({ error: 'Administrator access is required.' }, { status: 403 });
    }

    const json = await readBoundedJson(req, JSON_BODY_LIMITS.control);
    if (!json.ok) return json.response;
    const body = json.value as {
      passwordChangesPaused?: unknown;
      profileUpdatesPaused?: unknown;
      allowThreePersonTeamsWithoutApproval?: unknown;
      studentPasswordlessLoginEnabled?: unknown;
      expectedVersion?: unknown;
    } | null;
    if (body && Object.hasOwn(body, 'studentPasswordlessLoginEnabled')) {
      if (typeof body.studentPasswordlessLoginEnabled !== 'boolean'
        || typeof body.expectedVersion !== 'number'
        || !Number.isSafeInteger(body.expectedVersion) || body.expectedVersion < 0
        || body.expectedVersion >= Number.MAX_SAFE_INTEGER
        || Object.keys(body).some((key) => !['studentPasswordlessLoginEnabled', 'expectedVersion'].includes(key))) {
        return NextResponse.json({ error: 'Provide a student login setting and its current version.' }, { status: 400 });
      }
      const saved = await updateStudentLoginPolicy(body.studentPasswordlessLoginEnabled, body.expectedVersion);
      if (!saved) {
        return NextResponse.json({ error: 'The setting changed in another window. Reload it and try again.' }, { status: 409 });
      }
      invalidatePortalPauseCache();
      if (saved.changed) {
        await recordCurrentUserActivity(saved.policy.enabled
          ? 'admin-student-login-enabled' : 'admin-student-login-disabled', admin);
      }
      return NextResponse.json(saved.policy, { headers: { 'Cache-Control': 'no-store' } });
    }
    if (!body || (
      body.passwordChangesPaused === undefined &&
      body.profileUpdatesPaused === undefined &&
      body.allowThreePersonTeamsWithoutApproval === undefined
    )) {
      return NextResponse.json({ error: 'Provide a portal setting to update.' }, { status: 400 });
    }
    if (
      (body.passwordChangesPaused !== undefined && typeof body.passwordChangesPaused !== 'boolean') ||
      (body.profileUpdatesPaused !== undefined && typeof body.profileUpdatesPaused !== 'boolean') ||
      (body.allowThreePersonTeamsWithoutApproval !== undefined && typeof body.allowThreePersonTeamsWithoutApproval !== 'boolean')
    ) {
      return NextResponse.json({ error: 'Portal settings must be enabled or disabled.' }, { status: 400 });
    }
    const setting = {
      ...(typeof body.allowThreePersonTeamsWithoutApproval === 'boolean'
        ? { allowThreePersonTeamsWithoutApproval: body.allowThreePersonTeamsWithoutApproval }
        : {}),
      ...(typeof body.passwordChangesPaused === 'boolean'
        ? { passwordChangesPaused: body.passwordChangesPaused }
        : {}),
      ...(typeof body.profileUpdatesPaused === 'boolean'
        ? { profileUpdatesPaused: body.profileUpdatesPaused }
        : {}),
    };

    await SystemConfig.updateOne(
      { configKey: PORTAL_CONFIG_KEY },
      { $set: setting },
      { upsert: true }
    );
    invalidatePortalPauseCache();

    return NextResponse.json(setting);
  } catch (error) {
    console.error('Portal setting update error:', error);
    return NextResponse.json({ error: 'Unable to save the portal setting.' }, { status: 500 });
  }
}
