# Fence alarms: proof of concept

**To:** Anil Rao, Head of Security, Northshore Chemicals, Plant 2
**From:** Sahil, Cidroy pre-sales · 11 December 2026

## What it does

It reads every fence alarm, weather reading and patrol tag, decides which alarms your night operator needs to see, and turns the nearest camera to check. His screen shows the fence with only those alarms. Each one says why it was raised, names the nearest guard and gate, and gives your steps: radio the patrol pair or a gate guard, and for anything serious call the supervisor, you and the police. Every other alarm is still recorded with its cause.

As you asked, alarms from the wind and the monkeys are held back when the cause is clear. For your patrol, we have assumed that one of your issued tags (G-01 to G-08, S-01) heard in that zone or next door at the time is enough to be sure it is them. Please tell us if you need more than that. A cutting or climbing pattern is always raised, even in a gale or with a guard nearby.

**On your seven recorded nights, 1–7 December:**
- **Both real incidents reached the operator within 8 seconds of the first strong hit, and were marked as intrusions within 16 seconds:** the cut at zone 24 on the night of 2 December and the person at zone 12 on the night of 6 December, in 60 km/h gusts.
- **No false intrusions.** 1,020 of 1,150 alarms never reached the operator.
- **Outside zones 19–23 he saw only 6 cards in seven nights:** the two intrusions, the zone 3 sensor fault on 1 December, and three monkey-zone alarms where the camera could not tell, shown to be on the safe side.

## Your insurer's condition

Every alarm on zones 19–23 reaches the operator unfiltered. That added **6–14 alert cards on a normal night, and 39 cards covering 44 alarms on the rain night of 5 December**. Each is labelled with its likely cause, for example "probably a guard on patrol", so routine ones clear in seconds. It may be worth asking the insurer whether labelled patrol and weather alarms there could be shown at lower priority.

## What is real and what is mocked

- **Real:** the decision logic, camera checks and operator screen; the formats of both fence controllers, the weather station, patrol tags and cameras as your systems send them; one container with no internet access.
- **Mocked:** tested on Cidroy's simulated copy of your feeds, not on site; no link to the PIDS panel itself; acknowledgements kept only in the browser; tuned on seven December nights.

## What a first phase needs from Northshore

1. A small server on the site network that can reach the gateway and the cameras, and a contact in site IT.
2. The manual for the east controller added last year, which does not follow the documented protocol.
3. Two to four weeks of real alarm history and the guard-room log, and again before the monsoon.
4. The camera for the jetty corner, zone 9, that is on your list. It is used as soon as it is added.
5. An hour a week of the night operator's time during the trial.

**Rough timeline: about six weeks.** One week to install and connect; three weeks running alongside the current panel, compared against the guard-room log; one week of training and go-live; then a monthly tuning review.

## Risks

- **A camera can miss a person.** A cutting or climbing pattern is never dismissed because the camera is empty, but a single weak hit outside zones 19–23 with nothing on camera is held back.
- **Zone 9 has no camera** until one is fitted, so it relies on the fence sensor alone.
- **The monkeys at zones 14–16 are here to stay.** When camera C5 cannot tell them from a person at night, the operator still sees them.
- **Rain and other seasons will behave differently** from December, which is why the trial runs alongside the current panel first.
- **Someone carrying a guard's tag** would make a weak alarm look like a patrol. A cutting or climbing pattern is still raised.
- **A zone switched off for maintenance** is a blind spot, so we show its alarms as checks. If they should be held back instead, it is a one-line setting.
- **Controller A's clock is about three minutes slow.** We work around it, but it should be set from the network.
