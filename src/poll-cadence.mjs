export class PollCadence {
  constructor(normalMinutes = 5) {
    this.normalMs = normalMinutes * 60_000;
    this.fast = false;
    this.lastSourceTime = null;
    this.lastAdvanceAt = null;
    this.failures = 0;
  }
  get intervalMs() { return this.fast ? 60_000 : this.normalMs; }
  observe(sample, now = Date.now()) {
    if (!sample || sample.stale || !Number.isFinite(sample.sourceTime)) {
      this.fail(now); return;
    }
    const advanced = this.lastSourceTime === null || sample.sourceTime > this.lastSourceTime;
    if (advanced) {
      this.lastSourceTime = sample.sourceTime;
      this.lastAdvanceAt = now;
    }
    if (sample.charging?.state === 0 || sample.charging?.state === 2) {
      this.fast = false; this.failures = 0; return;
    }
    if (sample.charging?.state === 1 && advanced) {
      this.fast = true; this.failures = 0; return;
    }
    if (this.fast && now - this.lastAdvanceAt >= 10 * 60_000) this.fast = false;
    if (sample.charging?.state !== 1) this.fail(now);
    else this.failures = 0;
  }
  fail(now = Date.now()) {
    this.failures += 1;
    if (this.failures >= 3 || (this.lastAdvanceAt !== null && now - this.lastAdvanceAt >= 10 * 60_000)) this.fast = false;
  }
}
