# Northshore Plant 2: perimeter alarm triage (proof of concept)

On a windy night Plant 2's fence raises 300 or more alarms and the night operator has stopped trusting them. This service watches the same feeds, decides which alarms are real, points a camera to check, and shows the operator only what needs him: on a fence map, with the reason and who to radio.

Every alarm still ends up in exactly one incident sent to `INCIDENT_SINK_URL`. Nuisance alarms are recorded, not hidden.

## Run it

The service reads three settings from the environment:

| Variable | What it is |
|---|---|
| `SANDBOX_URL` | Base address of the site's integration host |
| `INCIDENT_SINK_URL` | Where incidents are POSTed |
| `PORT` | Port for the control-room view |

**Docker** (what the evaluation uses):

```sh
docker build -t northshore-poc .
docker run --rm -p 8080:8080 \
  -e SANDBOX_URL=https://<sandbox-host>/c/<id> \
  -e INCIDENT_SINK_URL=https://<sandbox-host>/c/<id>/sink/incidents \
  -e PORT=8080 \
  northshore-poc
```

Then open `http://localhost:8080`. Or copy `.env.example` to `.env`, fill it in and run `docker compose up --build`.

The image downloads nothing when it runs. It only talks to `SANDBOX_URL` and `INCIDENT_SINK_URL`, as on Northshore's isolated network. It runs as a non-root user and reports its health on `/healthz`.

**Without Docker** (Node 22 or later):

```sh
npm ci
node --env-file=.env src/main.js
npm test
```

### Rehearsing a past night

Set `FEED_PATH` to a history replay instead of the live stream. The cameras follow the replay, so the whole system is exercised:

```sh
FEED_PATH='/v1/history?from=2026-12-07T00:40:00%2B05:30&to=2026-12-07T01:00:00%2B05:30&speed=10' \
  node --env-file=.env src/main.js
```

## What the operator sees

- **A fence map** drawn from the site plan. Zones turn red for an intrusion, amber for a check and purple for a sensor fault. Cameras show where they are pointing, and guards show where their tags were last heard.
- **Needs attention**: intrusions, checks and sensor faults, newest first. Each shows:
  - the reason for the alert;
  - the nearest guard and gate;
  - the site's own response steps ("Radio the patrol pair or a gate guard…"; on intrusions, "call the shift supervisor, Anil Rao and the police").

  The operator can acknowledge an alert. An acknowledged alert comes back if it escalates.
- **Held back tonight**: how many alarms never reached him, by cause (weather, patrol, animals, weak hits), with the list one click away.
- An optional tone for new intrusions.

Everything is served locally: no CDN, no map tiles, no fonts from the internet.

## How it decides

Alarms are grouped per zone into incidents by what explains them. Each incident gets a classification, a cause and a one-line reason.

| Situation | Decision |
|---|---|
| 3+ strong hits on one zone, each ≤ 12 s apart: the rhythm of cutting or climbing | **intrusion** at once. The camera can add "person", but **"camera sees nobody" never clears it** (the Z24 cut showed nothing on camera in one test). |
| 2 strong hits within 12 s | **operator_review** straight away, before a full burst forms |
| Any alarm on **Z19–Z23** (tank-farm stretch) | Always shown, as Northshore's insurer requires. The likely cause is still shown, e.g. "probably a guard on patrol". |
| An issued patrol tag (G-01…G-08, S-01) heard in that zone or next door | nuisance: patrol |
| Gusts ≥ 35 km/h with 2+ other zones alarming at the same moment, or heavy rain with a weak hit | nuisance: weather |
| Anything else | Camera checks (6 readings, majority vote). **Person** → intrusion. **Animal** → nuisance. **Unsure** (person and animal both seen without a 2:1 majority) → operator_review. **Nothing**: raised only if strong (level ≥ 60) or repeated, or if no camera covers the zone. |
| Zone reporting anything but OK/DISABLED, or a controller silent for 35 s | **sensor_fault**, updated when it recovers |

An incident the operator has been shown is never downgraded. Every threshold lives in [`config/site.json`](config/site.json).

## Changing site rules

Site-specific behaviour is configuration, not code:

| To do this | Edit this in [`config/site.json`](config/site.json) |
|---|---|
| Always show another stretch of fence | add zones to `alwaysEscalate.zones` |
| Issue a new patrol tag | add it to `patrol.knownTags` |
| Change the operator's response steps | `procedure` |
| Tune wind, rain, burst rhythm or camera voting | `weather`, `burst`, `earlyWarning`, `camera` |

Restart the service to apply. The tests cover the rules, so `npm test` checks a change.

## What we learned from the site data

Seven recorded nights (1–7 December) were replayed and studied before any rules were written.

- **The east controller (B), added last year, does not follow the documented protocol.** It uses its own field names, zone references `E-01…E-08` (for Z19–Z26), epoch-second time and a 0–1 intensity. Both formats are normalised to zones Z01–Z32 and a 0–100 level.
- **Controller A's clock runs about 190 s slow.** All decisions use the gateway's receive time.
- **Zone states include `NO_RESP`**, which the protocol document does not list. Z03 went blind for 6 minutes on 1 Dec; the guard-room register calls it a "fault light".
- **Wind** shakes the sea-facing fence (Z09–Z18) in synchronised gusts: one hit per zone, many zones at once, about once a minute.
- **Monkeys** stay at the tree line (Z14–Z16). They fire repeatedly, 20–40 s apart, at levels as high as a person, so the level alone cannot separate them.
- **Both real intrusions** (the Z24 cut on 2 Dec, and the person at Z12 on 6 Dec during a gale) were 5 strong hits 7–8 s apart.
- **The gateway drops WebSocket connections about every 45 s.** The client reconnects within ~100 ms and de-duplicates by message id.
- **Camera readings are noisy.** At night the person at Z12 read 0.57. Monkeys occasionally read as "person" at ~0.5, hence the majority vote.

## Results on the recorded nights

Each night, 22:00–04:00 on 1–7 December, was replayed through the final code from `/v1/history` at 20× with the live cameras (`tools/rehearse.mjs`).

| Night | Alarms | Shown to operator (Z19–Z23 insurer rule) | Held back | Other cards |
|---|---|---|---|---|
| 1 Dec | 83 | 11 (11) | 72 | Z03 sensor fault, raised 03:12, cleared 03:18 |
| 2 Dec | 75 | 20 (9) | 55 | **Z24 intrusion**, person on C7; Z14 camera unsure |
| 3 Dec | 85 | 6 (6) | 79 | – |
| 4 Dec (gale) | 255 | 15 (15) | 240 | – |
| 5 Dec (rain) | 246 | 49 (44) | 197 | Z15 strong hits, camera sees nobody |
| 6 Dec (gale) | 309 | 14 (9) | 295 | **Z12 intrusion**, person on C4 |
| 7 Dec | 97 | 15 (11) | 82 | Z16 strong hits, camera sees nobody |
| **Total** | **1,150** | **130 (105)** | **1,020** | |

- **Both intrusions were raised as intrusions**, 7 s (Z24) and 8 s (Z12) after the first strong hit. Z12 was in 60 km/h gusts.
- **No false intrusions** on any night.
- Outside the insurer's zones, **97.6 % of alarms were held back**. Only the two intrusions, the sensor fault and three tree-line episodes reached the operator. In the three tree-line cases the camera could not see or could not tell, so they were shown as checks rather than assumed to be monkeys.
- The insurer rule accounts for most of what the operator sees: 6–15 alarms on a normal night and 44 on the rain night.
- "Shown to operator" counts alarms. Several alarms in one zone become one card.

## Project layout

```
config/site.json          site rules and tuning
src/main.js               entry point: feed → engine → cameras / sink / view
src/feed/                 gateway client (reconnect, de-dup) and message normalisation
src/engine/               site state, explanation rules, incident engine
src/cameras/              camera queue, looks and majority vote
src/sink/                 incident delivery with retry
src/web/                  HTTP + Server-Sent Events, and the control-room page
test/                     unit tests (node --test)
tools/                    recording, exploration, offline replay and rehearsal scripts
```

## Assumptions and limits

- **Patrol and nuisance alarms.** Anil confirmed that the operator does not need to see alarms from the patrol, the wind or the monkeys, as long as it really is them and a real intrusion cannot hide behind the wind. So only issued tags count as a patrol, and a burst still raises an intrusion with a guard nearby or in a gale.
- **Other always-shown zones.** We asked whether any zones besides Z19–Z23 must always be shown and none were named.
- **Zone 9** (the jetty corner) has no camera. Anil says one is on his list. The service reads the camera list at start-up, so once the camera API lists it, it is used with no code change.
- **Monkeys** are permanent: the trees at Z14–Z16 are protected and cannot be cut.
- **Weather station.** There is one, on the control-room roof, and wind at the fence may differ from the reading there.
- **Thresholds** were tuned on seven nights of December data. The monsoon (June–September) will need re-tuning.
- **Acknowledgements** are stored in the browser, not shared between screens.

## Where AI helped

I built this with Claude (in Claude Code) as a pair programmer. It:
- wrote the scripts that recorded and explored the seven nights of data, and helped me spot the patterns above, such as controller B's format, the slow clock and the burst signature;
- wrote most of the service and its tests to designs we discussed, which I reviewed and merged one pull request at a time;
- drafted this README and the client note, which I edited.

### One place it was wrong, and how I caught it

The first camera check took four readings and went with the most common label. When there was a tie, it picked "person". All the unit tests passed, but they only covered clear majorities.

When we rehearsed whole recorded nights with the live cameras, two monkey episodes at the tree line came out as **intrusions**. Camera C5 had read "person" at 0.46–0.48 on half of its readings and "animal" on the rest, and the tie went to "person". I traced it from the rehearsal output to the voting code.

A person/animal split now needs a 2:1 majority either way. Otherwise the alarm goes to the operator as a check marked "camera unsure", and the camera takes six readings instead of four. The lesson: tests on made-up data were not enough. Replaying real nights end to end is what found it.
