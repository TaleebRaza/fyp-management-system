import assert from 'node:assert/strict';
import test from 'node:test';

import { importTypeScriptModule } from './support/importTypeScript.mjs';

const {
  DEFAULT_TEAM_SIZE,
  EXPANDED_TEAM_SIZE,
  getTeamCapacity,
  getEffectiveTeamCapacity,
} = await importTypeScriptModule('config/appSettings.ts');

test('team capacity defaults to two members', () => {
  assert.equal(DEFAULT_TEAM_SIZE, 2);
  assert.equal(getTeamCapacity(undefined), 2);
  assert.equal(getTeamCapacity(null), 2);
  assert.equal(getTeamCapacity(0), 2);
  assert.equal(getTeamCapacity(2), 2);
  assert.equal(getTeamCapacity(4), 2);
  assert.equal(getTeamCapacity('invalid'), 2);
});

test('temporary admin permission never changes the stored supervisor approval', () => {
  for (const stored of [undefined, null, 2, 3, '3', 4]) {
    assert.equal(getEffectiveTeamCapacity(stored, true), 3);
    for (const disabled of [undefined, null, false, 'true', 1, {}]) {
      assert.equal(getEffectiveTeamCapacity(stored, disabled), getTeamCapacity(stored));
    }
  }
  const project = { maxTeamSize: 2 };
  assert.equal(getEffectiveTeamCapacity(project.maxTeamSize, true), 3);
  assert.equal(getEffectiveTeamCapacity(project.maxTeamSize, false), 2);
  assert.equal(project.maxTeamSize, 2);
});

test('only the explicit expanded value permits three members', () => {
  assert.equal(EXPANDED_TEAM_SIZE, 3);
  assert.equal(getTeamCapacity(3), 3);
  assert.equal(getTeamCapacity('3'), 3);
  assert.equal(getTeamCapacity(' 3 '), 3);
});
