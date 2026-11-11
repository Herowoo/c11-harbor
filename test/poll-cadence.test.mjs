import test from 'node:test';
import assert from 'node:assert/strict';
import { PollCadence } from '../src/poll-cadence.mjs';

const report = (sourceTime, state, stale = false) => ({ sourceTime, stale, charging: { state } });

test('fresh charging accelerates, completion restores normal cadence', () => {
  const cadence = new PollCadence(5);
  assert.equal(cadence.intervalMs, 300_000);
  cadence.observe(report(1_000_000, 1), 1_000_000);
  assert.equal(cadence.intervalMs, 60_000);
  cadence.observe(report(1_060_000, 2), 1_060_000);
  assert.equal(cadence.intervalMs, 300_000);
});

test('failures and frozen vehicle time fall back without reactivating on the same timestamp', () => {
  const cadence = new PollCadence(5);
  cadence.observe(report(1_000_000, 1), 1_000_000);
  cadence.fail(1_060_000); cadence.fail(1_120_000);
  assert.equal(cadence.intervalMs, 60_000);
  cadence.fail(1_180_000);
  assert.equal(cadence.intervalMs, 300_000);
  cadence.observe(report(1_000_000, 1), 1_240_000);
  assert.equal(cadence.intervalMs, 300_000);
  cadence.observe(report(1_300_000, 1), 1_300_000);
  assert.equal(cadence.intervalMs, 60_000);
  cadence.observe(report(1_300_000, 1), 1_900_000);
  assert.equal(cadence.intervalMs, 300_000);
  cadence.observe(report(1_300_000, 1), 1_960_000);
  assert.equal(cadence.intervalMs, 300_000);
});
