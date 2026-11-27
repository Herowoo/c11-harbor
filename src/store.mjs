import { DatabaseSync } from 'node:sqlite';
import { mkdirSync, readFileSync, writeFileSync, existsSync, chmodSync, renameSync } from 'node:fs';
import { join } from 'node:path';
import { randomBytes, createCipheriv, createDecipheriv, createHmac } from 'node:crypto';
import { chargeStats } from './charge-stats.mjs';
import { comfortTelemetry } from './telemetry.mjs';

const safeNumber = value => {
  if (value === null || value === undefined || value === '') return null;
  const number = Number(value);
  return Number.isFinite(number) ? number : null;
};
const field = (signals, id, name) => signals?.[id] ?? signals?.[name];
const plausible = (value, min, max) => value !== null && value >= min && value <= max;
const timestamp = (raw, receivedAt) => {
  const numeric = Number(raw);
  if (!Number.isFinite(numeric)) return receivedAt;
  const ms = numeric < 10_000_000_000 ? numeric * 1000 : numeric;
  return ms > 946_684_800_000 && ms <= receivedAt + 60_000 ? ms : receivedAt;
};

export function normalize(signals, receivedAt = Date.now()) {
  const mileage = safeNumber(field(signals, '1318', 'totalMileage'));
  const soc = safeNumber(field(signals, '1204', 'soc'));
  const speed = safeNumber(field(signals, '1319', 'speed'));
  const lat = safeNumber(field(signals, '3', 'latitude'));
  const lon = safeNumber(field(signals, '2', 'longitude'));
  const validCoord = plausible(lat, -90, 90) && plausible(lon, -180, 180) && !(lat === 0 && lon === 0);
  const gear = field(signals, '1010', 'gearStatus');
  const vehicleState = field(signals, '1944', 'vehicleState');
  const locked = field(signals, '1298', 'driverDoorLockStatus');
  const ac = field(signals, '1938', 'acSwitch');
  const sourceTime = timestamp(signals.sts, receivedAt);
  const rawTime = Number(signals.sts);
  const rawEpoch = rawTime < 10_000_000_000 ? rawTime * 1000 : rawTime;
  const hasVehicleTime = signals.sts !== null && signals.sts !== undefined && signals.sts !== '' &&
    Number.isFinite(rawEpoch) && rawEpoch >= 946_684_800_000 && rawEpoch <= receivedAt + 60_000;
  const stale = !hasVehicleTime || receivedAt - sourceTime > 10 * 60_000;
  return {
    sourceTime, receivedAt,
    mileage: plausible(mileage, 0, 2_000_000) ? mileage : null,
    soc: plausible(soc, 0, 100) ? soc : null,
    range: safeNumber(field(signals, '2188', 'liveRemainingRange')) ?? safeNumber(field(signals, '3260', 'expectedMileage')),
    speed: plausible(speed, 0, 300) ? speed : null,
    gear: gear == null ? null : String(gear),
    driving: (speed !== null && speed > 3) || String(vehicleState) === '1' || String(gear).toUpperCase() === 'D',
    locked: locked == null ? null : String(locked) === '1',
    ac: ac == null ? null : ['1', 'true'].includes(String(ac).toLowerCase()),
    position: validCoord ? { latitude: lat, longitude: lon } : null,
    // Only expose source vs receive time; stale vehicle data must not look live.
    stale,
    ...comfortTelemetry(signals, sourceTime, stale)
  };
}

export class Store {
  constructor(directory) {
    mkdirSync(directory, { recursive: true, mode: 0o700 });
    const keyPath = join(directory, 'vault.key');
    if (!existsSync(keyPath)) writeFileSync(keyPath, randomBytes(32), { flag: 'wx', mode: 0o600 });
    chmodSync(keyPath, 0o600);
    this.key = readFileSync(keyPath);
    this.db = new DatabaseSync(join(directory, 'harbor.sqlite'));
    this.db.exec(`PRAGMA journal_mode=WAL;
      CREATE TABLE IF NOT EXISTS config (key TEXT PRIMARY KEY, value TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS samples (
        id INTEGER PRIMARY KEY, source_time INTEGER NOT NULL, received_at INTEGER NOT NULL,
        mileage REAL, soc REAL, range_km REAL, speed REAL, gear TEXT, driving INTEGER,
        locked INTEGER, ac INTEGER, latitude REAL, longitude REAL, stale INTEGER NOT NULL);
      CREATE INDEX IF NOT EXISTS ix_samples_time ON samples(source_time);
      CREATE TABLE IF NOT EXISTS trips (
        id INTEGER PRIMARY KEY, started_at INTEGER NOT NULL, ended_at INTEGER NOT NULL,
        start_mileage REAL, end_mileage REAL, distance_km REAL, start_soc REAL, end_soc REAL,
        start_lat REAL, start_lon REAL, end_lat REAL, end_lon REAL, quality TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS commands (
        id TEXT PRIMARY KEY, action TEXT NOT NULL, requested_at INTEGER NOT NULL,
        status TEXT NOT NULL, message TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS daily_mileage (
        day TEXT PRIMARY KEY, distance_km REAL NOT NULL, odometer_end_km REAL,
        odometer_quality TEXT NOT NULL, provisional INTEGER NOT NULL, fetched_at INTEGER NOT NULL);
      CREATE TABLE IF NOT EXISTS charge_events (
        id INTEGER PRIMARY KEY, started_at INTEGER NOT NULL, ended_at INTEGER NOT NULL,
        energy_kwh REAL, energy_complete INTEGER NOT NULL, start_soc REAL, end_soc REAL,
        charge_type TEXT, ongoing INTEGER NOT NULL);
      CREATE INDEX IF NOT EXISTS ix_charge_events_started ON charge_events(started_at);
    `);
    // Additive migration retains existing samples, trips, encrypted credentials and vault key.
    const columns = new Set(this.db.prepare('PRAGMA table_info(samples)').all().map(column => column.name));
    for (const [name, type] of [['interior_temp', 'REAL'], ['tires_json', 'TEXT'], ['charging_json', 'TEXT']]) {
      if (!columns.has(name)) this.db.exec(`ALTER TABLE samples ADD COLUMN ${name} ${type}`);
    }
    const chargeColumns = new Set(this.db.prepare('PRAGMA table_info(charge_events)').all().map(column => column.name));
    for (const [name, type] of [['vehicle_key', 'TEXT'], ['end_mileage', 'REAL'], ['latitude', 'REAL'], ['longitude', 'REAL'], ['confirmed', 'INTEGER']]) {
      if (!chargeColumns.has(name)) this.db.exec(`ALTER TABLE charge_events ADD COLUMN ${name} ${type}`);
    }
    this.db.exec('CREATE INDEX IF NOT EXISTS ix_charge_stats ON charge_events(vehicle_key, ended_at)');
    this.directory = directory;
  }
  setting(key, fallback = null) { return this.db.prepare('SELECT value FROM config WHERE key=?').get(key)?.value ?? fallback; }
  set(key, value) { this.db.prepare('INSERT INTO config(key,value) VALUES(?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value').run(key, value); }
  encrypt(value) {
    const iv = randomBytes(12);
    const cipher = createCipheriv('aes-256-gcm', this.key, iv);
    return Buffer.concat([iv, cipher.update(JSON.stringify(value)), cipher.final(), cipher.getAuthTag()]).toString('base64');
  }
  decrypt(value) {
    if (!value) return null;
    const bytes = Buffer.from(value, 'base64');
    const decipher = createDecipheriv('aes-256-gcm', this.key, bytes.subarray(0, 12));
    decipher.setAuthTag(bytes.subarray(-16));
    return JSON.parse(Buffer.concat([decipher.update(bytes.subarray(12, -16)), decipher.final()]).toString());
  }
  session() { return this.decrypt(this.setting('session')); }
  saveSession(session) { this.set('session', this.encrypt(session)); }
  clearSession() { this.db.prepare('DELETE FROM config WHERE key=?').run('session'); }
  latest(now = Date.now(), includeSnapshot = true) {
    const row = this.db.prepare('SELECT * FROM samples ORDER BY id DESC LIMIT 1').get();
    if (!row) return null;
    const snapshot = includeSnapshot ? JSON.parse(this.setting('latestSnapshot', 'null')) : null;
    if (snapshot?.sourceTime === row.source_time) {
      const result = structuredClone(snapshot);
      result.stale = Boolean(result.stale) || now - result.sourceTime > 10 * 60_000;
      if (result.stale && result.charging) result.charging.estimatedFinishAt = null;
      return result;
    }
    const stale = Boolean(row.stale) || now - row.source_time > 10 * 60_000;
    const charging = row.charging_json ? JSON.parse(row.charging_json) : null;
    if (stale && charging) charging.estimatedFinishAt = null;
    return { sourceTime: row.source_time, receivedAt: row.received_at, mileage: row.mileage,
      soc: row.soc, range: row.range_km, speed: row.speed, gear: row.gear,
      driving: row.driving === null ? null : Boolean(row.driving),
      locked: row.locked === null ? null : Boolean(row.locked), ac: row.ac === null ? null : Boolean(row.ac),
      stale, position: row.latitude === null ? null : { latitude: row.latitude, longitude: row.longitude },
      interiorTemperature: row.interior_temp ?? null,
      tires: row.tires_json ? JSON.parse(row.tires_json) : [],
      charging };
  }
  addSample(sample, vin) {
    const last = this.latest(Date.now(), false);
    if (last && sample.sourceTime === last.sourceTime) {
      this.set('latestSnapshot', JSON.stringify(sample));
      this.detectTrip(sample);
      this.detectCharge(sample, vin);
      return false;
    }
    if (last && sample.sourceTime < last.sourceTime) return false;
    this.db.prepare(`INSERT INTO samples(source_time,received_at,mileage,soc,range_km,speed,gear,driving,locked,ac,latitude,longitude,stale,interior_temp,tires_json,charging_json)
      VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`).run(sample.sourceTime, sample.receivedAt, sample.mileage, sample.soc,
      sample.range, sample.speed, sample.gear, sample.driving ? 1 : 0,
      sample.locked === null ? null : Number(sample.locked), sample.ac === null ? null : Number(sample.ac),
      sample.position?.latitude ?? null, sample.position?.longitude ?? null, Number(sample.stale),
      sample.interiorTemperature ?? null, JSON.stringify(sample.tires ?? []), JSON.stringify(sample.charging ?? null));
    this.db.prepare('DELETE FROM config WHERE key=?').run('latestSnapshot');
    this.detectTrip(sample);
    this.detectCharge(sample, vin);
    return true;
  }
  chargeVehicleKey(vin) {
    return vin ? createHmac('sha256', this.key).update(vin).digest('hex') : null;
  }
  detectCharge(sample, vin) {
    // Charge records are observations, not a vehicle-provided charging history.
    if (sample.stale || ![0, 1, 2, 3, 4, 6].includes(sample.charging?.state)) return;
    const at = sample.sourceTime;
    let active = JSON.parse(this.setting('activeCharge', 'null'));
    const vehicleKey = this.chargeVehicleKey(vin);
    if (active?.vehicleKey && active.vehicleKey !== vehicleKey) {
      this.saveChargeEvent(active, true);
      active = null;
    }
    if (active && at <= active.lastAt) return;
    const charging = sample.charging.state === 1;
    if (active && at - active.lastAt > 15 * 60_000) {
      this.saveChargeEvent(active, true);
      active = null;
    }
    if (!active && charging) {
      active = { startedAt: at, lastAt: at, startSoc: sample.soc, endSoc: sample.soc,
        type: sample.charging.type, lastPower: sample.charging.powerKw, energy: 0,
        coveredMs: 0, missingPower: sample.charging.powerKw === null, vehicleKey,
        position: sample.position, endMileage: sample.mileage };
    } else if (active && charging) {
      const delta = at - active.lastAt;
      if (active.lastPower !== null && sample.charging.powerKw !== null) {
        active.energy += (active.lastPower + sample.charging.powerKw) / 2 * delta / 3_600_000;
        active.coveredMs += delta;
      } else active.missingPower = true;
      active.lastAt = at;
      active.lastPower = sample.charging.powerKw;
      active.endSoc = sample.soc;
      active.endMileage = sample.mileage;
      active.position ||= sample.position;
      active.type ||= sample.charging.type;
    } else if (active && [0, 2].includes(sample.charging.state)) {
      active.endSoc = sample.soc;
      active.endMileage = sample.mileage;
      this.saveChargeEvent(active, false);
      active = null;
    }
    this.set('activeCharge', JSON.stringify(active));
  }
  saveChargeEvent(active, incomplete) {
    this.db.prepare(`INSERT INTO charge_events(started_at,ended_at,energy_kwh,energy_complete,start_soc,end_soc,charge_type,ongoing,
      vehicle_key,end_mileage,latitude,longitude,confirmed)
      VALUES(?,?,?,?,?,?,?,0,?,?,?,?,?)`).run(active.startedAt, active.lastAt,
      !incomplete && !active.missingPower && active.coveredMs > 0 ? Math.round(active.energy * 10) / 10 : null,
      Number(!incomplete && !active.missingPower && active.coveredMs > 0),
      active.startSoc, active.endSoc, active.type, active.vehicleKey ?? null, active.endMileage ?? null,
      active.position?.latitude ?? null, active.position?.longitude ?? null, Number(!incomplete));
  }
  chargeStatsMonth(month, vin, factor) {
    const vehicleKey = this.chargeVehicleKey(vin);
    if (!vehicleKey) return chargeStats([], month, factor);
    const start = Date.parse(`${month}-01T00:00:00+08:00`);
    const end = Date.UTC(Number(month.slice(0, 4)), Number(month.slice(5)), 1) - 8 * 3600_000;
    const fields = 'ended_at AS endedAt, energy_kwh AS energyKwh, end_soc AS endSoc, end_mileage AS endMileage, latitude, longitude, confirmed';
    const prior = this.db.prepare(`SELECT ${fields} FROM charge_events WHERE vehicle_key=? AND ended_at<? ORDER BY ended_at DESC,id DESC LIMIT 1`).get(vehicleKey, start);
    const rows = this.db.prepare(`SELECT ${fields} FROM charge_events WHERE vehicle_key=? AND ended_at>=? AND ended_at<? ORDER BY ended_at,id`).all(vehicleKey, start, end);
    if (prior) rows.unshift(prior);
    return chargeStats(rows.map(row => ({ ...row,
      day: new Date(row.endedAt + 8 * 3600_000).toISOString().slice(0, 10) })), month, factor);
  }
  chargeEventsMonth(month) {
    const start = Date.parse(`${month}-01T00:00:00+08:00`);
    const next = new Date(Date.UTC(Number(month.slice(0, 4)), Number(month.slice(5)), 1));
    const end = Date.parse(`${next.toISOString().slice(0, 7)}-01T00:00:00+08:00`);
    const rows = this.db.prepare(`SELECT id,started_at AS startedAt,ended_at AS endedAt,
      energy_kwh AS energyKwh,start_soc AS startSoc,end_soc AS endSoc,charge_type AS type,
      ongoing FROM charge_events WHERE started_at >= ? AND started_at < ? ORDER BY started_at`).all(start, end);
    const active = JSON.parse(this.setting('activeCharge', 'null'));
    if (active && active.startedAt >= start && active.startedAt < end) rows.push({ id: null,
      startedAt: active.startedAt, endedAt: active.lastAt, energyKwh: null,
      startSoc: active.startSoc, endSoc: active.endSoc, type: active.type, ongoing: 1 });
    return rows.map(row => ({ ...row, ongoing: Boolean(row.ongoing),
      day: new Date(row.startedAt + 8 * 3600_000).toISOString().slice(0, 10) }));
  }
  detectTrip(sample) {
    // Source timestamps may remain frozen while the signal values change. Use the NAS
    // observation time for segmentation and explicitly mark such trips as uncertain.
    const previous = JSON.parse(this.setting('lastTripObservation', 'null'));
    const observed = { at: sample.receivedAt, sourceTime: sample.sourceTime,
      mileage: sample.mileage, soc: sample.soc, position: sample.position,
      stale: sample.stale, driving: sample.driving };
    if (previous && observed.at <= previous.at) return;
    this.set('lastTripObservation', JSON.stringify(observed));
    if (!previous || sample.mileage === null || previous.mileage === null) return;
    const active = JSON.parse(this.setting('activeTrip', 'null'));
    // Do not combine an in-flight trip from the old source-time algorithm with
    // the new receipt-time clock after an upgrade.
    if (active && active.mode !== 'observed') {
      this.set('activeTrip', 'null');
      return;
    }
    if (!active) {
      const delta = sample.mileage - previous.mileage;
      if (delta <= 0.2 || delta > 200) return;
      const vehicleTimeUncertain = sample.stale || previous.stale || sample.sourceTime === previous.sourceTime;
      this.set('activeTrip', JSON.stringify({ mode: 'observed', startedAt: previous.at, startMileage: previous.mileage,
        startSoc: previous.soc, startPosition: previous.position, lastMovingAt: observed.at,
        lastMileage: sample.mileage, lastSoc: sample.soc, lastPosition: sample.position,
        uncertain: observed.at - previous.at > 30 * 60_000, vehicleTimeUncertain }));
      return;
    }
    if (observed.at - previous.at > 30 * 60_000) active.uncertain = true;
    if (sample.stale || previous.stale || sample.sourceTime === previous.sourceTime) active.vehicleTimeUncertain = true;
    const delta = sample.mileage - active.lastMileage;
    if (delta < -1 || delta > 200) active.uncertain = true;
    if ((delta > 0.1 && delta <= 200) || (!sample.stale && sample.driving)) {
      active.lastMovingAt = observed.at;
      active.lastMileage = sample.mileage;
      active.lastSoc = sample.soc;
      active.lastPosition = sample.position || active.lastPosition;
    } else if (observed.at - active.lastMovingAt >= 5 * 60_000) {
      const distance = active.lastMileage - active.startMileage;
      if (distance >= 0.2 && distance <= 500) {
        const quality = ['估算', active.vehicleTimeUncertain ? '车端时间未更新' : null,
          active.uncertain ? '存在数据缺口' : null].filter(Boolean).join('·');
        this.db.prepare(`INSERT INTO trips(started_at,ended_at,start_mileage,end_mileage,distance_km,start_soc,end_soc,start_lat,start_lon,end_lat,end_lon,quality)
          VALUES(?,?,?,?,?,?,?,?,?,?,?,?)`).run(active.startedAt, active.lastMovingAt, active.startMileage, active.lastMileage,
          Math.round(distance * 10) / 10, active.startSoc, active.lastSoc,
          active.startPosition?.latitude ?? null, active.startPosition?.longitude ?? null,
          active.lastPosition?.latitude ?? null, active.lastPosition?.longitude ?? null,
          quality);
      }
      this.set('activeTrip', 'null'); return;
    }
    this.set('activeTrip', JSON.stringify(active));
  }
  trips(limit = 30) {
    return this.db.prepare('SELECT id,started_at AS startedAt,ended_at AS endedAt,distance_km AS distanceKm,start_soc AS startSoc,end_soc AS endSoc,quality FROM trips ORDER BY id DESC LIMIT ?').all(limit);
  }
  days(limit = 14) {
    return this.db.prepare(`SELECT date(ended_at/1000,'unixepoch','+8 hours') AS day, ROUND(SUM(distance_km),1) AS distanceKm,
      COUNT(*) AS tripCount FROM trips GROUP BY day ORDER BY day DESC LIMIT ?`).all(limit);
  }
  saveDailyMileage(rows, fetchedAt = Date.now()) {
    this.db.exec('BEGIN');
    try {
      const upsert = this.db.prepare(`INSERT INTO daily_mileage(day,distance_km,odometer_end_km,odometer_quality,provisional,fetched_at)
        VALUES(?,?,?,?,?,?) ON CONFLICT(day) DO UPDATE SET distance_km=excluded.distance_km,
        odometer_end_km=excluded.odometer_end_km,odometer_quality=excluded.odometer_quality,
        provisional=excluded.provisional,fetched_at=excluded.fetched_at`);
      for (const row of rows) {
        const previousDay = new Date(Date.parse(`${row.day}T00:00:00Z`) - 86400_000).toISOString().slice(0, 10);
        const prior = this.db.prepare('SELECT odometer_end_km FROM daily_mileage WHERE day = ?').get(previousDay);
        const inferred = row.odometerEndKm === null && row.distanceKm === 0 && prior?.odometer_end_km != null;
        upsert.run(row.day, row.distanceKm, row.odometerEndKm ?? (inferred ? prior.odometer_end_km : null),
          row.odometerEndKm !== null ? 'official' : inferred ? 'inferred' : 'missing', Number(row.provisional), fetchedAt);
      }
      this.set('dailyMileageLastSuccess', String(fetchedAt));
      this.db.exec('COMMIT');
    } catch (error) { this.db.exec('ROLLBACK'); throw error; }
  }
  dailyMileage(limit = 90) {
    return this.db.prepare(`SELECT day,distance_km AS distanceKm,odometer_end_km AS odometerEndKm,
      odometer_quality AS odometerQuality,provisional,fetched_at AS fetchedAt
      FROM daily_mileage ORDER BY day DESC LIMIT ?`).all(limit).map(row => ({ ...row, provisional: Boolean(row.provisional) }));
  }
  dailyMileageMonth(month) {
    return this.db.prepare(`SELECT day,distance_km AS distanceKm,odometer_end_km AS odometerEndKm,
      odometer_quality AS odometerQuality,provisional,fetched_at AS fetchedAt
      FROM daily_mileage WHERE day >= ? AND day < ? ORDER BY day DESC`)
      .all(`${month}-01`, `${new Date(Date.UTC(Number(month.slice(0, 4)), Number(month.slice(5)), 1)).toISOString().slice(0, 7)}-01`)
      .map(row => ({ ...row, provisional: Boolean(row.provisional) }));
  }
  command(id, action, status, message) {
    this.db.prepare('INSERT INTO commands VALUES(?,?,?,?,?)').run(id, action, Date.now(), status, message);
  }
  updateCommand(id, status, message) { this.db.prepare('UPDATE commands SET status=?, message=? WHERE id=?').run(status, message, id); }
  getCommand(id) { return this.db.prepare('SELECT * FROM commands WHERE id=?').get(id); }
  recentCommand() { return this.db.prepare('SELECT * FROM commands ORDER BY requested_at DESC LIMIT 1').get(); }
  recoverCommands() {
    this.db.prepare("UPDATE commands SET status='待确认', message='服务重启，之前的指令结果未知；请检查车辆状态' WHERE status='处理中'").run();
  }
  prune(days = 90) {
    this.db.prepare('DELETE FROM samples WHERE source_time < ?').run(Date.now() - days * 86400000);
    this.db.prepare('DELETE FROM commands WHERE requested_at < ?').run(Date.now() - 30 * 86400000);
  }
}
