import test from 'node:test';
import assert from 'node:assert/strict';
import { capacityFactor, chargeStats } from '../src/charge-stats.mjs';

const event = (day, endMileage, endSoc, energyKwh, extra = {}) => ({
  day, endMileage, endSoc, energyKwh, confirmed: 1, ...extra,
});

test('adjacent charges cross month boundaries and apply effective capacity only to SOC differences', () => {
  const rows = [
    event('2026-10-31', 1000, 100, 20),
    event('2026-11-04', 1100, 90, 10, { latitude: 20.0001, longitude: 110 }),
    event('2026-11-07', 1200, 90, 14, { latitude: 20.0002, longitude: 110 }),
    event('2026-11-10', 1300, 100, 22),
  ];
  const { points, sites } = chargeStats(rows, '2026-11', capacityFactor());
  assert.deepEqual(points.map(p => p.rate), [16.6, 14, 15.4]);
  assert.equal(sites.length, 1);
  assert.equal(sites[0].count, 2);
  assert.equal(sites[0].energyKwh, 24);
  assert.equal(chargeStats(rows, '2026-11', capacityFactor('0.8')).points[0].rate, 15.6);
});

test('missing data and interrupted charges cannot be bridged to make an estimate', () => {
  const rows = [
    event('2026-11-01', 1000, 90, 20),
    event('2026-11-02', null, 90, 10),
    event('2026-11-03', 1100, 90, 10),
    event('2026-11-04', 1120, 92, null, { confirmed: 0 }),
    event('2026-11-05', 1150, 90, 5),
    event('2026-11-06', 1150, 90, 5),
  ];
  assert.deepEqual(chargeStats(rows, '2026-11', 0.94).points, []);
  assert.throws(() => capacityFactor('1.1'));
});
