import { resetVivaProjects } from '../../../../lib/vivaProjectReset';
import { StorageProtocolError } from '../../../../lib/storageProtocol';
import mongoose from 'mongoose';
import { NextRequest, NextResponse } from 'next/server';

import {
  appendVivaSession,
  createVivaRound,
  confirmVivaRound,
  deleteVivaRound,
  getVivaRoundAdminData,
  parseVivaRoundInput,
  updateVivaRound,
} from '../../../../lib/vivaRoundAdmin';
import {
  parseVivaPanelAllocationInput,
  parseVivaPanelSaveInput,
  previewRandomVivaPanels,
  saveVivaPanels,
  updateVivaAgenda,
} from '../../../../lib/vivaPanelAdmin';
import {
  applyAutomaticVivaSchedule,
  cancelVivaSession,
  parseVivaAutomaticScheduleInput,
  parseVivaAutomaticScheduleSaveInput,
  parseVivaPanelSwapInput,
  parseVivaScheduleInput,
  parseVivaSessionCancellationInput,
  previewAutomaticVivaSchedule,
  reconcileMissingVivaProjects,
  swapVivaSessionPanels,
} from '../../../../lib/vivaScheduling';
import { requireCurrentUser } from '../../../../lib/security/auth';
import { isRecord } from '../../../../lib/security/input';
import { JSON_BODY_LIMITS, readBoundedJson } from '../../../../lib/security/request';

export const dynamic = 'force-dynamic';

function adminActor(user: { id: string; name: string; rollNo: string }) {
  return { id: user.id, name: user.name, rollNo: user.rollNo };
}

export async function GET(req: NextRequest) {
  const currentUser = await requireCurrentUser(req, ['admin']);
  if (!currentUser) {
    return NextResponse.json({ error: 'Unauthorized admin request.' }, { status: 401 });
  }

  try {
    return NextResponse.json(await getVivaRoundAdminData(req.nextUrl.searchParams.get('catalogue') === '1'));
  } catch (error) {
    console.error('Admin Viva configuration fetch error:', error);
    return NextResponse.json({ error: 'Failed to load Viva configuration.' }, { status: 500 });
  }
}

export async function POST(req: NextRequest) {
  const currentUser = await requireCurrentUser(req, ['admin']);
  if (!currentUser) {
    return NextResponse.json({ error: 'Unauthorized admin request.' }, { status: 401 });
  }

  const json = await readBoundedJson(req, JSON_BODY_LIMITS.bulk);
  if (!json.ok) return json.response;
  const body = json.value;

  if (isRecord(body) && body.action === 'reconcile-missing-projects') {
    if (typeof body.roundId !== 'string' || !mongoose.Types.ObjectId.isValid(body.roundId)) {
      return NextResponse.json({ error: 'Choose a valid Viva round.' }, { status: 400 });
    }
    try {
      await reconcileMissingVivaProjects(body.roundId);
      return NextResponse.json(await getVivaRoundAdminData());
    } catch (error) {
      console.error('Admin Viva project cleanup error:', error);
      return NextResponse.json({ error: 'Failed to refresh the Viva schedule.' }, { status: 500 });
    }
  }

  if (isRecord(body) && body.action === 'generate-panels') {
    const parsed = parseVivaPanelAllocationInput(body);
    if (!parsed.success) {
      return NextResponse.json({ error: parsed.error }, { status: 400 });
    }

    try {
      const result = await previewRandomVivaPanels(parsed.input);
      if (!result.success) {
        const status = result.reason === 'not-found' ? 404 : result.reason === 'invalid' ? 400 : 409;
        return NextResponse.json({ error: result.error }, { status });
      }
      return NextResponse.json({ panels: result.panels, panelRevision: result.panelRevision });
    } catch (error) {
      console.error('Admin Viva panel allocation error:', error);
      return NextResponse.json({ error: 'Failed to generate Viva panels.' }, { status: 500 });
    }
  }

  if (isRecord(body) && body.action === 'preview-automatic-schedule') {
    const parsed = parseVivaAutomaticScheduleInput(body);
    if (!parsed.success) {
      return NextResponse.json({ error: parsed.error }, { status: 400 });
    }

    try {
      const result = await previewAutomaticVivaSchedule(parsed.input);
      if (!result.success) {
        return NextResponse.json({ error: result.error }, { status: result.reason === 'not-found' ? 404 : 400 });
      }
      return NextResponse.json({ draft: result.draft });
    } catch (error) {
      console.error('Admin Viva automatic schedule preview error:', error);
      return NextResponse.json({ error: 'Failed to generate the Viva schedule draft.' }, { status: 500 });
    }
  }

  const parsed = parseVivaRoundInput(body);
  if (!parsed.success) {
    return NextResponse.json({ error: parsed.error }, { status: 400 });
  }

  try {
    const result = await createVivaRound(parsed.input, adminActor(currentUser));
    if (!result.success) {
      return NextResponse.json({ error: result.error }, { status: 400 });
    }
    return NextResponse.json({ round: result.round }, { status: 201 });
  } catch (error) {
    console.error('Admin Viva round creation error:', error);
    return NextResponse.json({ error: 'Failed to save the Viva round.' }, { status: 500 });
  }
}

export async function PUT(req: NextRequest) {
  const currentUser = await requireCurrentUser(req, ['admin']);
  if (!currentUser) {
    return NextResponse.json({ error: 'Unauthorized admin request.' }, { status: 401 });
  }

  const json = await readBoundedJson(req, JSON_BODY_LIMITS.bulk);
  if (!json.ok) return json.response;
  const body = json.value;
  if (!isRecord(body) || typeof body.roundId !== 'string' || !mongoose.Types.ObjectId.isValid(body.roundId)) {
    return NextResponse.json({ error: 'Invalid Viva round request.' }, { status: 400 });
  }

  const parsed = parseVivaRoundInput(body);
  if (!parsed.success) {
    return NextResponse.json({ error: parsed.error }, { status: 400 });
  }

  try {
    const result = await updateVivaRound(body.roundId, parsed.input, adminActor(currentUser));
    if (!result.success) {
      const status = result.reason === 'not-found' ? 404 : result.reason === 'frozen' ? 409 : 400;
      return NextResponse.json({ error: result.error }, { status });
    }
    return NextResponse.json({ round: result.round });
  } catch (error) {
    console.error('Admin Viva round update error:', error);
    return NextResponse.json({ error: 'Failed to update the Viva round.' }, { status: 500 });
  }
}

export async function PATCH(req: NextRequest) {
  const currentUser = await requireCurrentUser(req, ['admin']);
  if (!currentUser) {
    return NextResponse.json({ error: 'Unauthorized admin request.' }, { status: 401 });
  }

  const json = await readBoundedJson(req, JSON_BODY_LIMITS.bulk);
  if (!json.ok) return json.response;
  const body = json.value;

  if (isRecord(body) && body.action === 'reset-projects') {
    if (typeof body.roundId !== 'string') return NextResponse.json({ error: 'Choose a valid Viva round.' }, { status: 400 });
    try {
      return NextResponse.json(await resetVivaProjects(body.roundId));
    } catch (error) {
      if (error instanceof StorageProtocolError) return NextResponse.json({ error: error.message }, { status: error.statusCode });
      console.error('Admin Viva project reset error:', error);
      return NextResponse.json({ error: 'Failed to reset Viva projects.' }, { status: 500 });
    }
  }

  if (isRecord(body) && body.action === 'confirm-round') {
    if (typeof body.roundId !== 'string') {
      return NextResponse.json({ error: 'Choose a valid Viva round.' }, { status: 400 });
    }
    const draft = body.schedules !== undefined || body.panelRooms !== undefined
      ? parseVivaAutomaticScheduleSaveInput(body)
      : null;
    if (draft && !draft.success) return NextResponse.json({ error: draft.error }, { status: 400 });

    try {
      const result = await confirmVivaRound(body.roundId, adminActor(currentUser), undefined, draft?.input);
      if (!result.success) {
        const status = result.reason === 'not-found' ? 404 : result.reason === 'concurrent-change' ? 409 : 400;
        return NextResponse.json({ error: result.error }, { status });
      }
      return NextResponse.json({ round: result.round, schedules: result.schedules });
    } catch (error) {
      console.error('Admin Viva round confirmation error:', error);
      return NextResponse.json({ error: 'Failed to confirm the Viva round.' }, { status: 500 });
    }
  }

  if (isRecord(body) && body.action === 'cancel-session') {
    const parsed = parseVivaSessionCancellationInput(body);
    if (!parsed.success) {
      return NextResponse.json({ error: parsed.error }, { status: 400 });
    }

    try {
      const result = await cancelVivaSession(parsed.input, adminActor(currentUser));
      if (!result.success) {
        const status = result.reason === 'not-found' ? 404 : result.reason === 'concurrent-change' ? 409 : 400;
        return NextResponse.json({ error: result.error }, { status });
      }
      return NextResponse.json({ schedule: result.schedule, schedules: result.schedules });
    } catch (error) {
      console.error('Admin Viva session cancellation error:', error);
      return NextResponse.json({ error: 'Failed to cancel the Viva session.' }, { status: 500 });
    }
  }

  if (isRecord(body) && body.action === 'apply-automatic-schedule') {
    const parsed = parseVivaAutomaticScheduleSaveInput(body);
    if (!parsed.success) {
      return NextResponse.json({ error: parsed.error }, { status: 400 });
    }

    try {
      const result = await applyAutomaticVivaSchedule(parsed.input, adminActor(currentUser));
      if (!result.success) {
        const status = result.reason === 'not-found' ? 404 : result.reason === 'concurrent-change' ? 409 : 400;
        return NextResponse.json({ error: result.error }, { status });
      }
      return NextResponse.json({ schedules: result.schedules }, { status: 201 });
    } catch (error) {
      console.error('Admin Viva automatic schedule save error:', error);
      return NextResponse.json({ error: 'Failed to save the Viva schedule draft.' }, { status: 500 });
    }
  }

  if (isRecord(body) && ['add-panel', 'move-panel', 'add-room'].includes(String(body.action))) {
    try {
      const result = await updateVivaAgenda(body, adminActor(currentUser));
      return NextResponse.json(result, { status: 'error' in result ? 400 : 200 });
    } catch (error) {
      console.error('Admin Viva agenda error:', error);
      return NextResponse.json({ error: 'Unable to update the room agenda.' }, { status: 500 });
    }
  }

  if (isRecord(body) && body.action === 'append-session') {
    const parsed = parseVivaScheduleInput(body);
    if (!parsed.success) return NextResponse.json({ error: parsed.error }, { status: 400 });

    try {
      const move = body.move;
      if (move !== undefined && (!isRecord(move) || typeof move.id !== 'string' || !mongoose.isObjectIdOrHexString(move.id)
        || typeof move.version !== 'number' || !Number.isSafeInteger(move.version) || move.version < 0)) {
        return NextResponse.json({ error: 'Invalid session move.' }, { status: 400 });
      }
      const result = await appendVivaSession(parsed.input, adminActor(currentUser), move as { id: string; version: number } | undefined);
      if (!result.success) {
        const status = result.reason === 'not-found' ? 404 : result.reason === 'concurrent-change' ? 409 : 400;
        return NextResponse.json({ error: result.error }, { status });
      }
      return NextResponse.json({ round: result.round, schedule: result.schedule, schedules: result.schedules }, { status: 201 });
    } catch (error) {
      console.error('Admin Viva session append error:', error);
      return NextResponse.json({ error: 'Failed to add the Viva session.' }, { status: 500 });
    }
  }

  if (isRecord(body) && body.action === 'swap-session-panels') {
    const parsed = parseVivaPanelSwapInput(body);
    if (!parsed.success) return NextResponse.json({ error: parsed.error }, { status: 400 });

    try {
      const result = await swapVivaSessionPanels(parsed.input, adminActor(currentUser));
      if (!result.success) {
        const status = result.reason === 'not-found' ? 404 : result.reason === 'concurrent-change' ? 409 : 400;
        return NextResponse.json({ error: result.error }, { status });
      }
      return NextResponse.json({ schedules: result.schedules });
    } catch (error) {
      console.error('Admin Viva panel swap error:', error);
      return NextResponse.json({ error: 'Failed to swap Viva panels.' }, { status: 500 });
    }
  }

  const parsed = parseVivaPanelSaveInput(body);
  if (!parsed.success) {
    return NextResponse.json({ error: parsed.error }, { status: 400 });
  }

  try {
    const result = await saveVivaPanels(parsed.input, adminActor(currentUser));
    if (!result.success) {
      const status = result.reason === 'not-found' ? 404 : result.reason === 'invalid' ? 400 : 409;
      return NextResponse.json({ error: result.error }, { status });
    }
    return NextResponse.json({ panels: result.panels, panelRevision: result.panelRevision });
  } catch (error) {
    console.error('Admin Viva panel save error:', error);
    return NextResponse.json({ error: 'Failed to save Viva panels.' }, { status: 500 });
  }
}

export async function DELETE(req: NextRequest) {
  const currentUser = await requireCurrentUser(req, ['admin']);
  if (!currentUser) {
    return NextResponse.json({ error: 'Unauthorized admin request.' }, { status: 401 });
  }

  const roundId = req.nextUrl.searchParams.get('roundId') || '';
  try {
    const result = await deleteVivaRound(roundId);
    if (!result.success) {
      const status = result.reason === 'not-found' ? 404 : result.reason === 'frozen' ? 409 : 400;
      return NextResponse.json({ error: result.error }, { status });
    }
    return NextResponse.json({ deletedRoundId: roundId });
  } catch (error) {
    console.error('Admin Viva round deletion error:', error);
    return NextResponse.json({ error: 'Failed to delete the Viva round.' }, { status: 500 });
  }
}
