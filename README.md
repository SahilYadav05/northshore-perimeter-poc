# Northshore Plant 2 perimeter watch

I started with the night operator’s problem. On a windy night the fence can go off hundreds of times, so it’s easy to miss the one alarm that matters. I built a map and a queue for the alarms that need a check. A card shows where the alarm happened, what triggered it, and whom to radio. The service still records the alarms it holds back.

## Run it

Copy [`.env.example`](.env.example) to `.env` and fill in the settings below. Keep the sandbox address in that local file.

| Setting | Value |
| --- | --- |
| `SANDBOX_URL` | Your sandbox base URL |
| `INCIDENT_SINK_URL` | The incident POST endpoint given to you |
| `PORT` | Port for the dashboard, defaults to `8080` |

With Docker Compose:

```sh
docker compose up --build
```

Or run the image directly:

```sh
docker build -t northshore-poc .
docker run --rm --env-file .env -p 8080:8080 northshore-poc
```

Open [the control room](http://localhost:8080) once the service has loaded the site map and camera list. If you choose another port, use it in the browser and update both sides of the Docker port mapping. The container uses the live stream by default. It installs its dependency during the build and uses the configured sandbox and sink at runtime. The map, styles, and scripts are served locally.

To run without Docker, use Node.js 22 or later:

```sh
npm ci
node --env-file=.env src/main.js
```

Run `npm test` to check the controller formats, alarm rules, camera voting, rule reloads, and sink retries. `/healthz` checks whether the web server is up. The dashboard shows the feed connection separately.

## Try a replay

To run the rules and sandbox cameras over a short window and save the results locally, create a `data` folder and run:

```sh
node --env-file=.env tools/rehearse.mjs "2026-12-07T00:40:00+05:30" "2026-12-07T01:00:00+05:30" data/rehearsal.json 10
```

This command writes a local report and sends no incident POSTs. Use one sandbox replay at a time because the cameras follow whichever replay started most recently.

To watch the replay in the dashboard, put the following in a local `.env.replay` file:

```dotenv
FEED_PATH=/v1/history?from=2026-12-07T00:40:00%2B05:30&to=2026-12-07T01:00:00%2B05:30&speed=10
PORT=8081
```

Run `node --env-file=.env --env-file=.env.replay src/main.js` and open [the replay dashboard](http://localhost:8081). This runs the full service, so it posts incidents to the configured sink. For the live stream, start with `.env` alone.

## What the operator sees

The 32-zone fence map shows the latest camera and patrol positions alongside alarm and sensor status. The attention queue puts intrusions first and shows the zone, evidence, and response steps. The operator can acknowledge a card, see it again if its severity increases or a new alarm joins it on Z19–Z23, and look up nuisance records below the map.

The response steps come from Anil. Radio the patrol pair or a gate guard to check. For a serious incident, call the shift supervisor, Anil, and the police.

## How I decided what to show

- **Z19–Z23 are outside the nuisance filters.** I asked Anil which alarms the operator always needs to see. He said the insurer requires the operator to see every alarm along the tank-farm stretch, so I made that a site rule. Weather or a nearby tag can still help explain the alarm.
- **A fast burst of strong hits can raise an intrusion.** The service can raise a check after two strong hits and upgrade it as more evidence arrives. An empty camera view does not clear a burst.
- **Elsewhere, weather and patrol tags help explain ordinary alarms.** A nearby issued tag can explain an alarm under the current rules. Treating a tag as enough evidence on its own is a tuning assumption.
- **Cameras help with unexplained alarms.** The service points a camera that covers the zone and samples its readings. A clear person detection can raise an intrusion, a split person and animal vote goes to the operator, and a vehicle gets a check. Z09 has no camera coverage. The fence pattern and strength matter there.
- **Sensor faults get their own card.** The service uses zone heartbeat states and detects gaps in heartbeats from controllers it has already seen.

One detail that mattered in replay was the clock. Controller A ran about 190 seconds slow, so I used gateway timestamps to match alarms to weather and patrol activity. Controller B also had a different format. The parser maps both controllers to the zone names on the site map and a common 0–100 scale.

Edit [`config/site.json`](config/site.json) to change the always-shown zones, issued tags, camera voting, or response instructions. The service reloads valid edits while it runs. Compose mounts the config directory for this. With a plain Docker run, mount an editable config directory or rebuild the image after changing the file.

## What I saw in replay

I checked the results from seven December sandbox nights with camera checks enabled. Of 1,150 fence alarms, the service held back 1,020 and showed 130, including 105 from Z19–Z23. Those numbers count individual alarms. Several alarms can appear on one card.

| Recorded event | First check | Upgraded to intrusion |
| --- | ---: | ---: |
| Z24, night starting 2 Dec | 7 s | 14 s |
| Z12, night starting 6 Dec | 8 s | 16 s |

Times are feed seconds from the first alarm in each burst. The reports also show the Z03 sensor fault and its recovery. These rehearsals used the simulated December feeds. The [client note](NOTE_TO_CLIENT.md) covers what a site trial would need.

Acknowledgements are stored in the current browser, so another screen will not see them.

## Where AI helped

I worked through the site requirements with Anil and reviewed the changes before merging them. I used Claude Code as a coding assistant for the feed parsers, replay scripts, alarm logic, and tests. 

One bug I caught in replay was in the camera vote. The first version used four readings and picked “person” in a tie. The tests passed because they covered clear votes. Across two replay nights, two monkey alarms ended up as intrusions, and I traced that back to the tie-break. The camera now takes up to six readings and sends a close person-versus-animal vote to the operator as a check. There’s a test for that case now.
