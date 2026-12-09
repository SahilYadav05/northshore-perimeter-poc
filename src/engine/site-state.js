// Rolling picture of the site in feed time: recent weather, where patrol tags
// have been heard, recent alarms per zone and the health of every zone.

const KEEP_MS = 10 * 60 * 1000;

export class SiteState {
  constructor(site) {
    this.site = site;
    this.weather = [];            // [{t, windKmh, gustKmh, dirDeg, rainMmH}]
    this.tags = new Map();        // zone -> [{t, tag, rssi}]
    this.alarms = [];             // [{id, t, zone, level}] across all zones, time ordered-ish
    this.zoneHealth = new Map();  // zone -> 'OK' | 'DISABLED' | other fault state
    this.lastHeartbeat = new Map(); // controller -> {t, id}
  }

  addWeather(e) { this.weather.push(e); }
  addTag(e) { (this.tags.get(e.zone) || this.tags.set(e.zone, []).get(e.zone)).push(e); }
  addAlarm(e) { this.alarms.push(e); }

  /** Strongest gust reported in [t - lookbackMs, t + aheadMs]. */
  maxGust(t, lookbackMs = 90000, aheadMs = 5000) {
    let max = null;
    for (const w of this.weather) {
      if (w.t >= t - lookbackMs && w.t <= t + aheadMs) max = Math.max(max ?? 0, w.gustKmh);
    }
    return max;
  }

  /** Latest weather reading at or before t (or the first one after, at start-up). */
  weatherAt(t) {
    let best = null;
    for (const w of this.weather) if (w.t <= t) best = w;
    return best ?? this.weather[0] ?? null;
  }

  /** Tags heard in `zone` within +/- windowMs of t. */
  tagsNear(zone, t, windowMs) {
    return (this.tags.get(zone) || []).filter((x) => Math.abs(x.t - t) <= windowMs);
  }

  /** Distinct other zones with an alarm within +/- windowMs of t. */
  otherZonesAlarming(zone, t, windowMs) {
    const zones = new Set();
    for (const a of this.alarms) if (a.zone !== zone && Math.abs(a.t - t) <= windowMs) zones.add(a.zone);
    return zones;
  }

  /** This zone's alarms with t in [from, to], oldest first. */
  zoneAlarms(zone, from, to) {
    return this.alarms.filter((a) => a.zone === zone && a.t >= from && a.t <= to).sort((a, b) => a.t - b.t);
  }

  prune(now) {
    const cutoff = now - KEEP_MS;
    this.weather = this.weather.filter((w) => w.t >= cutoff);
    this.alarms = this.alarms.filter((a) => a.t >= cutoff);
    for (const [zone, list] of this.tags) this.tags.set(zone, list.filter((x) => x.t >= cutoff));
  }
}
