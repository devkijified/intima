# Live load test plan and results

Phase 2, item 2.7d. This document records what the LiveKit Cloud
plan allows, how we load test against it, and the results once
the runs happen. Nothing in the results table is filled in yet:
numbers land here only from a real run, never from a guess.

## Plan limits

The project runs on LiveKit Cloud (project "Intima",
wss://intima-u4c75qba.livekit.cloud). No plan limit is recorded
anywhere in this repo, so every value below is marked unverified
until someone reads it off the LiveKit Cloud project settings
and writes the reading here with the date it was read.

| Limit | Value in the app | Status |
| --- | --- | --- |
| Participants per room | platform_settings `live_participant_limit`, seeded 1000 by migration 113 as a placeholder | UNVERIFIED against the plan |
| Concurrent rooms | not modelled in the app | UNVERIFIED |
| Data rate (participant minutes and bandwidth) | not modelled in the app | UNVERIFIED |
| Egress minutes (recordings and replays) | not modelled in the app | UNVERIFIED |

First job before any load run: open the LiveKit Cloud project,
read the plan's real limits, replace the placeholder seed with
the true participants per room value, and update this table.
The admin live monitor warns on any live room at 80 percent or
more of `live_participant_limit` (the admin live route stamps
`near_limit` on the stream rows), so a wrong seed means a wrong
warning: another reason the seed stays labelled a placeholder
until verified.

## Method

The LiveKit CLI ships a load tester (`lk load-test`) that joins
a room with simulated subscribers (and optionally publishers)
against the real project, so the run exercises the same rooms,
tokens, and data packet paths viewers use. Run it from a machine
outside the app servers, against a throwaway live session hosted
by a test account, never against a real Companion's live.

Credentials come from the environment, never from this file:

```bash
export LIVEKIT_URL="wss://intima-u4c75qba.livekit.cloud"
export LIVEKIT_API_KEY="<the project API key>"
export LIVEKIT_API_SECRET="<the project API secret>"
```

Runs, in order, each held for 5 minutes while a second person
watches the app side (admin live monitor, API route timings,
gift to screen delay measured with a stopwatch on two phones):

```bash
# 50 simulated viewers, subscribers only
lk load-test --url $LIVEKIT_URL --api-key $LIVEKIT_API_KEY --api-secret $LIVEKIT_API_SECRET --room load-test-50 --subscribers 50 --duration 5m

# 200 simulated viewers
lk load-test --url $LIVEKIT_URL --api-key $LIVEKIT_API_KEY --api-secret $LIVEKIT_API_SECRET --room load-test-200 --subscribers 200 --duration 5m

# 500 simulated viewers
lk load-test --url $LIVEKIT_URL --api-key $LIVEKIT_API_KEY --api-secret $LIVEKIT_API_SECRET --room load-test-500 --subscribers 500 --duration 5m
```

During each run, also drive the app paths the CLI cannot: one
real viewer sending chat lines, one sending like batches, one
sending a gift combo, so the coalescing in Phase 2 (one like
broadcast per second per session, at most 4 combo gift packets
per second, the 20 lines per second room chat cap) is observed
under load, not just in code.

## Results

Fill one row per run, from the run itself. Leave a cell blank
rather than estimating it.

| Run | Date | API route CPU (peak) | LiveKit data rate (peak) | Gift to screen delay, p95 | Chat delay, p95 | Notes |
| --- | --- | --- | --- | --- | --- | --- |
| 50 viewers | | | | | | |
| 200 viewers | | | | | | |
| 500 viewers | | | | | | |

## What a bad result would change

- Gift to screen delay p95 above 2 seconds at 200 viewers: the
  gift broadcast path needs a second look before any marketing
  push.
- API route CPU saturation at 200 viewers: the like, chat, and
  gift routes are the first suspects; their database writes are
  already one row per action by design.
- A room refusing joins below the seeded limit: the seed is
  wrong or the plan is smaller than the seed; fix the seed and
  this table first, then re-run.
