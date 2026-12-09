// Feed-time helpers. All engine times are epoch milliseconds of gateway time.

/** ISO 8601 with the site's fixed offset, e.g. 2026-12-05T23:41:12+05:30 */
export function toSiteIso(ms, offset = '+05:30') {
  const sign = offset.startsWith('-') ? -1 : 1;
  const [h, m] = offset.slice(1).split(':').map(Number);
  const shifted = new Date(ms + sign * (h * 60 + m) * 60000);
  return shifted.toISOString().slice(0, 19) + offset;
}

/** HH:MM:SS in site time, for summaries and the operator view. */
export function siteClock(ms, offset = '+05:30') {
  return toSiteIso(ms, offset).slice(11, 19);
}
