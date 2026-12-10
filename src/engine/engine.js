// Decides which alarms the night operator needs to see.
//
// Every alarm ends up in exactly one incident. Alarms are grouped per zone into
// "episodes" by what explains them:
//   threat   - a burst, an early warning, or nothing else explains it
//   patrol   - a guard's tag was heard there at the time
//   weather  - wind shaking several zones at once, or heavy rain
//   disabled - the zone is switched off for maintenance
// A threat episode is classified with the camera's help; the camera can confirm
// a person or identify an animal, but "camera sees nothing" never clears a burst.
// Classifications only ever escalate once the operator has been shown something.
import { SiteState } from './site-state.js';
import { findBurst, findEarlyWarning, explainPatrol, explainWeather } from './explain.js';
import { toSiteIso, siteClock } from '../util/time.js';

const RANK = { nuisance: 0, operator_review: 1, intrusion: 2 };
const OPERATOR_FACING = new Set(['intrusion', 'operator_review', 'sensor_fault']);
const sec = (s) => s * 1000;
const CAMERA_STALE_MS = sec(90);
const UPDATE_THROTTLE_MS = sec(30);
const MAX_HEARTBEAT_IDS = 50;

export class Engine {
  /**
   * @param {object} o
   * @param {object} o.site       from buildSite()
   * @param {object} o.rules      config/site.json
   * @param {object} [o.cameras]  { request(zone, {priority}) -> Promise<result|null> }
   * @param {Function} [o.onIncident]  called with (incident, detail) whenever an incident is opened or changes
   */
  constructor({ site, rules, cameras = null, onIncident = () => {}, runId = Date.now().toString(36) }) {
    this.site = site;
    this.rules = rules;
    this.cameras = cameras;
    this.onIncident = onIncident;
    this.runId = runId;
    this.state = new SiteState(site);
    this.now = 0;
    this.pending = [];
    this.episodes = new Map();
    this.faults = new Map();
    this.incidents = new Map();
    this.seq = 0;
    this.lastPrune = 0;
    this.counts = { alarms: 0, messages: 0 };
  }

  get offset() { return this.rules.timezoneOffset || '+05:30'; }

  /** Apply edited site rules from the next alarm on; incidents already raised keep their class. */
  setRules(rules) { this.rules = rules; }

  /**
   * The feed reconnected. The live stream resumes where the night is now, so
   * feed time can jump past the gap; controller silence is measured from the
   * first message after the reconnect, not across a gap we never saw.
   */
  feedResumed() { this.resumePending = true; }

  handle(e) {
    if (!Number.isFinite(e?.t)) return;
    if (this.resumePending) { this.resumedAt = e.t; this.resumePending = false; }
    this.firstMessageAt ??= e.t;
    if (e.kind !== 'alarm') this.lastNonAlarmId = e.id;
    this.counts.messages++;
    this.now = Math.max(this.now, e.t);
    switch (e.kind) {
      case 'weather': this.state.addWeather(e); break;
      case 'tag': this.state.addTag(e); break;
      case 'heartbeat': this.#onHeartbeat(e); break;
      case 'alarm': this.#onAlarm(e); break;
      default: break;
    }
    this.tick();
  }

  /** Advance feed time: settle waiting alarms, close quiet episodes, watch controller heartbeats. */
  tick(now = this.now) {
    const settleMs = sec(this.rules.episode.settleSec);
    const ready = this.pending.filter((a) => !a.assigned && now - a.t >= settleMs);
    this.pending = this.pending.filter((a) => !a.assigned && now - a.t < settleMs);
    for (const a of ready.sort((x, y) => x.t - y.t)) this.#assign(a);

    for (const [key, ep] of this.episodes) {
      if (now - ep.lastT > sec(this.rules.episode.gapSec)) this.#close(key, ep);
      else if (ep.dirty && now - ep.lastPostedAt >= UPDATE_THROTTLE_MS) this.#post(ep.incident, ep);
    }

    this.#checkControllerSilence(now);

    if (now - this.lastPrune > sec(60)) {
      this.state.prune(now);
      this.lastPrune = now;
    }
  }

  /** Close every open episode (end of a replay) so final alarm lists are sent. */
  flush() {
    this.#settlePending();
    for (const [key, ep] of this.episodes) this.#close(key, ep);
  }

  /**
   * Classify alarms still inside their settle window. Feed time only moves when
   * messages arrive, so once the feed ends or goes quiet they would otherwise
   * wait for ever and never reach the operator or the sink.
   */
  #settlePending() {
    const waiting = this.pending.filter((a) => !a.assigned).sort((x, y) => x.t - y.t);
    this.pending = [];
    for (const a of waiting) this.#assign(a);
  }

  /**
   * Send every incident with unsent changes now, ignoring the update throttle.
   * Feed time only moves when messages arrive, so when the feed goes quiet
   * (end of the night, or an outage) this makes sure the last alarm lists go out.
   */
  sendPending() {
    this.#settlePending();
    for (const ep of this.episodes.values()) {
      if (ep.dirty && ep.incident) {
        ep.incident.public.updated_at = toSiteIso(this.now, this.offset);
        ep.incident.detail.alarmCount = ep.alarms.length;
        this.#post(ep.incident, ep);
      }
    }
  }

  snapshot() {
    return {
      now: this.now,
      weather: this.state.weatherAt(this.now),
      zoneHealth: Object.fromEntries(this.state.zoneHealth),
      incidents: [...this.incidents.values()].map((x) => ({ ...x.public, detail: x.detail })),
      counts: this.counts,
    };
  }

  // ---------------------------------------------------------------- alarms

  #onAlarm(e) {
    const alarm = { id: e.id, t: e.t, zone: e.zone, level: e.level, controller: e.controller, assigned: null };
    this.counts.alarms++;
    this.state.addAlarm(alarm);

    const recent = this.state.zoneAlarms(alarm.zone, alarm.t - sec(this.rules.burst.windowSec), alarm.t);
    const burst = findBurst(recent, this.rules);
    if (burst) {
      const ep = this.#moveToThreat(alarm.zone, burst.alarms);
      ep.burst = burst;
      this.#ensureCamera(ep, 2);
      this.#evaluate(ep);
      return;
    }

    const early = findEarlyWarning(recent, this.rules);
    if (early && !explainPatrol(alarm, this.state, this.rules)) {
      const ep = this.#moveToThreat(alarm.zone, early.alarms);
      ep.early = early;
      this.#ensureCamera(ep, 2);
      this.#evaluate(ep);
      return;
    }

    this.pending.push(alarm);
  }

  #assign(alarm) {
    if (alarm.assigned) return;
    const zone = alarm.zone;
    if (this.rules.alwaysEscalate?.zones?.includes(zone)) {
      // Site rule: no filtering here. Still work out the likely cause so the
      // operator can judge it quickly.
      const ep = this.#episode(zone, 'threat', alarm.t);
      ep.forced = true;
      const patrol = explainPatrol(alarm, this.state, this.rules);
      const weather = !patrol && explainWeather(alarm, this.state, this.rules);
      // The latest alarm decides: one unexplained hit means we no longer claim a likely cause.
      ep.likely = patrol ? { cause: 'patrol', reason: patrol } : weather ? { cause: 'weather', reason: weather } : null;
      this.#addAlarm(ep, alarm, null);
      return;
    }
    if (this.state.zoneHealth.get(zone) === 'DISABLED') {
      this.#addAlarm(this.#episode(zone, 'disabled', alarm.t), alarm, `${zone} is disabled for maintenance`);
      return;
    }
    const patrol = explainPatrol(alarm, this.state, this.rules);
    if (patrol) { this.#addAlarm(this.#episode(zone, 'patrol', alarm.t), alarm, patrol); return; }
    const weather = explainWeather(alarm, this.state, this.rules);
    if (weather) { this.#addAlarm(this.#episode(zone, 'weather', alarm.t), alarm, weather); return; }
    this.#addAlarm(this.#episode(zone, 'threat', alarm.t), alarm, `nothing explains a level ${alarm.level} hit`);
  }

  #moveToThreat(zone, alarms) {
    const ep = this.#episode(zone, 'threat', alarms[0].t);
    for (const a of alarms) {
      if (a.assigned === ep.key) continue;
      if (a.assigned) {
        const prev = this.episodes.get(a.assigned);
        if (prev) {
          prev.alarms = prev.alarms.filter((x) => x.id !== a.id);
          prev.dirty = true;
        }
      }
      this.#addAlarm(ep, a, null, false);
    }
    return ep;
  }

  #episode(zone, bucket, t) {
    const key = `${zone}|${bucket}`;
    const existing = this.episodes.get(key);
    if (existing && t - existing.lastT <= sec(this.rules.episode.gapSec)) return existing;
    if (existing) this.#close(key, existing);
    const ep = {
      key, zone, bucket, alarms: [], reasons: [], firstT: t, lastT: t,
      burst: null, early: null, forced: false,
      camera: { state: 'idle', result: null, at: 0 },
      incident: null, dirty: false, lastPostedAt: 0,
    };
    this.episodes.set(key, ep);
    return ep;
  }

  #addAlarm(ep, alarm, reason, evaluate = true) {
    alarm.assigned = ep.key;
    ep.alarms.push(alarm);
    ep.alarms.sort((a, b) => a.t - b.t);
    ep.firstT = Math.min(ep.firstT, alarm.t);
    ep.lastT = Math.max(ep.lastT, alarm.t);
    if (reason && !ep.reasons.includes(reason)) ep.reasons.push(reason);
    if (evaluate) this.#evaluate(ep);
  }

  // ---------------------------------------------------------------- decisions

  #evaluate(ep) {
    if (!ep.alarms.length) return;
    let decision;
    switch (ep.bucket) {
      case 'patrol': decision = { classification: 'nuisance', cause: 'patrol', why: ep.reasons[0] }; break;
      case 'weather': decision = { classification: 'nuisance', cause: 'weather', why: ep.reasons[0] }; break;
      case 'disabled': decision = { classification: this.rules.health.disabledZoneAlarms || 'nuisance', cause: 'unknown', why: ep.reasons[0] }; break;
      default: decision = this.#decideThreat(ep);
    }
    if (!decision) return; // waiting for the camera

    const prev = ep.incident?.public;
    if (prev && RANK[decision.classification] < RANK[prev.classification]) {
      decision = { ...decision, classification: prev.classification, cause: prev.cause };
    }
    this.#upsert(ep, decision);
  }

  #decideThreat(ep) {
    const cam = ep.camera;
    const covered = (this.site.camerasByZone.get(ep.zone) || []).length > 0;

    if (ep.burst) {
      const camNote = this.#cameraNote(ep, covered);
      const seen = cam.state === 'done' ? cam.result?.label : null;
      return {
        classification: 'intrusion',
        cause: seen === 'person' ? 'person' : 'unknown',
        why: `${ep.burst.reason}. ${camNote}`,
      };
    }

    // Unexplained alarms: look with the camera before deciding, if one can see the zone.
    const stale = cam.state === 'done' && ep.lastT > cam.at && this.now - cam.at > CAMERA_STALE_MS;
    if (covered && (cam.state === 'idle' || stale)) this.#ensureCamera(ep, ep.early || ep.forced ? 2 : 1);
    const floor = ep.early || ep.forced ? 'operator_review' : null;

    if (covered && ep.camera.state === 'pending' && !floor) return null;

    const label = ep.camera.state === 'done' ? ep.camera.result?.label : null;
    const camNote = this.#cameraNote(ep, covered);
    if (label === 'person') {
      // On always-shown zones every alarm gets a camera check, including the
      // patrol walking past. A person on camera where an issued tag is being
      // heard is almost certainly the guard: show it, but as a check.
      if (ep.forced && !ep.early && ep.likely?.cause === 'patrol') {
        const rule = this.rules.alwaysEscalate.reason || `${ep.zone} is on the always-escalate list`;
        return { classification: 'operator_review', cause: 'patrol', why: `${rule}. Likely: ${ep.likely.reason}, so the person on camera is probably the guard. ${camNote}` };
      }
      return { classification: 'intrusion', cause: 'person', why: camNote };
    }
    if (label === 'animal' && !floor) return { classification: 'nuisance', cause: 'animal', why: camNote };
    // The camera API can also report a vehicle. Nothing explains a vehicle at the
    // fence at night, but it may be site traffic, so show it as a check.
    if (label === 'vehicle') return { classification: 'operator_review', cause: 'unknown', why: `Vehicle at the fence. ${camNote}` };
    if (label === 'uncertain' && !ep.forced) {
      return { classification: 'operator_review', cause: 'unknown', why: `Camera cannot tell person from animal. ${camNote}` };
    }

    if (ep.forced && !ep.early) {
      // Always shown, but say what it most likely is so the operator can judge it fast.
      const rule = this.rules.alwaysEscalate.reason || `${ep.zone} is on the always-escalate list`;
      const cause = label === 'animal' ? 'animal' : ep.likely?.cause ?? 'unknown';
      const likely = label === 'animal' ? 'animal on camera' : ep.likely?.reason ?? 'no obvious cause';
      return { classification: 'operator_review', cause, why: `${rule}. Likely: ${likely}. ${camNote}` };
    }

    const maxLevel = Math.max(...ep.alarms.map((a) => a.level));
    const { singleAlarmLevel, repeatCount, repeatMinLevel = 0 } = this.rules.review;
    const meaningful = ep.alarms.filter((a) => a.level >= repeatMinLevel).length;
    const reasons = [];
    if (ep.early) reasons.push(ep.early.reason);
    if (ep.forced) reasons.push(this.rules.alwaysEscalate.reason || `${ep.zone} is on the always-escalate list`);
    if (maxLevel >= singleAlarmLevel) reasons.push(`unexplained hit at level ${maxLevel}`);
    if (meaningful >= repeatCount) reasons.push(`${meaningful} unexplained hits at level ${repeatMinLevel}+`);
    if (floor || reasons.length) {
      return { classification: 'operator_review', cause: label === 'animal' ? 'animal' : 'unknown', why: `${reasons.join('; ')}. ${camNote}` };
    }
    return { classification: 'nuisance', cause: 'unknown', why: `single weak hit (level ${maxLevel}), nothing on camera. ${camNote}` };
  }

  #cameraNote(ep, covered) {
    const cam = ep.camera;
    if (!covered) return `No camera covers ${ep.zone}.`;
    if (cam.state === 'pending') return 'Camera moving to look.';
    if (cam.state !== 'done' || !cam.result) return 'No camera reading.';
    const r = cam.result;
    if (r.status === 'late') return `Camera ${r.camera ?? ''} answered too late to judge this alarm.`.replace('  ', ' ');
    if (r.status && r.status !== 'ok') return r.status === 'unavailable' ? 'Camera unavailable.' : `Camera ${r.camera ?? ''} gave no reading (${r.status}).`.replace('  ', ' ');
    if (r.label === 'none') return `Camera ${r.camera} sees nobody${ep.burst ? ', so check the fence in person' : ''}.`;
    if (r.label === 'uncertain') {
      return `Camera ${r.camera} unsure: person on ${r.counts?.person ?? '?'} and animal on ${r.counts?.animal ?? '?'} of ${r.readings} readings.`;
    }
    return `Camera ${r.camera}: ${r.label} (${r.confidence.toFixed(2)}).`;
  }

  #ensureCamera(ep, priority) {
    if (!this.cameras) { ep.camera = { state: 'done', result: { status: 'unavailable' }, at: this.now }; return; }
    if (!(this.site.camerasByZone.get(ep.zone) || []).length) return;
    if (ep.camera.state === 'pending') return;
    if (ep.camera.state === 'done' && this.now - ep.camera.at <= CAMERA_STALE_MS && !(ep.burst && ep.camera.result?.label !== 'person')) return;
    ep.camera = { ...ep.camera, state: 'pending', requestedAt: this.now };
    // Readings must come from after the zone's first alarm. Camera timestamps are
    // feed time to the whole second, so allow a few seconds either side.
    Promise.resolve(this.cameras.request(ep.zone, { priority, notBefore: ep.firstT - sec(5) }))
      .catch(() => ({ status: 'error' }))
      .then((result) => {
        // A reading that comes back long after the zone's last alarm (a camera
        // stuck behind a queue) shows the fence as it is now, not what caused the
        // alarm, so it must not turn an old single hit into an intrusion. Bursts
        // are intrusions anyway and keep any late reading.
        const late = !ep.burst && this.now - ep.lastT > sec(this.rules.episode.gapSec);
        ep.camera = {
          state: 'done',
          result: late ? { status: 'late', camera: result?.camera } : result || { status: 'unavailable' },
          at: this.now,
        };
        this.#evaluate(ep);
      });
  }

  // ---------------------------------------------------------------- incidents

  #upsert(ep, decision) {
    const camera = this.#cameraField(ep);
    const pub = {
      incident_id: ep.incident?.public.incident_id ?? this.#nextId(),
      opened_at: ep.incident?.public.opened_at ?? toSiteIso(this.now, this.offset),
      updated_at: toSiteIso(this.now, this.offset),
      classification: decision.classification,
      cause: decision.cause,
      zones: [ep.zone],
      alarm_ids: ep.alarms.map((a) => a.id),
      ...(camera ? { camera } : {}),
      summary: this.#summary(ep, decision),
    };
    const prev = ep.incident?.public;
    const material = !prev || prev.classification !== pub.classification || prev.cause !== pub.cause
      || JSON.stringify(prev.camera) !== JSON.stringify(pub.camera);
    const changed = material || prev.alarm_ids.length !== pub.alarm_ids.length;
    if (!changed) return;

    const detail = {
      reason: decision.why,
      bucket: ep.bucket,
      firstAlarmAt: toSiteIso(ep.firstT, this.offset),
      lastAlarmAt: toSiteIso(ep.lastT, this.offset),
      maxLevel: Math.max(...ep.alarms.map((a) => a.level)),
      alarmCount: ep.alarms.length,
      operatorFacing: OPERATOR_FACING.has(pub.classification),
      nearestGuard: OPERATOR_FACING.has(pub.classification) ? this.#nearestGuard(ep.zone) : null,
    };
    ep.incident = { public: pub, detail };
    this.#bump(ep.incident);
    this.incidents.set(pub.incident_id, ep.incident);

    if (material || this.now - ep.lastPostedAt >= UPDATE_THROTTLE_MS) this.#post(ep.incident, ep);
    else ep.dirty = true;
  }

  #post(incident, ep) {
    if (!incident) return;
    if (ep) {
      // Refresh alarm list in case alarms moved to another episode since the last decision.
      incident.public.alarm_ids = ep.alarms.map((a) => a.id);
      if (!ep.alarms.length) {
        // Every alarm was regrouped into a possible intrusion on this zone: say so,
        // rather than keep a summary that counts alarms this record no longer has.
        incident.public.summary = `${ep.zone}: alarms regrouped into a possible intrusion on ${ep.zone}; see that incident.`;
        incident.detail.alarmCount = 0;
      }
      this.#bump(incident);
      ep.dirty = false;
      ep.lastPostedAt = this.now;
    }
    this.onIncident(incident.public, incident.detail);
  }

  #close(key, ep) {
    this.episodes.delete(key);
    if (ep.alarms.length && !ep.incident) {
      // Still waiting on a camera that never answered: decide without it.
      ep.camera = { state: 'done', result: ep.camera.result || { status: 'timeout' }, at: this.now };
      this.#evaluate(ep);
    }
    if (ep.incident && (ep.dirty || ep.incident.public.alarm_ids.length !== ep.alarms.length)) {
      ep.incident.public.updated_at = toSiteIso(this.now, this.offset);
      ep.incident.detail.alarmCount = ep.alarms.length;
      this.#post(ep.incident, ep);
    }
  }

  #cameraField(ep) {
    const r = ep.camera.state === 'done' ? ep.camera.result : null;
    // The incident format allows person, animal, vehicle or none; a split vote is described in the summary instead.
    if (!r || !r.camera || (r.status && r.status !== 'ok') || r.label === 'uncertain') return null;
    return { id: r.camera, label: r.label, confidence: Number(r.confidence.toFixed(2)) };
  }

  #summary(ep, d) {
    const n = ep.alarms.length;
    const hits = `${n} alarm${n === 1 ? '' : 's'}`;
    const at = siteClock(ep.firstT, this.offset);
    const r = ep.camera.state === 'done' ? ep.camera.result : null;
    const seen = r?.camera && ['person', 'animal', 'vehicle'].includes(r.label) ? ` ${r.label} on camera ${r.camera}` : '';
    switch (d.classification) {
      case 'intrusion':
        if (ep.burst) return `Possible intrusion at ${ep.zone} from ${at}: ${ep.burst.alarms.length} strong hits in quick succession${seen ? ',' + seen : r?.label === 'none' ? `, camera ${r.camera} sees nobody, check the fence` : ''}.`;
        return `Intrusion at ${ep.zone} from ${at}:${seen || ' person on camera'} (${hits}).`;
      case 'operator_review': {
        if (ep.forced && !ep.early) {
          const likely = { patrol: 'probably a guard on patrol', weather: 'probably weather', animal: 'probably an animal' }[d.cause] || 'no obvious cause';
          const label = this.rules.alwaysEscalate.shortLabel || 'always-shown zone';
          return `Check ${ep.zone} from ${at}: ${label}, always shown (${hits}); ${likely}.`;
        }
        return `Check ${ep.zone} from ${at}: ${d.why}`.trim();
      }
      default: {
        const what = { patrol: 'guard patrol', weather: 'weather', animal: 'animal', unknown: 'unexplained weak hit' }[d.cause] || d.cause;
        return `${ep.zone} from ${at}: ${what} (${hits}), not raised.`;
      }
    }
  }

  /** The guard the operator could radio first: closest known tag heard in the last 3 minutes. */
  #nearestGuard(zone) {
    const g = this.state.nearestGuard(zone, this.now, { knownTags: this.rules.patrol.knownTags });
    return g && { tag: g.tag, zone: g.zone, zonesAway: g.zonesAway, heardAt: siteClock(g.t, this.offset) };
  }

  /**
   * Stamp an incident change with a number that only goes up. The time alone
   * cannot order versions: alarms can be added within the same feed second.
   * The control-room page uses it to keep the newest copy.
   */
  #bump(incident) {
    this.version = (this.version || 0) + 1;
    incident.detail.version = this.version;
  }

  #nextId() {
    this.seq += 1;
    return `inc-${this.runId}-${String(this.seq).padStart(4, '0')}`;
  }

  // ---------------------------------------------------------------- health

  #onHeartbeat(e) {
    this.state.lastHeartbeat.set(e.controller, { t: e.t, id: e.id });
    this.#resolveFault(`ctrl:${e.controller}`, e);

    for (const [zone, s] of Object.entries(e.states)) {
      this.state.zoneHealth.set(zone, s);
      if (s !== 'OK' && s !== 'DISABLED') this.#openFault(zone, [zone], `${zone} reporting ${s}`, e);
      else this.#resolveFault(zone, e);
    }
  }

  #checkControllerSilence(now) {
    // Every controller on the site map must send heartbeats, including one that
    // has been silent since the start of the night (or both of them are).
    if (this.firstMessageAt === undefined) return;
    const limit = sec(this.rules.health.heartbeatTimeoutSec);
    const controllers = [...new Set(this.site.zoneIds.map((z) => this.site.zones.get(z).controller))];
    for (const controller of controllers) {
      const hb = this.state.lastHeartbeat.get(controller);
      const since = Math.max(hb?.t ?? this.firstMessageAt, this.resumedAt ?? -Infinity);
      if (now - since > limit) {
        const zones = this.site.zoneIds.filter((z) => this.site.zones.get(z).controller === controller);
        const what = hb
          ? `controller ${controller} has gone silent (no heartbeat for ${Math.round((now - hb.t) / 1000)}s)`
          : `controller ${controller} has sent no heartbeat at all`;
        // The fault's evidence is the controller's last heartbeat or, if it never
        // sent one, the latest non-alarm message. Never an alarm: each alarm
        // belongs to exactly one incident.
        const id = hb?.id ?? this.lastNonAlarmId;
        if (id) this.#openFault(`ctrl:${controller}`, zones, what, { id, t: now });
      }
    }
  }

  #openFault(key, zones, what, msg) {
    const existing = this.faults.get(key);
    if (existing) {
      if (existing.public.alarm_ids.length < MAX_HEARTBEAT_IDS && !existing.public.alarm_ids.includes(msg.id)) {
        existing.public.alarm_ids.push(msg.id);
        this.#bump(existing);
      }
      return;
    }
    const since = siteClock(this.now, this.offset);
    const incident = {
      public: {
        incident_id: this.#nextId(),
        opened_at: toSiteIso(this.now, this.offset),
        updated_at: toSiteIso(this.now, this.offset),
        classification: 'sensor_fault',
        cause: 'unknown',
        zones,
        alarm_ids: [msg.id],
        summary: `Sensor fault: ${what} since ${since}. Fence there is not being watched.`,
      },
      detail: { reason: what, bucket: 'fault', operatorFacing: true, since: toSiteIso(this.now, this.offset), nearestGuard: this.#nearestGuard(zones[0]) },
    };
    this.#bump(incident);
    this.faults.set(key, incident);
    this.incidents.set(incident.public.incident_id, incident);
    this.onIncident(incident.public, incident.detail);
  }

  #resolveFault(key, msg) {
    const incident = this.faults.get(key);
    if (!incident) return;
    this.faults.delete(key);
    const mins = Math.max(1, Math.round((this.now - Date.parse(incident.public.opened_at)) / 60000));
    incident.public.updated_at = toSiteIso(this.now, this.offset);
    if (!incident.public.alarm_ids.includes(msg.id)) incident.public.alarm_ids.push(msg.id);
    incident.public.summary = incident.public.summary.replace('Fence there is not being watched.', `Recovered at ${siteClock(this.now, this.offset)} after about ${mins} min.`);
    incident.detail.resolvedAt = toSiteIso(this.now, this.offset);
    this.#bump(incident);
    this.onIncident(incident.public, incident.detail);
  }
}
