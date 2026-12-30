# Data layout

`MAGE_HOME` defaults to `~/.mage`. Keep runtime data outside repository and protect backups.

| Path                         | Purpose                                         |
| ---------------------------- | ----------------------------------------------- |
| `mage.json`                | Required v3 instance config                     |
| `.env`                       | Instance environment aliases/secrets            |
| `auth.json`                  | Pi OAuth/API credentials                        |
| `remote-access.json`         | Hashes of Remote access links and device sessions |
| `scheduler-state.json`       | Time of the first scheduler start               |
| `models.json`                | Optional custom provider definitions            |
| `agents/<id>/agent.yaml`     | Agent configuration                             |
| `agents/<id>/.env`           | Agent-local extension secret aliases            |
| `agents/<id>/cron/jobs.json` | Scheduler jobs                                  |
| `agents/<id>/cron/output/`   | Scheduler/heartbeat run output                  |
| `<workspace>/durable/agent.sqlite` | Pi Durable transcript, Main identity map, submissions and review decisions. See [Durable store location](#durable-store-location) |
| `durable-mode.json` | Single-user Durable mode preference, `{ enabled: boolean, updatedAt?: string, threadsAsTabs?: boolean }`. The ISO timestamp is optional for older files. A missing `threadsAsTabs` counts as `true`, and the sync with linked gateways does not send it. Multi-user preferences have the same shape at `sessions/users/<userId>/durable-mode.json`. |
| `agents/<id>/dreams/`        | Dream journals/state/staged sessions            |
| `<workspace>/data/`          | Agent data: dashboards, databases and scripts. See [Data and upload folders](#data-and-upload-folders) |
| `uploads/<id>/<session>/`    | Chat attachment copies of a sandboxed agent with an external workspace |
| `history/*.jsonl`            | Canonical single-user chat transcripts          |
| `sessions/*.jsonl`           | Pi SDK runtime resume state                     |
| `sessions.json`              | Logical session key mappings                    |
| `sessions/subagents/runs/`   | Project-agnostic subagent records/logs          |
| `media/`                     | Managed inbound/outbound files                  |
| `oauth/`                     | Encrypted per-agent extension OAuth connections |
| `webhook-secrets.json`       | Webhook URL secrets                             |
| `auth.db`                    | Multi-user Better Auth SQLite database          |
| `rooms.sqlite`               | Gateway-wide chat room membership, agent registrations, channel bindings, and message log (SQLite WAL) |
| `producer-pins.sqlite`       | Which backend (Durable or legacy) took each channel DM or webhook delivery in the last hour, so a retry across a Durable mode flip does not run twice (SQLite WAL, pruned on write) |
| `delivery-receipts.sqlite`   | Durable send attempts and receipts, kept across backup and restore |
| `gateway-lock.sqlite`, `gateway-lock.json` | Exclusive gateway and offline restore lock, with the holder's PID and acquisition time |
| `backups/<timestamp>-<suffix>/` | Durable SQLite snapshots, attachments and `manifest.json` |
| `restore-report.json`        | Latest offline Durable restore result |
| `restore-in-progress.json`   | Recovery journal present while a restore is replacing live paths |
| `audit.db`                   | Gateway settings audit, created on first change; secret values redacted |
| `projects.json`              | Project numeric ID counter                      |

## Durable store location

The Durable store of an agent is always `<workspace>/durable/agent.sqlite`. For an agent with its workspace in `agents/<id>/`, this is `agents/<id>/durable/agent.sqlite`.

- On the first start after the upgrade, Mage moves each existing store from `agents/<id>/durable` into the workspace. It completes a stopped move on the next start.
- If both folders hold a store, Mage changes neither. The log shows both paths, and that agent does not open until you move one folder away. Other agents start.
- Mage writes `durable/.gitignore`, so git does not list the store. It does not change an existing file with that name. `git clean -fdx` deletes ignored files, so it deletes the store.
- A plain file copy of a workspace is not a safe backup of a live store. Use the [Durable backup](durable-operations.md#back-up-durable).
- An older Mage version does not find moved chats.
- Two gateways must not use the same workspace.

To change the workspace of an agent:

1. Stop the gateway.
2. Move the `durable` folder to the new workspace.
3. Change the config.
4. Start the gateway.

Mage does not move a store from one workspace to another. After a restart, Mage does not hide a store that stays in the old workspace from sandboxes.

## Data and upload folders

The data folder of an agent is always `<workspace>/data`, with or without a sandbox. A sandbox shows it at `/workspace/data`. A sandboxed agent can read and write it, also when the workspace is read-only.

Uploads are copies of chat attachments for the legacy sandbox, which shows them at `/workspace/uploads`.

| Agent | Uploads folder |
| --- | --- |
| `agents/<id>/` is the workspace (also through a symlink) | `agents/<id>/uploads/<session>/` |
| External workspace | `uploads/<id>/<session>/` |

At each start, Mage moves `agents/<id>/data` of each sandboxed external agent to `<workspace>/data`. It moves `agents/<id>/uploads` to `uploads/<id>`. Then it removes `agents/<id>` if it is empty.

- A folder that has only empty folders counts as empty.
- If both data folders have files, Mage changes neither. The log shows both paths, and the sandbox of that agent does not start until you keep one folder. Other agents work.
- Mage does not move a folder through a link.
- A sandbox does not start when the `data` folder of an external workspace is a link.

## Canonical history vs runtime sessions

`history/*.jsonl` is normalized transcript used by API, web UI, tracing, compaction, channel context, and media blocks. `sessions/*.jsonl` is Pi SDK-owned resume/session state, not product history. Gateway may backfill/fallback from Pi files for legacy or actively streaming sessions.

Multi-user mode puts user-scoped maps/history under `sessions/users/<userId>/`. Enabling it does not migrate existing single-user history.

## Durable web Main

On first Durable use the gateway opens one harness and SQLite store for the
agent. The gateway owns writes to that store and closes it on shutdown.
Each account maps to a permanent Main in a session-scoped document. Single-user
mode uses the fixed key `main:local`. Main creation and its mapping commit
together, before the separately committed input. Durable web history is
projected directly from the store. [Durable backups](durable-operations.md#back-up-durable) snapshot these stores together with the room log.

## Chat rooms

The gateway opens `rooms.sqlite` on startup or room use. A room uses its owner's chat
project ID. Project files, notes, and instructions stay in the owner's
`chat-projects/<id>/` directory. The sequenced log stores each event's author
kind (`user`, `agent`, or `digest`), mentioned agent IDs, optional author agent
ID, and optional answer reference. Existing messages migrate as user rows
with an empty mention list. Active agent registrations record the room's
sequence at join and a generation that advances when the agent rejoins.
Existing registrations migrate at generation 1 with the room's current sequence.
Treat the database and its SQLite WAL sidecars as private conversation data.

`room_channels` binds a provider channel address to one room and cascades on
room deletion. `channel_cursors` records the last admitted root mention per
binding and agent. `room_channel_inputs` stages the delivery route and private
model context in the same transaction as its room log row. Staging is removed
after Durable admission or when the binding or agent registration ends.
Thread cursors and room ownership live in each agent's Durable store. Room
child identity includes the room and agent membership generation.

Each agent's Durable store maps `room:<roomId>` to a room conversation. Its
conversation document stores the membership generation, delivered room sequence
and examined-answer cursor. The delivered sequence commits with the model input
or passive context that covers it. Answer publication uses an idempotent room
log key so recovery can replay an interrupted publication. Each
`yoplai.room-input` entry stores the delivered event IDs and a `mentioned` flag.
Mentioned inputs also store the first mentioned event's `r_<seq>` ID. Older
entries without `mentioned` are passive when deciding whether to continue
after a stop. For a stopped run's continuation, the conversation document
records the new anchor alongside the aborted generation so recovery can
restore the correct status.

The same agent store holds a memory document keyed `room:<roomId>` in the
Durable memory family. It stores topics, drift notes, the plan, and the keeper
cursor. The document survives agent removal and re-addition. Room activity
uses this key for memory tools, keeper updates, and compaction summaries.
A memory document (version 1) can hold the optional topic fields `waitsOn`,
`question`, and `due`, and a `closed` list: each closed open loop as it was, with
`closed: { by, at, reason? }`, for 7 days. Older documents load unchanged.
`user:<owner>` documents remain private to each user's conversations. Room
memory omits message references and private thread digests.

## Retired extension data

Upgrades leave old project folders, worktrees, `projects.json`, `SCRATCHPAD.md`, and Threadit delivery markers under `threadit/<agentId>/delivering/` on disk. Operators can remove the old data by hand.

## Permissions and backups

Treat these as secrets: `.env`, agent `.env`, `auth.json`, `oauth/`, `webhook-secrets.json`, `auth.db`, bot tokens, conversation history. OAuth token persistence requires encryption key and connection files are mode-restricted, but backup still sensitive.

Back up config, agent workspaces, canonical history, and databases. A backup of `$MAGE_HOME` alone does not include the data of an external agent, so back up its workspace too. The Durable backup does not include `data`. Decide whether large media/output/runtime session data needs retention. For consistent snapshots, stop gateway or use storage-aware snapshot methods.

## Repo-local development data

`pnpm init-dev-config` creates `./.mage` for repository fixtures only. Export `MAGE_HOME="$PWD/.mage"` to use it; default resolver otherwise uses `~/.mage`.
