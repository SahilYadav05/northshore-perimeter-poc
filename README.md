# Northshore Plant 2: perimeter alarm triage (proof of concept)

A control-room view for the night operator that separates real fence intrusions from
nuisance alarms caused by wind, rain, animals and patrols.

> Work in progress. Run instructions will be added once the service is in place.

## Configuration

The service reads its settings from the environment. Copy `.env.example` to `.env` for local runs.

| Variable | Purpose |
|---|---|
| `SANDBOX_URL` | Base address of the site integration host |
| `INCIDENT_SINK_URL` | Where incidents are POSTed |
| `PORT` | Port for the control-room view |
