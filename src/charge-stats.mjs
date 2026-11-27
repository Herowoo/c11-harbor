export function capacityFactor(value) {
  const factor = Number(value ?? 0.94);
  if (!Number.isFinite(factor) || factor <= 0 || factor > 1) {
    throw new Error('BATTERY_CAPACITY_FACTOR must be greater than 0 and at most 1');
  }
  return factor;
}

const validSoc = value => Number.isFinite(value) && value >= 0 && value <= 100;

export function chargeStats(events, month, factor) {
  const points = [];
  const sites = new Map();
  let previous;
  for (const event of events) {
    const prior = previous;
    previous = event;
    if (!event.day.startsWith(month)) continue;
    if (Number.isFinite(event.latitude) && Number.isFinite(event.longitude)) {
      const key = `${event.longitude.toFixed(3)},${event.latitude.toFixed(3)}`;
      const site = sites.get(key) ?? { coordinate: key, count: 0, energyKwh: 0, measuredCount: 0 };
      site.count++;
      if (Number.isFinite(event.energyKwh)) { site.energyKwh += event.energyKwh; site.measuredCount++; }
      sites.set(key, site);
    }
    if (!prior?.confirmed || !event.confirmed || !Number.isFinite(event.energyKwh) ||
        !validSoc(prior.endSoc) || !validSoc(event.endSoc) ||
        !Number.isFinite(prior.endMileage) || !Number.isFinite(event.endMileage)) continue;
    const km = event.endMileage - prior.endMileage;
    const energy = event.energyKwh + 69.9 * factor * (prior.endSoc - event.endSoc) / 100;
    if (km <= 0 || energy <= 0) continue;
    points.push({ day: event.day, endedAt: event.endedAt, km: Math.round(km * 10) / 10,
      rate: Math.round(energy / km * 1000) / 10 });
  }
  return { factor, points, sites: [...sites.values()].reverse().map(site => ({ ...site,
    energyKwh: site.measuredCount ? Math.round(site.energyKwh * 10) / 10 : null })) };
}
