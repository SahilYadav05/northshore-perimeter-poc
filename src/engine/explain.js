// Pure rules: why might this alarm have happened?
// Each returns a short human-readable reason, or null when it doesn't apply.

const sec = (s) => s * 1000;

/** Strong hits on one zone at a fast, steady rhythm, ending with the newest alarm. */
export function findBurst(zoneAlarms, rules) {
  const { minAlarms, windowSec, maxGapSec, minMedianLevel } = rules.burst;
  const run = trailingRun(zoneAlarms, maxGapSec, windowSec);
  if (run.length < minAlarms) return null;
  const med = median(run.map((a) => a.level));
  if (med < minMedianLevel) return null;
  const span = Math.round((run.at(-1).t - run[0].t) / 1000);
  return { alarms: run, reason: `${run.length} strong hits in ${span}s on one zone (median level ${med}), a cutting or climbing rhythm` };
}

/** Two strong hits close together: warn before a full burst forms. */
export function findEarlyWarning(zoneAlarms, rules) {
  const { minAlarms, windowSec, minLevel } = rules.earlyWarning;
  const run = trailingRun(zoneAlarms, windowSec, windowSec);
  const strong = run.filter((a) => a.level >= minLevel);
  if (strong.length < minAlarms) return null;
  return { alarms: run, reason: `${strong.length} strong hits within ${windowSec}s on one zone` };
}

/** A guard's tag heard in this zone, or a neighbour, around the time of the alarm. */
export function explainPatrol(alarm, state, rules) {
  const { sameZoneWindowSec, adjacentZoneWindowSec, knownTags } = rules.patrol;
  // Only tags the site has issued count; an unknown tag near an alarm explains nothing.
  const known = (x) => !knownTags || knownTags.includes(x.tag);
  const here = state.tagsNear(alarm.zone, alarm.t, sec(sameZoneWindowSec)).filter(known);
  if (here.length) return `patrol tag ${unique(here.map((x) => x.tag)).join(', ')} heard in ${alarm.zone}`;
  for (const n of state.site.neighbours.get(alarm.zone) || []) {
    const near = state.tagsNear(n, alarm.t, sec(adjacentZoneWindowSec)).filter(known);
    if (near.length) return `patrol tag ${unique(near.map((x) => x.tag)).join(', ')} heard next door in ${n}`;
  }
  return null;
}

/** Wind gusts shaking several zones at once, or heavy rain. */
export function explainWeather(alarm, state, rules) {
  const w = rules.weather;
  const gust = state.maxGust(alarm.t);
  if (gust != null && gust >= w.gustKmh) {
    const others = state.otherZonesAlarming(alarm.zone, alarm.t, sec(w.simultaneousWindowSec));
    if (others.size >= w.minOtherZones) {
      return `gusts of ${gust} km/h with ${others.size} other zones alarming at the same moment`;
    }
  }
  const now = state.weatherAt(alarm.t);
  if (now && now.rainMmH >= w.rainMmH && alarm.level < w.rainMaxLevel) {
    return `rain at ${now.rainMmH} mm/h and a weak hit (level ${alarm.level})`;
  }
  return null;
}

// Alarms at the end of the list where each gap is <= maxGapSec and the whole run fits in windowSec.
function trailingRun(alarms, maxGapSec, windowSec) {
  if (!alarms.length) return [];
  const run = [alarms.at(-1)];
  for (let i = alarms.length - 2; i >= 0; i--) {
    const a = alarms[i];
    if (run[0].t - a.t > sec(maxGapSec)) break;
    if (alarms.at(-1).t - a.t > sec(windowSec)) break;
    run.unshift(a);
  }
  return run;
}

function median(xs) {
  const s = [...xs].sort((a, b) => a - b);
  const m = Math.floor(s.length / 2);
  return s.length % 2 ? s[m] : Math.round((s[m - 1] + s[m]) / 2);
}

const unique = (xs) => [...new Set(xs)];
