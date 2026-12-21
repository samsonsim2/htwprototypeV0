import { test } from 'node:test';
import assert from 'node:assert/strict';
import { projectWalkingProgress, advanceWalkingProgress } from '../src/walkingProgress';

test('projects along the route rather than distance from its start', () => {
  const route = [{ lat: 0, lng: 0 }, { lat: 0, lng: .001 }, { lat: .001, lng: .001 }];
  const projected = projectWalkingProgress(route, [.0005, .001]);
  assert.ok(Math.abs(projected.fraction - .75) < .001);
  assert.ok(projected.distance < .001);
  assert.equal(projectWalkingProgress([], [0, 0]).fraction, 0);
});

test('walking progress ignores backtracking, off-route fixes and GPS jumps', () => {
  assert.equal(advanceWalkingProgress(60, 90, 5), 90);
  assert.equal(advanceWalkingProgress(60, 40, 5), 60);
  assert.equal(advanceWalkingProgress(60, 90, 80), 60);
  assert.equal(advanceWalkingProgress(60, 500, 5), 60);
});
