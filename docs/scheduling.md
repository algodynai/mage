# Scheduling and periodic work

Scheduler extension owns cron jobs, scripts/gates, run outputs, and delivery. Heartbeat and nightly dreams are related periodic services with distinct configuration.

## Turn the scheduler off

The scheduler is on by default, on single-user and multi-user gateways. To turn it off:

```json
{
  "extensions": {
    "scheduler": { "enabled": false }
  }
}
```

Jobs and heartbeats then do not run. The schedule API still reads and edits jobs, and **Run now** still works. A job that runs at the moment of the switch finishes.

You can also use `PUT /api/admin/features/scheduler` with `{ "enabled": false }` or `true` (see [API](api.md#features)). Both ways apply without a restart. When a running gateway turns the scheduler on, it turns off the one-time jobs whose time is in the past. They do not fire. A stopped gateway still fires a missed one-time job at its next start.

Jobs live in `<agent-workspace>/cron/jobs.json`; output lives under `cron/output/<job-id>/`.

Jobs created by a signed-in user through chat or the web UI record that user as `ownerUserId` and default to `credentialMode: "owner"`. Owner mode uses the owner's personal connection when present, otherwise the team connection; a personal connection needing reconnection stops the run and reports which integration to reconnect. Team mode uses only team credentials. Existing jobs and jobs created from config or without a signed-in user default to team mode. The mode can be changed through scheduler tools or the web UI.

## Last result and paused jobs

The scheduler keeps the last result of each job after a reload of the jobs file and after a gateway restart.

A recurring job pauses after three runs in a row that need a reconnect. It runs again by itself after you connect the account again, or after a successful **Run now**. A job that you switched off stays off. See the [scheduler README](../packages/extensions/scheduler/README.md) for details.

## Durable mode

When an eligible owner's job reaches the agent, the tick runs in a private
`job:<job id>:<fire time in ms>` conversation seeded from the owner's Main.
It uses the agent's configured model with background authority. Main gets one
`<job name> · job` digest after settlement, including failed or stopped ticks.
A retry for the same tick and gateway restart recovery reuse that digest.

On multi-user gateways, eligible team jobs have one Durable parent named
`teamjob:<job id>`. Each tick uses team credentials and starts with the
parent's earlier digests and shared memory. It has workspace tools, Code Mode
when enabled, and core tools. Device, memory, and turn-plan tools are
unavailable. The parent gets one digest per settled tick. Gateway admins can
read the digests and child transcripts through the [team runs API](api.md#team-runs).

The scheduler still sends responses to configured delivery targets. The shared
cron output omits the response and records run status and metadata, and the
ledger links to the tick key. Device-required jobs, pinned sessions, jobs on
ineligible agents, and jobs whose owner has Durable mode off use the existing
path. Script-only runs and gates that skip the agent produce their usual output.

## Ask other agents from a job

A job that runs in Natural conversations can use `ask_agent`, in `sync` and `async` mode.

- The run stays `running` until the agent has all reports and gives its final answer.
- The job sends one notification and writes one digest, both with that answer.
- The time limit covers the wait. At the limit, all runs below the job stop.
- A user job can ask each agent that the owner can use, also on linked gateways.
- A team job can ask a Public agent, or an agent that shares a team with the job agent. It can't ask an agent on a linked gateway.
- A team run cannot send or receive files. `ask_agent` with `files` and `send_file` return an error.
- The `scheduled jobs` switch must be on for an agent that needs your OK. If it is off, the call fails immediately.

Use **Stop** (`POST /api/schedules/:agentId/:id/stop`) to stop a run and all runs below it.
The run shows as `Failed` with `Stopped by <name>`. You can't stop a run while its check script runs.

## Jobs with a handoff

A job with `handoff: { to, ref }` gives each tick to an extension in place of an agent run. The extension can refuse a tick before the check script runs. The run is `ok` when the message is stored. Only the gateway sets this key. Projects uses it for [triggers](../packages/extensions/projects/README.md#triggers).

## CLI

```bash
mage scheduler add my-agent --cron "0 * * * *" --tz UTC \
  -m "Run hourly check"

mage scheduler add my-agent --cron "0 9 * * *" \
  --tz America/New_York \
  -m "Generate standup" \
  --provider anthropic --model claude-sonnet-4

mage scheduler list --agent my-agent
mage scheduler run my-agent <job-id>
mage scheduler tail my-agent <job-id>
mage scheduler rm my-agent <job-id> -y
```

Manual run uses same execution/output path, works for disabled jobs, and does not shift next cron fire. Concurrent execution of same job is rejected/skipped.

Scheduler supports plain agent prompts, script-only jobs, wake-agent script gates, quiet outputs, model/reasoning overrides, timeouts, and channel/user delivery. For exact JSON schemas, script security, tool fields, and examples see [scheduler README](../packages/extensions/scheduler/README.md).

## HTTP example

```bash
curl -X POST http://127.0.0.1:4000/api/schedules \
  -H 'Content-Type: application/json' \
  -d '{
    "name": "Hourly check",
    "agentId": "my-agent",
    "schedule": { "cron": "0 * * * *", "tz": "UTC" },
    "payload": { "message": "Run hourly check" }
  }'
```

Scheduler hot-reloads config, agent YAML, and cron files. Enabled agents receive self-only scheduler tools.

## Heartbeat

Heartbeat periodically asks agent to check in and only alerts configured channel on notable response.

```yaml
heartbeat:
  every: 30m
  prompt: Check on your human
  ackMaxChars: 300
```

Agent replies containing `HEARTBEAT_OK` within acknowledgement limit are not delivered. Empty response is also quiet. Alerts and errors write output under `cron/output/__heartbeat__/`. Heartbeat needs the scheduler, which is on by default. With `"scheduler": { "enabled": false }`, heartbeat logs a warning and does not run.

## Nightly dreams

Dreams consolidate durable lessons from recent sessions:

```yaml
dream: true
# or
dream:
  enabled: true
  time: "02:30"
  provider: anthropic
  model: claude-sonnet-4
```

`provider` and `model` must be paired. State and journals live in agent `dreams/`; successful run advances consolidation window.

Global overrides:

```json
{
  "dream": {
    "prompt": "Custom consolidation instructions...",
    "timeoutMs": 1800000,
    "coldStartHours": 24
  }
}
```

Run now or inspect without mutation:

```bash
mage dream my-agent
mage dream my-agent --dry-run
```

## Open loops tidy run

Once a day, the gateway can start one run for each agent that has open [memory loops](web-ui.md). The agent
gets its loops in the prompt, checks them with its tools, and closes, tags or leaves each one. When it cannot
confirm that a loop with no update for more than 7 days is settled, it asks once: close or keep? A reply keeps the
loop, and the loop is not asked again.

The run is off by default. Turn it on in `mage.json`:

```json
{ "openLoopsTidy": { "enabled": true, "time": "04:00" } }
```

- `time` is `HH:MM` in the time zone of the gateway. A change of the setting applies without a restart. A gateway
  that was off or asleep at that time starts the run later on the same day. The `scheduler` switch has no effect on it.
- The run is a system job, not a scheduled job: it needs no agent setup, is not in the job list, writes nothing in
  Main and is no source for the memory keeper. An agent with no open loops makes no model call.
- On a gateway with several users, each account that can use the agent and has Natural conversations on gets its own
  private run, with only the loops that it can see. A room or team loop is in one run only: admins come first.
- A run has the tools, model and credentials of a private job of that person, and a limit of 30 minutes. A failed
  run has no retry on that day. The gateway log has one line for each run, without loop text. A restart on the same day can log
  a finished run a second time, with no new model call.
- A linked gateway has its own setting and tidies its own agents only.

## Alerts in Open loops

A job with the target `openLoops` puts its alerts in the Open loops view of a person. Use
`mage scheduler update <agent-id> <job-id> --deliver openLoops:user:ada@example.test`, ask the agent, or use
**Alerts in my Open loops** in the job menu. See the [scheduler README](../packages/extensions/scheduler/README.md#open-loops).
