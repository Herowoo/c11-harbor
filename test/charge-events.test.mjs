import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Store } from '../src/store.mjs';

test('charge event is persisted; continuous observed power yields only an estimated kWh', () => {
  const dir = mkdtempSync(join(tmpdir(), 'harbor-charge-'));
  try {
    const store = new Store(dir);
    const at = Date.parse('2026-11-10T01:00:00Z');
    const sample = (offset, state, powerKw) => ({ sourceTime: at + offset * 60_000,
      receivedAt: at + offset * 60_000, stale: false, soc: 40 + offset / 5,
      charging: { state, powerKw, type: '交流充电' } });
    store.detectCharge(sample(0, 1, 6));
    store.detectCharge(sample(5, 1, 6));
    assert.equal(store.chargeEventsMonth('2026-11')[0].ongoing, true);
    store.detectCharge(sample(10, 2, null));
    const reopened = new Store(dir);
    const [event] = reopened.chargeEventsMonth('2026-11');
    assert.equal(event.ongoing, false);
    assert.equal(event.energyKwh, 0.5);
    assert.equal(event.endedAt - event.startedAt, 300_000);
    assert.equal(event.day, '2026-11-10');
    reopened.db.close(); store.db.close();
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('stale reports and long gaps never produce a fabricated charge total', () => {
  const dir = mkdtempSync(join(tmpdir(), 'harbor-charge-'));
  try {
    const store = new Store(dir);
    const at = Date.parse('2026-11-10T16:55:00Z');
    const sample = (offset, state, stale = false) => ({ sourceTime: at + offset * 60_000,
      receivedAt: at + offset * 60_000, stale, soc: 50,
      charging: { state, powerKw: state === 1 ? 7 : null, type: null } });
    store.detectCharge(sample(0, 1, true));
    assert.deepEqual(store.chargeEventsMonth('2026-11'), []);
    store.detectCharge(sample(1, 1));
    store.detectCharge(sample(30, 0));
    const [event] = store.chargeEventsMonth('2026-11');
    assert.equal(event.energyKwh, null);
    assert.equal(event.day, '2026-11-11');
    assert.equal(store.chargeEventsMonth('2026-10').length, 0);
    store.db.close();
  } finally { rmSync(dir, { recursive: true, force: true }); }
});
