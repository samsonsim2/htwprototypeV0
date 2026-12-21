import { test } from 'node:test';
import assert from 'node:assert/strict';
import { macritchieWalkingRoute } from '../src/macritchieWalkingRoute';
import type { LocationPin } from '../src/config';

test('walking line passes through every listening stop, including end of walk before hospital', () => {
  const ids = ['pin-9', 'pin-10', 'pin-11', 'pin-11b', 'pin-12', 'pin-12b', 'pin-13'];
  const pins = ids.map((id, index) => ({ id, lat: 1.346 - index * .0005, lng: 103.837, radius: 50 } as LocationPin));
  const route = macritchieWalkingRoute(pins);
  assert.deepEqual(route.filter(point => ids.includes(point.id)), pins);
  for (let i = 0; i < ids.length - 1; i++) {
    const start = route.findIndex(point => point.id === ids[i]);
    const end = route.findIndex(point => point.id === ids[i + 1]);
    assert.ok(end - start > 2, `${ids[i]} to ${ids[i + 1]} must include footpath waypoints`);
  }
  assert.deepEqual(macritchieWalkingRoute(pins.filter(pin => pin.id !== 'pin-12b')), []);
});
