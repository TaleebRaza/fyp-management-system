import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';

import { importTypeScriptModuleWithDependencies } from './support/importTypeScript.mjs';

const {
  parseVivaAutomaticScheduleInput,
  parseVivaAutomaticScheduleSaveInput,
  parseVivaScheduleInput,
  parseVivaScheduleUpdateInput,
  parseVivaPanelSwapInput,
} = await importTypeScriptModuleWithDependencies('lib/vivaScheduling.ts');

test('Viva scheduling is automatic-only', async () => {
  const component = await readFile(
    new URL('../components/admin/VivaScheduleManagement.tsx', import.meta.url),
    'utf8'
  );

  assert.match(component, /action: 'preview-automatic-schedule'/);
  assert.doesNotMatch(component, /schedule-session|reschedule-session|Manual Team Scheduling/);
  assert.match(component, /type="date"/);
  assert.match(component, /type="time"/);
  assert.doesNotMatch(component, /datetime-local/);
});

test('panel swap input rejects duplicate, malformed, and stale-looking identifiers', () => {
  const first = '507f191e810c19729de860ea';
  const second = '507f191e810c19729de860eb';
  assert.equal(parseVivaPanelSwapInput({
    first: { sessionId: first, version: 0 },
    second: { sessionId: second, version: 3 },
  }).success, true);
  assert.equal(parseVivaPanelSwapInput({
    first: { sessionId: first, version: 0 },
    second: { sessionId: first, version: 1 },
  }).success, false);
  assert.equal(parseVivaPanelSwapInput({
    first: { sessionId: { $ne: null }, version: 0 },
    second: { sessionId: second, version: 1 },
  }).success, false);
  assert.equal(parseVivaPanelSwapInput({
    first: { sessionId: first, version: -1 },
    second: { sessionId: second, version: 1 },
  }).success, false);
});

test('parses UTC Viva schedule input and rejects ambiguous timestamps', () => {
  const parsed = parseVivaScheduleInput({
    roundId: '507f191e810c19729de860ea',
    panelId: '507f191e810c19729de860eb',
    projectId: '507f191e810c19729de860ec',
    scheduledAt: '2026-10-10T09:00:00.000Z',
    locationLabel: ' Lab 3 ',
  });

  assert.equal(parsed.success, true);
  assert.equal(parsed.success && parsed.input.scheduledAt.toISOString(), '2026-10-10T09:00:00.000Z');
  assert.equal(parsed.success && parsed.input.locationLabel, 'Lab 3');
  assert.equal(
    parseVivaScheduleInput({
      roundId: '507f191e810c19729de860ea',
      panelId: '507f191e810c19729de860eb',
      projectId: '507f191e810c19729de860ec',
      scheduledAt: '2026-10-10T09:00:00',
    }).success,
    false
  );
  assert.equal(
    parseVivaScheduleUpdateInput({
      roundId: '507f191e810c19729de860ea',
      panelId: '507f191e810c19729de860eb',
      projectId: '507f191e810c19729de860ec',
      scheduledAt: '2026-10-10T09:00:00.000Z',
      sessionId: '507f191e810c19729de860ed',
      version: -1,
    }).success,
    false
  );
});

test('requires one fixed room for every automatically scheduled panel', () => {
  const roundId = '507f191e810c19729de860ea';
  const firstPanelId = '507f191e810c19729de860eb';
  const secondPanelId = '507f191e810c19729de860ec';
  const projectId = '507f191e810c19729de860ed';

  assert.equal(parseVivaAutomaticScheduleInput({
    roundId,
    availability: [
      { startsAt: '2026-10-10T09:00:00.000Z', endsAt: '2026-10-10T11:00:00.000Z', locationLabel: 'Lab 3' },
      { startsAt: '2026-10-10T09:30:00.000Z', endsAt: '2026-10-10T11:00:00.000Z', locationLabel: 'Lab 4' },
    ],
  }).success, false);

  const save = parseVivaAutomaticScheduleSaveInput({
    roundId,
    scheduleRooms: ['Lab 3', 'Unused Lab'],
    panelRooms: [
      { panelId: firstPanelId, locationLabel: 'Lab 3' },
      { panelId: secondPanelId, locationLabel: 'Lab 3' },
    ],
    schedules: [{
      panelId: firstPanelId,
      projectId,
      scheduledAt: '2026-10-10T09:00:00.000Z',
      locationLabel: 'Lab 3',
    }],
  });
  assert.equal(save.success, true);
  assert.deepEqual(save.success && save.input.scheduleRooms, ['Lab 3', 'Unused Lab']);
  assert.deepEqual(save.success && save.input.panelRooms, [
    { panelId: firstPanelId, locationLabel: 'Lab 3' },
    { panelId: secondPanelId, locationLabel: 'Lab 3' },
  ]);
  assert.equal(parseVivaAutomaticScheduleSaveInput({
    roundId,
    panelRooms: [{ panelId: firstPanelId, locationLabel: 'Lab 4' }],
    schedules: [],
  }).success, true);
});

test('validates automatic room counts, programs, and unique explicit panel assignments', () => {
  const panelId = '507f191e810c19729de860eb';
  const room = {
    startsAt: '2026-10-10T09:00:00.000Z',
    endsAt: '2026-10-10T11:00:00.000Z',
    locationLabel: 'Lab 3',
    panelCount: 2,
    panelIds: [panelId],
    programs: ['BSCS', 'BSAI'],
  };
  const parse = (...availability) => parseVivaAutomaticScheduleInput({
    roundId: '507f191e810c19729de860ea',
    availability,
  });

  const valid = parse(room);
  assert.equal(valid.success, true);
  assert.deepEqual(valid.input.availability[0].programs, ['BSCS', 'BSAI']);
  assert.deepEqual(valid.input.availability[0].panelIds, [panelId]);
  assert.equal(valid.input.availability[0].panelCount, 2);
  for (const invalid of [
    { panelCount: 0 },
    { panelCount: 1.5 },
    { programs: [{ $ne: null }] },
    { panelIds: ['invalid'] },
  ]) {
    assert.equal(parse({ ...room, ...invalid }).success, false);
  }
  assert.equal(parse(room, { ...room, locationLabel: 'Lab 4' }).success, false);
});
