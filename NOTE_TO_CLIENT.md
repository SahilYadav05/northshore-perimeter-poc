# Fence alarms: proof of concept

**To:** Anil Rao, Head of Security, Northshore Chemicals, Plant 2
**From:** Sahil, Cidroy pre-sales · 11 December 2026

## What it does

The proof of concept reads every fence alarm, weather reading and patrol tag, decides which alarms your night operator needs to see, and turns the nearest camera to check. His screen shows the fence with only those alarms. Each one says why it was raised, names the nearest guard and gate, and gives your steps: radio the patrol pair or a gate guard, and for anything serious call the supervisor, you and the police. Every other alarm is still recorded with its cause.

As you asked, alarms from your own patrol, the wind and the monkeys are held back only when the cause is clear. An alarm counts as the patrol only if one of your issued tags (G-01 to G-08, S-01) was heard in that zone or next door at the time. A cutting or climbing pattern is always raised, even in a gale or with a guard nearby. When the camera cannot tell a monkey from a person, the operator sees the alarm.

We replayed your seven recorded nights, 1–7 December, through it:

- **Both real incidents reached the operator within 8 seconds of the first strong hit.** These were the cut at zone 24 on 2 December, which nobody responded to at the time, and the person at zone 12 on 6 December, during 60 km/h gusts.
- **No false intrusions on any night.** Of 1,150 fence alarms, 1,020 never reached the operator. Outside zones 19–23, 98 % were held back as wind, rain, monkeys or your own patrol.
- **Outside zones 19–23, the operator saw only 6 cards in seven nights:** the two intrusions, one sensor fault, and three monkey-zone alarms where the camera could not see or could not tell, so they were shown to be on the safe side.
- **The zone 3 failure on 1 December** was raised as a sensor fault, and cleared when the zone came back.

## Your insurer's condition

Every alarm on zones 19–23 reaches the operator, with no filtering, as your insurer requires. On these nights that added **6–14 alerts on a normal night and 39 on the rain night of 5 December**. Each one is labelled with its likely cause, for example "probably a guard on patrol", so routine ones take seconds to clear. If the insurer would accept these alarms being labelled rather than hidden, it would be worth asking whether patrol and weather alarms there could be shown as a lower priority.

## What is real and what is mocked

**Real:**
- the decision logic, the camera checks and the operator screen;
- the formats of both fence controllers, the weather station, the patrol tags and the camera API, all as your systems send them;
- it runs in one container with no internet access.

**Mocked:**
- everything was tested on Cidroy's simulated copy of your feeds, not on site;
- no link to the PIDS panel itself;
- acknowledgements are kept only in the browser;
- thresholds were tuned on seven December nights only.

## What a first phase needs from Northshore

1. A small server on the site network that can reach the integration gateway and the cameras, and a contact in site IT.
2. The manual for the east controller added last year. It does not follow the documented protocol.
3. Two to four weeks of real alarm history and the guard-room log, to tune for your site, and again before the monsoon.
4. A camera on the jetty corner, zone 9, which you mentioned is on your list. The system will use it as soon as it is added.
5. An hour a week of the night operator's time during the trial.

**Rough timeline: about six weeks.**
- One week to install and connect.
- Three weeks running alongside the current panel, so we can compare against the guard-room log without changing the operator's routine.
- One week of training and go-live.
- Then a monthly tuning review.

## Risks

- **A camera can miss a person.** In one replay of the zone 24 cut it saw nobody. A cutting or climbing pattern is never dismissed because the camera is empty. But a single, weak hit away from zones 19–23 with nothing on camera is held back.
- **Zone 9 has no camera**, so until one is fitted it depends on the fence sensor alone.
- **The monkeys at zones 14–16 are here to stay**, as the trees cannot be cut. Telling them from a person depends on camera C5 at night, so some of them will still reach the operator.
- **Rain and other seasons will behave differently** from December. That is why the trial runs alongside the current panel first.
- **Someone carrying a guard's tag** would make a weak alarm look like a patrol. A cutting or climbing pattern is still raised.
- **Controller A's clock is about three minutes slow.** We work around it, but it should be set from the network.
