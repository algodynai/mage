# API

Gateway exposes Hono HTTP API and `/ws` realtime broker. Enabled extensions add routes; disabled extension endpoints return `extension_disabled` behavior.

## Core

| Method | Path                       | Purpose                                |
| ------ | -------------------------- | -------------------------------------- |
| GET    | `/health`                  | Process health                         |
| GET    | `/api/ops/metrics`         | Per-agent gateway process counters     |
| GET    | `/api/admin/durable/delivery` | Durable channel queue and uncertain deliveries |
| GET    | `/api/html-preview`        | Fixed sandboxed page for HTML previews |
| GET    | `/api/mockup-frame`        | Fixed locked page for the `Mockup` of a drawn block |
| GET    | `/api/capabilities`        | Enabled UI/runtime capabilities        |
| GET    | `/api/runtimes/status`     | Local CLI status (single-user, or multi-user superadmin with CLI runtimes on) |
| GET/PUT | `/api/admin/cli-runtimes` | Who may use CLI runtimes on a multi-user gateway (superadmin) |
| GET/PUT | `/api/admin/context-details` | Who may see the context and cost of a chat on a multi-user gateway (superadmin) |
| GET    | `/api/agents`              | List available agents                  |
| GET    | `/api/agents/:id`          | Agent detail for the caller            |
| DELETE | `/api/agents/:id`          | Move an agent to its gateway's trash   |
| GET    | `/api/agents/:id/status`   | Agent run status                       |
| POST   | `/api/agents/:id/messages` | Send a message and receive a Durable admission acknowledgement or a legacy run result |
| GET    | `/api/agents/:id/history`  | Session history (`sessionKey`, `view`) |
| GET    | `/api/agents/sessions` | Sidebar session summaries (`includeArchived=1` optional) |
| GET    | `/api/agents/sessions/search?q=words` | Full-text search of the caller's interactive chats |
| GET    | `/api/agents/:id/legacy-sessions/:sessionId` | Read an older chat in Durable mode |
| GET    | `/api/agents/:id/team-runs` | List an agent’s Durable team webhooks and jobs (admin) |
| POST   | `/api/agents/:id/legacy-sessions/:sessionId/continue` | Continue an older chat in a private Durable thread |
| GET/PUT/DELETE | `/api/agents/:id/sessions/:sessionId/share` | Read/create/revoke an owner-only chat share link (multi-user only) |
| GET    | `/api/shared-chats/:token` | Read a shared chat's persisted transcript (authenticated, multi-user only) |
| GET    | `/api/media/download/:id`  | Managed media download                 |
| GET/PUT | `/api/me/durable-mode`  | Read or set the caller's Durable mode   |
| GET/PUT | `/api/me/sidebar-order` | Read or set the caller's sidebar agent order, pins, and groups |
| GET/PUT | `/api/me/sidebar-arrangement` | Read or set one mixed order of agents, rooms, threads and groups ([details](#sidebar-arrangement)) |
| GET | `/api/me/sidebar-extensions` | Read the sidebar items of extensions for the caller ([details](#sidebar-items-of-extensions)) |
| POST | `/api/me/sidebar-extensions/action` | Run a rename or a row action of one extension item |
| GET | `/api/me/agent-activity` | Read the caller's continuous-session sidebar activity |
| PUT | `/api/me/agent-read` | Mark an agent's latest response, or one conversation, as seen |
| GET | `/api/me/open-loops` | List waiting questions, new replies, working agents and quiet open threads (the page hides the quiet ones) |
| GET | `/api/me/open-loops/exchange?id=<id>` | Read the last request and reply of one item, or the full note of a memory loop |
| PUT | `/api/me/open-loops/handled` | Mark one item as handled or close a memory loop, or undo that |
| PUT | `/api/me/open-loops/read` | Mark one waiting item as read or unread |
| POST | `/api/me/open-loops/posts` | Post or update an item outside a run |
| DELETE | `/api/me/open-loops/posts` | Withdraw an item outside a run |
| GET | `/api/me/agent-focus?agentId=<id>` | Resolve the tab to open on an agent switch |
| GET | `/api/me/agent-focus` | Resolve the last focused agent and its tab (no `agentId`) |
| PUT | `/api/me/agent-focus` | Save the caller's last focused tab |
| GET | `/api/agents/:id/memory` | Read the caller's Durable topics, plan, and gauge |
| GET | `/api/agents/:id/context` | Context, cache and cost of Main or, with `?thread=<id>`, a private thread ([details](#context-details)) |
| GET/POST | `/api/agents/:id/webhooks` | List webhooks, or create one (201 with its URL) |
| PATCH/DELETE | `/api/agents/:id/webhooks/:name` | Change a webhook's settings, or delete it |
| POST | `/api/agents/:id/webhooks/:name/rotate` | Replace the webhook's URL secret and return the new URL |
| WS     | `/ws`                      | Send/subscribe streaming protocol      |

`GET /api/agents` sends `hiddenFromSidebar: true` for an agent that has it in
its `agent.yaml`, and omits the field for the others.

Exact request/response schemas in `packages/shared` and route source are authoritative.

### Webhooks

The webhook routes need permission to configure the agent's extensions. Only
the owner may change, enable, rotate or delete a Mine (`credentialMode: owner`)
webhook. A webhook created here is on at once; one created by an agent tool waits
for approval (`pendingApproval: true`) until a user turns it on. The signing
secret is write-only. Fields and rules: [webhooks.md](webhooks.md#settings-api).

### Local CLI status

`GET /api/runtimes/status` returns one row per loaded extension runtime, ordered
by display name. Each row has `id`, `displayName`, and `state`. Probe results can
also include `installed`, `path` (the resolved binary path), `version`, `signedIn`,
and `loginCommand`. States are `signed-in`, `signed-out`, `installed` when sign-in
is unreported, `not-installed` when the binary is missing, and `unknown` when the
probe is unavailable, fails, or exceeds eight seconds.

The gateway caches probes for 30 seconds. Use `?refresh=1` to recheck. Responses
use `Cache-Control: no-store`. A multi-user gateway answers 404 unless the caller is
a superadmin and CLI runtimes are on (`cliRuntimes.multiUser`). `/api/capabilities` sets
`localClis: true` for that caller.

### CLI runtimes setting

`GET /api/admin/cli-runtimes` returns `{ mode, source, locked }` (`mode` is `off`, `superadmin`,
`admin` or `anyone`; `source` is `default`, `ui` or `config`). `PUT` takes `{ level, warningAccepted? }`.
Multi-user and superadmin only (403 otherwise); a value in `mage.json` answers 403 `mode_locked`.
A level that lets more people in than the saved one answers 409 `warning_required` and saves
nothing until the request carries `warningAccepted: true`.

### Context details setting

`GET /api/admin/context-details` returns `{ mode, source, locked }` (`mode` is `off`, `superadmin`,
`admin` or `anyone`; `source` is `default`, `ui` or `config`). `PUT` takes `{ level }`.
Multi-user and superadmin only (403 otherwise). A value in `mage.json` answers 403 `mode_locked`,
and another level answers 400 `invalid_mode`. Each change makes a `context_details.update` audit entry.
A linked gateway relays both methods.

### Features

- `GET /api/admin/features` returns `{ scheduler: { state, jobs, agents }, subagents: { state }, agentConversations: { state }, projects: { state, projects, naturalConversations }, orchestrator: { state, projects, settings: { projects, concurrency } }, langfuse, multiUser }`. Scheduled jobs, Subagents, Agent Conversations, and Projects use `on` or `off`. The orchestrator also uses `needs_setup` when it is off and has no project folder. `jobs` counts the enabled jobs of all agents. `agents` counts the agents that have one or more of them.
- `PUT /api/admin/features/scheduler` and `PUT /api/admin/features/subagents` take `{ enabled }` and return the new state of that feature. The change is saved in `mage.json` and applies without a restart. Other keys stay.
- `PUT /api/admin/features/agentConversations` takes `{ enabled }` and returns `{ state }`. It writes the root key `agentConversations.enabled` and keeps `hopLimit`. It applies to the whole gateway without a restart (see [Agent Conversations](#agent-conversations-settings)).
- Use **Settings → Features → Projects** or `PUT /api/admin/features/projects` to change the Projects switch. The route takes `{ enabled }` and returns `{ state, projects, naturalConversations }`. The switch and the API set only `extensions.projects.enabled` in `mage.json`. Only `true` turns Projects on. The `projects` count includes active projects from all accounts, even while Projects is off. If Mage cannot read the registry, it logs a warning and returns a count of zero. `naturalConversations` gives the setting of the account that sends the request. Older gateways omit `projects` from the `GET` answer.
- `PUT /api/admin/features/orchestrator` takes `{ enabled?, settings?: { projects?, concurrency? } }` and returns the new `orchestrator` value. A missing or empty field keeps its saved value. `concurrency` is the number of agents that work at once (default 3). Mage saves the folders as typed, trimmed. A turn-on without a folder returns 400 `needs_setup`. A folder that Mage cannot use returns 400 `invalid_projects` with `issues`, one string for each bad folder. Mage checks the folders before it saves them.

Single-user owners and multi-user superadmins can use these routes on the selected gateway, also through a linked gateway. Other accounts get 403. A wrong body (also a `concurrency` that is not a positive integer) returns 400 `invalid_body`, and another id returns 404. If the save or the reload fails, the answer is 500 `apply_failed` with the reason in `message`, and `mage.json` is restored. Each change makes a `features.update` audit entry.

### Multi-user setup

`multiUser` in the Features answer is `{ state: "on" }` or `{ state: "off", webAddress?, hasSuperadmin, linkedGateways, cliAgents }`. `webAddress` is `server.baseUrl`, else `web.baseUrl`. `linkedGateways` has the names. `cliAgents` is true when an agent uses a CLI runtime and the multi-user CLI setting is Off.

`POST /api/admin/multi-user/setup` takes `{ webAddress?, emailAndPassword, google?: { clientId, clientSecret }, allowedDomains? }` and turns multi-user on without a restart. A linked gateway does not relay this route.

| Answer | When |
| --- | --- |
| 200 `{ ok: true }` | Multi-user is on |
| 400 `invalid_body`, with `message` | No sign-in way, an empty Google key, a value that starts with `$env:` or `$secret:`, a bad domain, or a web address that is not a plain `http` or `https` URL |
| 401 | Multi-user is on and the caller has no session |
| 403 `forbidden` / `untrusted_origin` | The caller is not a superadmin on a multi-user gateway / the page is not trusted |
| 409 `already_on` | Multi-user is on |
| 500 `apply_failed`, with `message` | The save or the reload failed. `mage.json` and `.env` are restored |

This route alone also trusts a page that comes from the gateway: an `https` origin with `Sec-Fetch-Site: same-origin`, or an `http` IP address origin that equals `X-Forwarded-Host` (else `Host`). The setup makes a `multi_user.setup` audit entry without secrets.

### Langfuse

`langfuse` is `{ state, host, settings: { publicKey?, secretKeySet, baseUrl, locked } }`. `state` is `on`, `off` or `needs_setup` (not on, and a key is missing). `host` is the host of `baseUrl`, or its text when it is not a URL. The settings are the values in use. No answer has the secret key.

`PUT /api/admin/features/langfuse` takes `{ enabled?, settings?: { publicKey?, secretKey?, baseUrl? } }`, with at least one of the two, and returns the new `langfuse`. Mage trims each value. A field that is missing or empty keeps its saved value. Mage removes slashes at the end of `baseUrl`.

Mage checks the keys (`GET <baseUrl>/api/public/projects`, 10 second timeout, no redirects) when the body has `settings` or `enabled: true` and both keys are known. The checks run in this order:

| Answer | When |
| --- | --- |
| 400 `invalid_body` | The body does not match, or a value starts with `$env:` or `$secret:` |
| 400 `locked`, with `field` | The body changes a field in `locked` |
| 400 `needs_setup` | `enabled: true` without a public or secret key |
| 400 `langfuse_refused` | Langfuse answers 401 or 403 |
| 400 `langfuse_unreachable` | Any other failure of the check |
| 500 `apply_failed`, with `message` | The save or the reload failed. `mage.json` and `.env` are restored |

The public key and the server are saved in `mage.json`. A new secret key is saved in `$MAGE_HOME/.env` as `LANGFUSE_SECRET_KEY`, and `mage.json` refers to it. A field is in `locked` when an environment variable gives its value and `$MAGE_HOME/.env` does not hold the same value. `secretKey` is also locked when the environment sets `LANGFUSE_SECRET_KEY` outside `.env`.

### Agent Conversations settings

- `GET /api/admin/agent-conversations` returns `{ hopLimit }`, also when Natural conversations is off for the account.
- `PUT /api/admin/agent-conversations` takes `{ hopLimit }`, an integer from 1 to 10, and returns `{ ok: true }`. Other values return 400 `invalid_body`. It keeps the switch. The access rules, the origin check and the save errors are those of `/api/admin/subagents`. A change makes an `agent_conversations.update` audit entry.
- The switch is on the [Features](#features) routes. A missing `agentConversations.enabled` means on.
- While the feature is off:
  - Agents get no agent list and no `ask_agent` tool. They cannot start or resume a request.
  - An `@mention` by an agent in a room starts nothing. A mention by a person still works.
  - A linked gateway gets an empty agent list. A request that arrives gets an error with the reason. A request that waits for approval ends, and its card closes.
  - Runs that already work finish, report back and can be stopped. Past conversations stay readable.
- `GET /api/capabilities` lists `agentConversations` in `extensions` only while the feature is on.

### Projects settings

For a superadmin of a multi-user gateway with the `projects` extension on. Others get 403. A single-user gateway, or one with the extension off, answers 404.

- `GET /api/admin/projects` returns `{ use, chooseFolder, projectsFolder?, projectsFolderShort? }`. The short form uses `~` for the home folder.
- `PUT /api/admin/projects` takes one or more of `use`, `chooseFolder` and `projectsFolder`, and returns the same shape. Mage checks the folder, creates it when it is missing and saves its real path. A folder that it cannot use gives 400 `{ error }` with a message for the person. The change is in the settings audit (`projects.update`).

- `GET /api/admin/projects/folders` is the [folder picker](#folder-picker) for the Projects folder.

### Subagent settings

- `GET /api/admin/subagents` returns `{ available, builtinModels, profiles, builtin, editablePicks, clis }`. `builtin` has a row `{ provider, fast?, strong? }` for each provider with a credential and a model, and for each provider with a saved pick. A pick is `{ model, name }`. A pick that is not in the model list also has `missing: true`, and its `name` is the model ID. `editablePicks: true` says that the gateway can save picks. The hop limit is on the [Agent Conversations](#agent-conversations-settings) routes.
- `GET /api/admin/subagents/models` returns the agent picker catalog with Device models limited to installed, allowed Pi CLI, Codex CLI and Claude Code runtimes.
- `PUT /api/admin/subagents/builtin-models` takes `{ enabled }`.
- `PUT /api/admin/subagents/model-picks` takes `{ provider, tier, model }`. `tier` is `"fast"` or `"strong"`. `model: null` clears the pick. A wrong body returns 400 `invalid_body`. The gateway does not check the model against the catalog.
- `POST /api/admin/subagents/profiles` takes `{ profile }`. Edit with `PUT` or remove with `DELETE` at `/api/admin/subagents/profiles?name=<current name>`.

Single-user owners and multi-user superadmins can use these routes on the selected gateway. Writes reload `mage.json`. Profile, built-in model and model pick writes return 409 `subagents_off` when the extension is off. Profile validation returns 400 `invalid_profile` with field errors. Edits preserve other keys on the stored profile.

### Agent listing

`GET /api/agents` includes `runtimeName` for extension-runtime agents. It uses
the runtime display name or falls back to the SDK ID if the runtime is unavailable.
Built-in Pi agents omit the field.

### Agent deletion

`GET /api/agents` includes `canDelete` for the caller. Single-user gateways
always allow deletion. In multi-user mode, `agentManagement: "superadmin"`
allows superadmins, `"admin"` or `true` allows admins and superadmins, and
`"anyone"` allows each creator to delete their own agents. Off disables deletion.
Linked agents use the peer's permissions and trash.

`DELETE /api/agents/:id` returns `{ ok: true, entry }` after moving the agent's
workspace and Durable store, reloading discovery, and removing layout and
main-agent references. It returns 403 if denied, 404 for a missing agent,
and 409 with `main_agent`, `last_agent`, or `contains_agent` for protected
agents. The last-active-agent rule includes gateways launched with
`--agent-id`. To recover an entry, see [the CLI guide](cli.md#agent-trash).

Session search returns `{ items: [...] }`: sidebar summaries (including avatar)
plus `match: "title" | "content"` and an optional `snippet` for content matches.
Hits for local Durable agents have `legacy: true` and use the same private
file reader as `legacy_history`. A content hit has a zero-based `messageIndex`
when the same user or assistant message contains every query word. The index
uses the full transcript's timestamp order and matches the tool's `#<index>`
anchor. Title hits and terms found across messages or the label use the chat URL
without a message anchor.
The shown label is `title || firstUserMessage || sessionId`. Each query word is
a case-insensitive substring that must occur in the label or user/assistant text,
possibly across messages. Tool calls/results, thinking and system text do not
count. Only the caller's sessions of visible agents are scanned, including chat
Project sessions, excluding archived and non-interactive sessions. Empty queries
return no items. Title matches precede content matches, each newest first by
`lastActivity`, capped at 50. Search scans canonical history without an index;
unlike sidebar polling, search requests remain in the access log.

Chat share GET returns `{ shared: boolean, token? }`; PUT is idempotent and
returns `{ shared: true, token }`; DELETE returns `{ shared: false }` and kills
the old token immediately. A later PUT creates a new token. Owner routes require
agent access and an existing session in the caller's own history (otherwise
404). Sharing is unavailable in single-user mode.

The shared-chat endpoint grants any logged-in platform user read access through
the token, without requiring agent access. It returns
`{ agentId, agentName, title, messages }` with full canonical persisted history,
including tool calls/results and compaction entries, with system `context`
removed. It returns no owner identity, active-turn snapshot or context usage.
Each request reads the latest persisted history, without paging or streaming.
Unknown/revoked tokens and deleted sessions return 404. The share store is
`$MAGE_HOME/chat-shares.json`; it never contributes to agent prompts.
Media download permissions are unchanged: the shared UI renders filenames only.

## Gateway update

A superadmin of a multi-user gateway only. Other accounts get 403. A single-user gateway refuses too. The writes read no input. All three pass through a [linked gateway](linked-gateways.md).

| Route | Result |
|---|---|
| `GET /api/admin/gateway-update` | The status |
| `POST /api/admin/gateway-update/start` | The status, or a refusal |
| `POST /api/admin/gateway-update/cancel` | The status, or 409 `restarting` |

```ts
type GatewayUpdateStatus = {
  current: string;
  selfUpdate: boolean;                               // false: managed by its host
  latest?: { version: string; notesUrl: string };    // missing when the check failed
  available: boolean;
  phase: "idle" | "preparing" | "waiting" | "restarting" | "updated" | "failed";
  target?: string;
  workingAgents: { id: string; name: string }[];
  busy: boolean;                                     // any active work
  error?: { code: string; message: string };         // with "failed"
};
```

A refusal is `{ error, message }`: 403 `managed_by_host`, or 409 `no_update`, `not_a_checkout`, `local_changes`, `local_commits`. `GET /api/capabilities` has `gatewayUpdate: true` for a superadmin of a multi-user gateway. See [update from the UI](self-hosting.md#update-from-the-ui).

## Ops metrics

`GET /api/ops/metrics` returns counters and the latest Durable delivery and restore metrics.
Multi-user gateways require a superadmin. Other authenticated accounts receive
403. The route is available to the local caller in single-user mode.

```json
{ "metrics": [{ "id": "interrupted_tool_calls", "agentId": "greenhouse", "value": 2 }] }
```

`interrupted_tool_calls` counts top-level Durable tool calls that ended as
interrupted. Counters reset on each restart and rows appear when the counter
first increments. Nested calls inside Code Mode are outside the count.

`queue_age_seconds` and `uncertain_deliveries` report the current Durable delivery queue for the gateway. Both use `agentId: "*"`. `restore_outcome` also uses `agentId: "*"` and includes an ISO timestamp in `at` when a restore report was present at startup. Its value is `1` for success and `0` for failure.

`GET /api/admin/durable/delivery` reports persistent delivery state across
agents. Multi-user gateways require a superadmin. Single-user gateways expose
it to the local caller. `pending` counts routes awaiting settlement and effects
awaiting send. `queueAgeSeconds` is the age of the oldest of these, or zero when
the queue is empty. `uncertain` counts effects without a confirmed outcome.

```json
{ "queueAgeSeconds": 21.5, "pending": 2, "uncertain": 1 }
```

## Durable backup

`POST /api/admin/durable/backup` creates a backup under the gateway's `backups/` directory and returns `{ folder, manifest }` with HTTP 200. Send an empty body. Multi-user gateways require a superadmin and return 403 for other authenticated accounts. The route is available locally in single-user mode. A busy gateway, failed snapshot or 30-second database pause timeout returns 503. See [Durable operations](durable-operations.md#back-up-durable).

## Desktop setup and model access

The Mage Desktop app uses these routes for first-run setup. They are not a
general API. `GET /api/capabilities` reports `desktopSetup: true` only when the
request passes the desktop access checks below.

| Method | Path | Purpose |
| ------ | ---- | ------- |
| GET/PUT | `/api/desktop-setup` | Read or patch the setup state |
| GET | `/api/desktop-setup/turns/:agentId/:sessionId/:turnId` | `{ state }`: `none`, `running`, `answered` or `failed` |
| GET | `/api/model-access` | `{ cliRuntimes, owned, oauthProviders, apiKeyProviders, attempts }`. `owned` has one `{ providerId, type, name, keyHint?, status? }` entry for each saved credential. Each `type: "oauth"` entry has `status: "ok" \| "expired"`. The route refreshes a login past its expiry, as a run does. `expired` means that the provider rejects the refresh (`invalid_grant`, `refresh_token_expired`, `refresh_token_reused`, `refresh_token_invalidated`). A network error, a timeout, a provider outage, or a check that does not end within 5 seconds for all logins together gives `ok`. A login revoked before its access token expires stays `ok` until the next refresh. API key entries have no `status`. `keyHint` is a masked hint of a saved literal API key: the first and last 4 characters (20 or more characters) or the last 2 (12 to 19). Sign-ins, shorter keys, `$VAR` and `!command` values have none. `cliRuntimes` has one `{ id, name, detected, installed, enabled, version? }` entry for each of `codex`, `claude-code`, `opencode`, `pi-cli`, `grok` and `antigravity` |
| POST | `/api/model-access/oauth/:provider` | Start sign-in for `openai-codex` or `anthropic`; body `{ replace?, warningAccepted? }`. Returns `202` with the attempt, or `200` with the existing attempt and `resumed: true`. |
| GET | `/api/model-access/oauth/attempts/:handle` | Read `{ handle, provider, state, message? }` |
| POST | `/api/model-access/oauth/attempts/:handle/answer` | Submit `{ code }`; returns the attempt |
| POST | `/api/model-access/oauth/attempts/:handle/cancel` | Cancel without a body; returns the attempt |
| POST | `/api/model-access/api-key` | Body `{ provider, key, checkOnly?, replace? }`; returns `{ provider, model, ready, saved }` |
| POST | `/api/model-access/cli-runtimes/:id` | Body `{ enabled }` for one of the six ids above (`404` for another id). `true` installs the matching catalog extension unless its runtime is already registered, then shows the CLI's models; `false` hides them and never uninstalls. Returns the updated entry, or `{ error, message }` (`502` catalog unreachable, `404` catalog disabled, `409` busy or the runtime did not start) and leaves the switch off |
| GET | `/api/model-access/models` | `{ models: [{ provider, model, name, source, credentialType, native?, ready, free }] }` |
| POST | `/api/model-access/models/check` | Body `{ provider, model, source? }`; `{ provider, model, ready }` (`422` with `message` if not ready) |
| DELETE | `/api/model-access/:provider` | Remove the owned credential (`204`) |
| POST | `/api/agents` | Create a desktop agent (same guard as the routes above) |

### Multi-user gateways

A multi-user gateway opens these model access routes, for Settings > Providers,
to a superadmin with a normal signed-in session or with the active key of their
[gateway link](linked-gateways.md#providers-of-a-linked-gateway): `GET /api/model-access`,
`POST /api/model-access/oauth/:provider`, the read, answer and cancel routes of an
attempt, `POST /api/model-access/api-key` and `DELETE /api/model-access/:provider`.

- A request without a session gets `401`.
- All other users, a link device, all other API keys and an impersonation get `403`.
- The role of the user is read on each request. A revoked or expired link key gets `401`.
- All other model access routes answer `403`, also to a superadmin.
- A write needs a known `Origin` or no `Origin` header (`403 untrusted_origin`).
- Each answer has `Cache-Control: no-store`, and none has a CORS header.
- `cliRuntimes` of the read is empty.
- `GET /api/capabilities` has `modelAccess: true` for a request that passes this rule. It is absent in all other cases.

A sign-in opens no browser on the gateway. Claude uses the Pi `copy_code` method
and ChatGPT uses `device_code`. An attempt then has two optional fields:
`authUrl` (the sign-in page) and `userCode` (the ChatGPT code). Both go when the
code is submitted and when the attempt ends. An attempt belongs to the user who
started it. Another superadmin gets `404 attempt_not_found` for it. While it is
open, a start, a key save and a delete for that provider give that superadmin
`409 provider_busy` with a `message`.

The settings audit gets one entry for each change, with `targetType: "provider"`
and the provider ID as `targetId`: `model_access.sign_in`,
`model_access.sign_out`, `model_access.key_save` and `model_access.key_remove`.
`changes` holds only `oauth` or `api_key` with `secret: "set"` or `"removed"`.
A change through a gateway link has the owner of the link as its actor.

Attempt `state` is `waiting-browser`, `waiting-code`, `done`, `failed`, or
`cancelled`. Model access responses never return a full stored key, only a masked hint. Use
`checkOnly: true` to check an API key without saving it.

The API key check calls the cheapest paid model of the provider, by catalog input
plus output price. If that model fails, the check tries the next one, for at most
5 models and 20 seconds. A `401`, or a `400` or `403` that names the API key,
stops the check at once. A reply without text passes. `model` in the response is
the model that passed.

Each model row identifies one eligible `(source, provider, model)` and reports
the `credentialType` (`oauth` or `api_key`). `source` is `owned` or `environment`
for a login or key row. A CLI runtime's row also has `runtime`, and its `source`
names its Device tab (`pi`, `codex`, `claude-code`, `opencode`, or `cli`). The
gateway no longer reads Pi, Codex, Claude Code or OpenCode logins. Readiness is
tracked per source. An environment row resolved by the provider itself
carries `native: true`. The agent management models endpoint returns the same row
shape and includes Device rows only on a desktop gateway with relay enabled.

`detected` is true when the CLI answers `--version` (exit 0, version on stdout or
stderr). `installed` is true when the runtime is registered in the extension
runtime, wherever it was installed from. `enabled` is `installed` and not switched
off in onboarding; the switch-off choice is stored in `desktop-hidden-runtimes.json`
in the gateway home and only hides the runtime from model lists.

Agent creation and settings accept `{ provider, model, source? }` and settings
returns the saved `source`. An in-process Pi run uses the saved source for the
agent's primary model. An agent still saved with `source` `pi`, `codex`, `claude-code`
or `opencode` loads, but its turns fail with "<Label> login is no longer supported.
Pick a CLI runtime model or another source." Source-less agents, per-run overrides, and fallback models
use normal credential precedence. Container runs use their own auth runtime.

These routes require `MAGE_DESKTOP=1`, relay enabled, and multi-user mode off.
The listener, socket peer and all forwarded addresses must be loopback. `Host`
must be `127.0.0.1`, `localhost` or `[::1]` with the gateway port. `Origin`, if
present, must be an HTTP origin using one of those hosts on the UI port. `Sec-Fetch-Site` must be absent, `same-origin` or `none`.
The guard returns `403 desktop_setup_unavailable` when access is denied and
`415 json_required` for nonempty write bodies without `application/json`.
Responses use `Cache-Control: no-store`.

Setup state is saved in `$MAGE_HOME/desktop-setup.json`. PUT accepts a partial
`DesktopSetupStateSchema` and returns the saved state. Setting `completed: true`
requires the saved `firstChat` (`{ agentId, sessionId, turnId }`) to match an
answered turn. Changing `firstChat` clears completion. To retry a claimed,
failed greeting, submit the same agent and session with a fresh UUID in
`firstChat.turnId` and the old UUID in `retryOf`. If the failed turn is no longer
current, the gateway returns `409 retry_conflict`.

Agent creation takes `{ requestId, name, purpose?, avatar, model: { provider,
model } }`. Use a UUID for `requestId`. Select an eligible model from the list.
The response is `{ id, instructions }`,
where `instructions` is `model` or `template` (`201` for creation, `200` when
reusing a saved request ID).

The create and agent settings routes accept `avatar: { shape, mood, color }`
for a ribbon, or `avatar: null` for the agent's default. The routes still accept
legacy integers from 1 to 10. The capabilities, creation permissions, and agent settings routes report `ribbonAvatars: true` when they support ribbon choices. On older gateways, send an integer for default creation or an upload. For an image upload, send the avatar choice in the multipart fields and the file in `image`. The image takes priority.

## Extension catalog

| Method | Path | `200` response |
| ------ | ---- | -------------- |
| GET | `/api/admin/extension-catalog` | Catalog list |
| POST | `/api/admin/extension-catalog/refresh` | Catalog list after a refresh |
| POST | `/api/admin/extension-catalog/:id/install` | Catalog row after an install or update (`?now=1` skips the in-use check) |
| DELETE | `/api/admin/extension-catalog/:id` | `{ ok: true }` |
| GET | `/api/admin/extension-catalog/:id/runtime` | `{ override, runtimes: [{ id, displayName, status }] }` |
| PUT | `/api/admin/extension-catalog/:id/runtime` | `{ override }` |

Use the extension ID from the catalog row for `:id`. Send a body only for
the runtime PUT. Use `{ path: string | null }` with a path of up to 4096 characters.
`null` or an empty string clears the override. Runtime routes return `404`
when the extension does not provide a loaded runtime. Runtime status is `null`
when the hook is absent, fails, or exceeds eight seconds.

The catalog list returns `{ source, fetchedAt, stale, error?, entries }`.
`source` is the catalog URL. `fetchedAt` is an ISO timestamp or `null`.
Each row includes `id`, `usedByAgents`, and `state`: `available`, `installed`,
`update`, `manual`, or `incompatible`. A row can also include `installedVersion`.
On a `manual` row, it is the `version` in the `manifest.json` of the extension
folder. It is absent when that file is missing, unreadable, or has no valid
version.
Installed rows include `inUseBy: [{ id, name }]` while working local agents use
the extension (directly, through a dependent extension, through a runtime it
provides, or through MCP with `mcp.json`); the field is absent when idle.
`runtime: true` identifies an installed extension with a loaded runtime.
Catalog metadata includes `name`, `tagline`, `description`, `category`, `version`,
`minMage`, `url`, `size`, `sha256`, and optional `iconUrl` and `docsUrl`.
List and refresh rows include `iconDataUri` when the gateway can fetch a PNG
or SVG icon from its HTTPS URL within the 256 KiB limit.
Local entries without a catalog match can omit catalog metadata.

If a catalog fetch fails, list and refresh return `200` with `stale: true` and
`error`. They use the last catalog copy if one exists. Without a copy, they
return only local entries and set `fetchedAt` to `null`.

| Status | Meaning |
| ------ | ------- |
| `400` | The runtime path is missing or invalid. |
| `403` | The caller is not a superadmin in multi-user mode, or the write has an untrusted `Origin`. |
| `404` | The catalog is disabled, or the extension ID is unknown. |
| `409` | The gateway is busy, the installed extension is in use, or the operation fails. |
| `502` | The install has no usable catalog. |

Errors return `{ error: "<message>", code?, inUseBy? }`. Optional `code` is
`busy` (another extension change holds the lock), `in_use` (a working agent uses
the installed extension; checked before download and before stopping the old
version unless `?now=1` is passed), `download` (catalog/bundle fetch, size, or
digest failure), `start` (staged check or start failed and the old version is
back), or `off` (a previously loaded extension is no longer loaded after
recovery; `off` wins over other codes). If a write supplies an `Origin` header,
it must match an allowed origin.

For a linked gateway, add `/api/relay/gateways/:name` before the full route.
The relay checks the browser origin before it forwards a write. It requires
JSON for the runtime PUT and rejects bodies on the other writes. The linked
gateway checks the linked user's role.

## Subagent report targets

`POST /api/subagents` and `POST /api/subagents/:runId/resume` accept
`reportBack` with `agentId`, `owner`, `target`, and an optional `instruction`.
Supported targets are `main`, `thread:<id>`, `room:<roomId>`, and
`room:<roomId>/thread:<threadId>`.

The authenticated user must match `owner`. For room targets, the agent needs
a current local membership in a room owned by that user, and the thread must
belong to the room. A resume with no `reportBack` retains the stored target
and membership. The parent receives the report privately on its own gateway.
The room feed receives a completion event and the parent’s follow-up.

## Extension route groups

- scheduler: `/api/schedules/*`
- standalone subagents: `/api/subagents/*`, including [Durable report-back on start](../packages/extensions/subagents/README.md#http-api)
- tracker orchestrator: `/api/orchestrator/*`
- host OAuth: `/api/oauth/:provider/*`
- multi-user auth/admin: `/api/auth/*`, `/api/me`, `/api/admin/*`, team and agent-access routes. The gateway returns 404 for Better Auth's `/api/auth/admin/*` namespace.
- webhooks: `/hooks/:agentId/:name/:secret`
- sandbox tool bridge: `/internal/tools` (per-run token required)

See owning package README for exhaustive extension endpoints, including [scheduler](../packages/extensions/scheduler/README.md) and [orchestrator](../packages/extensions/orchestrator/README.md).

## WebSocket

Clients can send run request using `agentId` plus logical `sessionKey` or explicit `sessionId`; subscribe/unsubscribe to sessions; subscribe to status/project/subagent events; receive text, thinking, tool, file, done, error, replay, and history-update events.

Use `packages/shared` stream schemas and `apps/gateway/src/server/ws-broker.ts`; do not copy protocol unions from this overview.

## Durable Main

### Account setting

`GET /api/me/durable-mode` returns `{ enabled: boolean, updatedAt?: string,
threadsAsTabs: boolean, unsynced?: string[] }`. The setting defaults to off. Existing settings
without a timestamp omit `updatedAt`. Single-user gateways store one setting.
Multi-user gateways require authentication and use the caller's account,
including when a link key authenticates the caller.

`threadsAsTabs` says whether the caller wants threads as tabs. It is `true` when
nothing valid is saved. `PUT /api/me/durable-mode` with `{ threadsAsTabs: boolean }`
and no `enabled` saves only this field and returns the stored setting. It starts
no flip, keeps `updatedAt`, and calls no linked gateway. A value that is not a
boolean returns 400. The sync with linked gateways sends and reads only
`enabled` and `updatedAt`.

`PUT /api/me/durable-mode` accepts `{ enabled: boolean, updatedAt?: string }`,
ignores `threadsAsTabs`, and returns the stored setting. A change of `enabled` fences the user's new
events, waits up to 30 seconds for the old backend to go quiet, writes the
setting and releases the fence ([Durable operations](durable-operations.md)).
If an admission does not finish within 30 seconds, the setting is unchanged and
the route returns 503. A newer link sync that changes `enabled` follows the same
steps. A missing or non-boolean `enabled`, or an
invalid `updatedAt`, returns 400. A PUT without a timestamp saves with the
current time and immediately pushes the change to linked gateways on a
trusted device request. A timestamped PUT applies only to the receiving
gateway and only if the supplied time is newer.

Trusted device GETs reconcile with linked gateways at most once per link
per minute. A link connection also triggers reconciliation. The newest
timestamp wins, and a missing timestamp is older than any valid one. Failures
leave the local save intact. Device GET and toggle responses list affected
gateway names in `unsynced` until a successful sync. Link attempts have a
three-second deadline. `GET /api/me/durable-mode?local=1` returns only the
stored setting.

The caller's sidebar layout includes the full agent order, ordered pins, and
ordered groups. `GET /api/me/sidebar-order` returns
`{ agentIds, pinned, groups, updatedAt? }`, with empty arrays on a fresh gateway.
Each group is `{ id, name, agentIds }`. Group IDs have 1–64 ASCII letters,
digits, underscores or hyphens. Names are trimmed to 1–40 characters.
Reads filter agent IDs the caller cannot see. The `pinned` array can also
contain `room/<encoded gateway>/<roomId>` keys anywhere in its order. Encode the
linked gateway name with `encodeURIComponent` and use an empty segment for a
local room (`room//<roomId>`). Well-formed room keys bypass agent visibility
filtering. Malformed room keys and room keys in agent order or group members
are ignored. The room's pin flag on its own gateway determines whether its
tile appears.

A user PUT saves the layout at the current ISO timestamp. An omitted
`pinned` or `groups` field keeps its saved value. A supplied field replaces
its visible entries while retaining hidden agent slots in surviving groups and pins.
A supplied `pinned` array replaces the room keys in the saved order.
A group omitted from a supplied `groups` array is removed. The gateway drops
duplicates, keeps each agent in its first group, and adds every pinned or
grouped agent ID to `agentIds`. Invalid data returns 400. Multi-user gateways return
401 without an authenticated account.

Trusted device saves project each linked gateway's own raw IDs into the
order, pins, and group members. The projection carries all group definitions,
including empty groups. Trusted reads reconcile at most once per minute per
link, and reconnects trigger reconciliation immediately. Each attempt has a
three-second deadline. A newer or equally recent peer can replace its own
pins and memberships and the group definitions. The device keeps its local
timestamp. Fields omitted by older peers leave local pins or groups intact.

Peers use `GET /api/me/sidebar-order?local=1` to read just the caller's
readable agents owned by that gateway and skip reconciliation. A peer
`PUT` with `updatedAt` saves only when its timestamp is newer and does not
push to other links. It preserves memberships for agents from other gateways
in surviving groups and preserves those agents' pin slots. Room keys stay in
the device's layout and are omitted from link projections, local-only GETs,
and peer PUT responses. Peer writes and reconciliation preserve their slots.

### Sidebar arrangement

`GET` and `PUT /api/me/sidebar-arrangement` read and save one list of items of
any kind, with groups and pins, for each account. A single-user gateway serves
it too. Multi-user gateways return 401 without an authenticated account.

The answer is `{ items, pinned, groups: [{ id, name, items }], updatedAt? }`.
`items` holds the place of each item, also of grouped and pinned ones. The list
on screen is `items` without those. A key is in at most one group, a group
cannot hold a group, and any key can be pinned, also a group. The `group/<id>`
keys in `items` set the order of the groups.

The text before the first `/` of a key is its kind:

| Item | Key |
| ---- | --- |
| Agent | `agent/<agentId>`, with the ID as in the sidebar order (`scout`, `scout@Studio`) |
| Room | `room/<gateway>/<roomId>` |
| Thread of an agent | `thread/<gateway>/agent/<agentId>/<threadId>`, with the raw agent ID of that gateway |
| Thread of a room | `thread/<gateway>/room/<roomId>/<threadId>` |
| Group | `group/<groupId>` |
| [Extension item](#sidebar-items-of-extensions) | `ext/<gateway>/<extension>/<type>/<item>` |

In thread and extension keys, encode each part with `encodeURIComponent`. The
local gateway is an empty part.

Only keys that the account can open now are returned. All other keys are hidden:
they keep their places, groups and pins in the file. This covers items without
access, archived rooms, items of an offline linked gateway, threads while
Natural conversations is off (here or on their linked gateway), threads of a
linked gateway that sends no thread list, and extension items
that the last [read of the items](#sidebar-items-of-extensions) did not have.
All groups are returned, also when their items are hidden.

A `GET` puts each new item at the top: threads, then rooms, then agents, then
extension items.
Activity moves nothing. A closed or deleted thread leaves the list, its group
and the pins. For a thread of a linked gateway, this needs an answer of that
gateway with `threads` that does not have the thread, and the agent (in `agents`
of that answer) or the room (in its room list). In all other cases the key stays
hidden. A `PUT` only hides a key. These changes keep `updatedAt`. The first `GET` makes the list
from the sidebar order: rooms, agents, groups, with open threads above. The pin
flag of a room counts only when the room gets its first place.

A `PUT` needs all three lists and changes only the keys that it names. A named
key that is not pinned or grouped in the body loses its pin or group. A group
that the body leaves out is removed, and its items stay in the list. A list of
the wrong shape, a bad group ID or a bad group name returns 400 (group rules as
for the sidebar order). The save sets `updatedAt` and pushes only the agent
layout to linked gateways. A save through `/api/me/sidebar-order` moves only
agents, groups and the pins of agents and rooms.

### New project

The New project form uses two routes. The account comes from the request only. Both pass to a linked gateway under `/api/relay/gateways/:name`.

- `GET /api/projects/new` returns `{ chooseFolder, leads: [{ id, name }] }`. `leads` has each agent that can lead a project of the caller now. Project Lead comes first, then by name.
- `POST /api/projects` takes `{ title, lead, folder?, leadModel? }` and returns the result of `project_create`. A refusal is 400 `{ error }` with a message for the person. The route needs a trusted `Origin`.

Both give 401 without a needed account, 404 with Projects off, and 403 `{ error }` for a person who cannot create a project or has Natural conversations off.

### Lead model of a project

Both routes pass to a linked gateway under `/api/relay/gateways/:name`. The account comes from the request only.

- `GET /api/projects/models?lead=<agent ID>` returns `{ models, runtimeIcons?, leadDefault }`. The rows have the shape of `GET /api/agent-management/models`, with only the models that the caller can give this Lead. It does not need the right to create agents.
- `PATCH /api/projects/:id` takes `{ leadModel }`, where `null` removes the setting. It returns `{ leadModel?, leadDefault }`. It needs a trusted `Origin`. A project of another person and an unknown one give the same 404. Other refusals are `{ error }` with a sentence for the person.
- `leadModel` is `{ model?: { provider, model, source?, runtime? }, thinking? }`. `leadDefault` is `{ model, thinking: string | null }` of the Lead agent now.
- The `project` field of a thread feed has `id`, `title`, `archived`, `leadModel` when it is set, and `leadDefault`.

### Folder picker

`GET /api/projects/folders` is for a person who can choose any folder (both `use` and `chooseFolder` allow it). `GET /api/admin/projects/folders` is for the superadmin of a multi-user gateway. Both take the same query and answer the same way. Both give 401 and 404 as the routes next to them do. Else a refusal is 403 with no folder, also while an admin views Mage as another person. Both pass to a linked gateway.

A `Folder` is `{ path, git?: true, blocked?: true }`. Each `path` is absolute, with `~` in place of the home folder of the gateway. The create of a project and the Projects settings accept this form. `git` says that the folder has a `.git`. `blocked` says that Mage cannot read a recent folder.

- No query: `{ recent, places }`. `recent` has at most 4 folders of the caller's runs and projects, newest first, each with `at` and sometimes `by` (the project title or the agent name). `places` is the home folder, then the drives.
- `?path=~/code`: `{ path, found, git?: { branch? }, project?, folders, cut?, problem? }`. `folders` has the folders and folder links, without hidden ones, at most 1,000 (then `cut`). `git` also counts a repo around the folder. `project` is the title of an active project of the caller in this folder. `problem` is `macos`, `permission` or `timeout`. A path that is not absolute and does not start with `~` gives 400.
- `?search=bill&path=~/code` (`path` is optional): `{ folders, cut? }`. At most 50 folders whose name contains the text, without a difference between capital and small letters. `cut` says that the search stopped after 3 seconds.

### Sidebar items of extensions

A single-user gateway serves both routes too. Multi-user gateways return 401
without an authenticated account. See
[the extension contract](extensions.md#sidebar-items).

`GET /api/me/sidebar-extensions` asks all enabled extensions that have sidebar
items, in parallel. It returns `{ extensions: [...] }`, one entry for each:

- `{ id, name, status: "ok", types, entries, items }`. Each item also has its
  `key` for the [sidebar arrangement](#sidebar-arrangement). The local gateway is
  an empty part, for example `ext//pantry/jar/jar-1`.
- `{ id, name, status: "unavailable" }` when the extension failed, took more than
  2 s or returned data of the wrong shape.

An item of an [item that opens a thread](extensions.md#items-that-open-a-thread)
has `thread: { agentId, id, role?, panel? }` in place of `path`. `panel` is
`{ name, icon, path }`, a page of the extension; the gateway drops a panel with a
wrong path, also one from a linked gateway. An item can have `question`, the text
of a [question that waits](extensions.md#a-question-that-waits); the gateway
passes it on, also from a linked gateway. An item can also have
`tasks: { done, total }` and `pills: [{ icon, text }]` from its extension. For a
thread item, the gateway gives
`workers`, the number of its running subagents, and its
`lastMessage`, `activityAt`, `unread`, `working` and
`reply: { startedAt, finishedAt }` (both in epoch milliseconds, absent before the
first finished reply). Mark it read with `PUT /api/me/agent-read` and `thread`.

An item with `list`, a type ID, is a [list item](extensions.md#a-list-item). It
has no `path` and no `thread`. Its `key` has an empty gateway part, also in the
answer of a linked gateway, for example `ext//projects/list/all`.

An extension that is off, removed or without sidebar items is not in the list.
`extensions` has the extensions of this gateway only.

**Linked gateways.** The gateway also asks each
[linked gateway](linked-gateways.md#extension-items-of-a-linked-gateway), at the
same time, with `?local=1` and a three-second deadline. Their answers are in
`linked`:

```json
"linked": [
  { "gateway": "Studio", "status": "ok", "extensions": [] },
  { "gateway": "Attic", "status": "unavailable" }
]
```

- Each extension has the shape above. This gateway checks it again, and also
  drops a path that the [proxy for linked pages](relay-configuration.md#extension-view-proxy)
  does not accept.
- This gateway makes the `key` of each item with the name of the link, for
  example `ext/Studio/pantry/jar/jar-1`.
- A gateway without the route, or without a list of extensions, is `ok` with an
  empty list. Each other failure is `unavailable`.
- The field is absent when there is no linked gateway to ask: none is linked,
  the request may not use linked gateways, or the request has `local=1`.

A request with `local=1` gets only the extensions of this gateway.

The web app reads the items again on `agent_activity` of an agent that has an
item with a thread.

**Read the items before the order.** The sidebar arrangement never asks an
extension. It returns only the `ext/` keys of the last read of the items for this
account. After a gateway restart, these keys are hidden until the first read.
It returns the `ext/` keys of a linked gateway only while that gateway is linked,
and only to a request that may use linked gateways. The keys of an
`unavailable` gateway are hidden.
A hidden `ext/` key keeps its place, group and pin, and is never removed. An
account that loses access to an item can get its key until the next read.

`POST /api/me/sidebar-extensions/action` takes
`{ extension, type, id, rename }` or `{ extension, type, id, action }`, where
`action` is the ID of a row action. For an item of a linked gateway, send the same
body to `/api/relay/gateways/:name/api/me/sidebar-extensions/action`. It returns `{ ok: true }`, or `{ error }`:

| Status | Meaning |
| ------ | ------- |
| 400 | The body has the wrong shape, or `rename` is empty |
| 403 | The session is a read-only impersonation |
| 404 | The extension, item or action is not in the current answer for the caller |
| 502 | The extension did not answer, failed, or took more than 10 s. A slow action may still finish. |

### Sidebar activity

`GET /api/me/agent-activity` returns `{ agents: { [id]: { running, lastResponseAt, excerpt, unread } }, waiting, threads, threadGateways }`
for visible continuous-session agents. Beside `agents`, `waiting` is `true` while the
open-loops list of the caller has an unread question or memory loop that waits (see [Read state](#read-state)), or while
a linked gateway says so with its own `waiting`. An older linked gateway says so while anything waits. An answer to a linked gateway (`?local=1`) has the flag of this gateway only. An older gateway sends
no `waiting`, which counts as `false`. Running and the latest assistant timestamp
cover the caller's Main and open threads. A reply is unread only while the agent
is idle and its `lastResponseAt` is newer than both the read mark and the baseline.
`lastResponseThread` names the conversation that owns `lastResponseAt`: a thread id,
or `null` for Main (Main wins ties). A client acknowledges the reply only while
that conversation is displayed; older gateways omit the field, so ownership is unknown.

The last Main message supplies `excerpt`, a plain-text snippet of up to 120
characters with whitespace collapsed. A file-only message appears as `Sent <file>`.
Feed events do not count toward the sidebar's message scan limit.
Entries also include these optional fields when applicable:

- `mainUnread` is the unread state of Main only, by the rules of the [open threads](#open-threads). `unread` keeps
  its meaning: it follows the mark of the agent.
- `workingThread` names the most recently active running thread when Main is idle.
- `working: { main, threads }` reports whether Main is running and the IDs of all running open threads. Older linked gateways may omit it.
- `threadReply` is `{ thread, text, at }` for the newest reply in an open thread
  when it is newer than the last Main message. Inherited fork history is excluded.
- `lastMessageAt` is the timestamp of the latest Main message or displayed thread reply.
- `mainMessageAt` is the timestamp of the latest Main message. Thread replies do not change it.
- `ownExcerpt: true` marks a user-authored Main excerpt. The excerpt omits `You: `.
- `focusThread` is the thread that opens with the agent, or `null` for Main: the same answer as `GET /api/me/agent-focus?agentId=`.
  It is absent if a linked gateway does not send `focus`.
- `focus: { thread, replies }` replaces `focusThread` with `?local=1`. The gateway that asks applies its own read marks.

`replies: { main, threads }` has the finish time of the newest reply of Main and of
each open thread, or `0`. `replyStarts` has the same shape, with the start time of
that reply, which is the time of its feed item.

Trusted requests include linked agents with qualified IDs. Older peers may omit
the optional fields. Peers can request `?local=1` to limit the result to their own agents.

#### Open threads

`threads` lists each open thread that the caller can open:

```ts
type OpenThread = {
  id: string; // the ID of the thread routes
  agentId?: string; // private thread
  roomId?: string; // room thread
  gateway?: string; // linked gateway only
  title: string;
  lastActivityAt: number; // epoch milliseconds
  unread: boolean; // false while the thread works
  working: boolean;
  excerpt?: string; // the last message, as the agent `excerpt`
  ownExcerpt?: true; // the caller wrote that message
};
```

It has each open private thread of the caller with each visible agent, and each open thread of each live room that
the caller can open. It includes empty threads, quiet threads and threads with only people. It does not include
closed or deleted threads, archived rooms or copies of rooms that a linked gateway hosts. The list is empty when
continuous-session mode is off. An answer to `?local=1` then has no `threads`, so that a linked gateway does not
read the threads as closed.

`excerpt` is plain text of at most 120 characters, and `Sent <file>` for a message with only files. A thread without
an own message has none. In a room thread it is the newest message of a person or an agent. Thread summaries and
subagent reports are not messages.

The title is the stored title, else the first line of the first own message, else
`New thread`.

- A private thread, and Main (`mainUnread`), is unread when its newest finished reply is newer than the read mark
  of that conversation and nothing runs in it.
- A room thread is unread when a message of an agent or of another person is after the read mark of the thread and
  nothing runs in it. No thread of a room is unread before the first `GET /api/rooms` or `GET /api/me/open-loops`
  of the caller sets the state of that room. An activity read never sets it.
- The first activity read of a person saves a baseline for this list and `mainUnread`. An older reply or message is
  not unread. Open loops does not use this baseline.
- Handling an item in Open loops does not change `unread`.

The threads of linked gateways have `gateway`, and a qualified `agentId` or `roomId` (`<id>@<name>`). Their state
uses the read marks of the account of the link on that gateway. A linked gateway that does not answer in time, or
that sends no `threads` (version 0.34 or older, or Natural conversations off there), gives no threads and no
`mainUnread`. All other items stay.

`threadGateways: { [name]: boolean }` has each linked gateway that answered: `true` when its threads are in
`threads`, `false` when it sent no thread list. A gateway that did not answer is not in it. It is `{}` when no linked
gateway was asked. An answer to `?local=1` does not have this field.

`PUT /api/me/agent-read` accepts `{ agentId, seenAt }` and returns `{ ok: true }`.
Seen timestamps are in milliseconds and only move forward. The serving gateway
keeps marks per account and uses the first activity read or mark as a baseline
for old replies. In multi-user mode, both routes require authentication.

`PUT /api/me/agent-read` also accepts an optional `thread`: a thread ID, or `null`
for Main. With `thread`, the call moves only the read mark of that conversation,
which the open-loops list, `threads` and `mainUnread` use. Without it, the call moves only the agent mark.
When a conversation mark moves, the status sockets of the caller get an `agent_activity` frame.

With `thread` and a linked agent ID (`<agentId>@<name>`), the gateway saves the mark and then sends it to that
linked gateway, with the raw agent ID, when the request may use links. It waits at most 3 seconds. A failure of
the linked gateway is no error. A linked gateway of version 0.33 or older does not know `thread`. There, the
call moves the sidebar mark of that agent, for the account of the link only, up to that reply.

### Open loops

`GET /api/me/open-loops` returns `{ items, closed, questionCheck }` for the caller: all visible
continuous-session agents and all rooms that the caller can open. Each item is:

```ts
type OpenLoop = {
  id: string; // stable for the conversation, opaque
  type: "question" | "loop" | "reply" | "run" | "thread";
  status: "waiting" | "new" | "working" | "quiet";
  due?: string; // YYYY-MM-DD, on a question, a posted item or a waiting memory loop
  page?: true; // a waiting question or posted item whose page can be answered
  agent: { id: string; name: string; avatar?: string };
  place: {
    kind: "main" | "thread" | "room" | "room-thread" | "none" | "memory"; // none: a posted item without a chat
    opens?: "chat" | "room" | "runs"; // memory loops only: what href opens
    room?: { id: string; name: string };
    thread?: { id: string; title: string; hidden?: true }; // hidden: in no thread list, so no close
  };
  text: string; // plain text, at most 240 characters
  at?: number; // epoch milliseconds; absent only on a memory loop with no stored date
  href: string; // app path without the base path
  source?: { url: string; title?: string }; // posted items only
  key?: string; // posted items only
  read?: boolean; // waiting items only, see Read state
};
```

Items are grouped and ordered:

- `waiting`: one item for each agent question that the caller did not answer yet.
  `id` is the ID of the question, `text` the question, and `at` the time of the reply
  that first asked it. Items with a due date come first, earliest first. Then the
  others, oldest first.
- `new`: one item for each Main, private thread, room or room thread with an unread
  agent reply. Newest first.
- `working`: one item for each agent and conversation with a live run. `text` and
  `at` come from the request. Newest first. A room can also be `new`.
- `quiet`: open threads with a message, no unread reply and no live run. `text` is
  the thread title. Oldest first. A room thread only between people is not listed.

A listed question changes two of these rules for its conversation. There is no `new`
item while the newest finished agent reply is the reply that asked it. A later reply
that asks nothing gives a `new` item beside the question. A thread with a listed
question has no `quiet` item.

The Open loops page does not show `quiet` items. The API and `open_loops_list` give them.

A `waiting` question or posted item has `page: true` when its text has a page: a top-level `openui-lang` block
that the chat can draw, with a `Button` that can answer, at the start values. A button that is off until the person
fills an `Input` or picks an option counts. The text is `context` for a posted item, and the reply of the exchange
for a question from a chat or a room. Other items do not have the field. An item of Main, of a private thread that is
not hidden, of a room, of a room thread or without a chat can have it: a project thread and a memory loop cannot. A
question from a chat or a room also needs `reply.message` in its exchange, so a question that was stored before this field has no `page`.

A thread is also not `quiet` while its newest message is not newer than its handled
time (`PUT /api/me/open-loops/handled`). A new message brings it back.

Closed and deleted threads, archived rooms, copies of rooms that a linked gateway hosts, and job and
webhook runs are not listed. [Memory loops](#memory-loops) of team jobs and team webhooks are. The list is empty when continuous-session mode is off.
In multi-user mode, a request without an account gets 401.

Read marks are kept per conversation. Main and private threads use
`PUT /api/me/agent-read` with `thread`. Rooms use `PUT /api/rooms/:roomId/read`,
and room threads use `PUT /api/rooms/:roomId/threads/:threadId/read`. On first use,
older replies in Main, private threads and room threads are not `new`.

`questionCheck` is `true` when a `maintenance` model is set. Then that model checks
each agent reply in Main, private threads and hosted rooms, after the reply is saved.
A question stays until the check of a later reply in that chat finds it answered, or
until the person handles it. A question that its agent asks again with other words updates its item. The item keeps its
`id` and `at`. A person who closes a thread handles their questions in
it, and a delete removes them. A thread that closes by itself keeps them. A room question shows only to the person it is for, and
only while that person can open the room. When the questions of a person change, that
person gets an `agent_activity` frame. A failed check changes nothing.

#### Read state

A person can mark a waiting item as read. It stays open, in the list and in the count. The order of the list does not
change. Only `waiting` items have `read`, and `open_loops_list` does not give it. The gateway keeps the state for each
person and across restarts, so a mark changes nothing for other people, also on a shared memory loop.

`PUT /api/me/open-loops/read` takes `{ id, text, read }` and answers `{ ok: true }`. `text` is the item text that the
person saw. When the agent changed the question in the meantime, the item stays unread. A bad body gives 400. A request
without an account gives 401 in multi-user mode. An unknown ID, a forbidden ID and an item that does not wait give 404.
After a mark, the caller gets an `agent_activity` frame.

A read item is unread again when:

- its text changes (letter case and outer spaces do not count);
- an agent asks a handled question or posted item again (its `at` changes). A new note on a memory loop changes `at`,
  but not the read state;
- its due day arrives, in the time zone of the gateway that owns the item. An item marked on its due day or later stays
  read;
- a `handled: true` call with `reply: true` names it.

A close without `reply` and its undo keep the mark. A write drops a mark older than 30 days when its item does not wait.

#### Closed by agents

`closed` holds what an agent or the memory keeper closed in the last 7 days, newest close first:

```ts
type ClosedLoop = {
  id: string; // the ID that the item has when it is open
  type: "question" | "loop" | "thread";
  agent: OpenLoop["agent"];
  place: OpenLoop["place"];
  text: string; // as in the open list: question, loop title or thread title
  href: string;
  source?: OpenLoop["source"];
  gateway?: string; // linked items only
  closed: { at: number; by: "agent" | "keeper"; reason?: string; unanswered: boolean };
};
```

- `reason` is one line of at most 240 characters. A record from before this field has none.
- `unanswered` is true when the item waited for the caller, an agent closed it and did not say `answered`.
  It is false for a thread, for an item that did not wait and for each close by the keeper.
- The people who see a closed item are the people who saw it while it was open, with the same checks at
  each read: a question or posted item shows to its person, a thread to its owner, and a memory loop to
  each person who can open that memory.
- A close by the person, a job that clears its failure, an answer that the question check finds and the
  idle close of a channel thread give no record. A thread with no message from the user is deleted.
- Reopen: `PUT /api/me/open-loops/handled` with `handled: false` for a question, a posted item or a memory
  loop (404 after 7 days), and `POST /api/agents/:id/threads/:threadId/reopen` for a thread.
- A thread close does not touch its questions. A question stays `waiting`.

#### Linked gateways

A list has the items of the gateway that answers only. A linked gateway never passes on the items of its own
links. The relay changes `closed` as it changes `items`, and gives an empty `closed` for an older linked gateway. To read a linked list, call `GET /api/relay/gateways/<name>/api/me/open-loops` for each linked gateway.
The linked gateway answers as the account of the link, with its own checks. The relay changes these fields:

| Field | Value |
| --- | --- |
| `gateway` | The name of the link. Local items do not have this field. |
| `id` | `<id>@<name>` |
| `agent.id` | `<id>@<name>`. An agent of this computer in a linked room has its local ID and avatar. |
| `agent.avatar` | A URL that works on this gateway. |
| `place.room.id` | `<id>@<name>` |
| `href` | `/chat/<agent>@<name>`, `/rooms/<name>/<room>` or `/agents/<agent>@<name>/...`, with its query. |

The relay leaves out an item when its agent ID can not pass the relay, or when `<agentId>@<name>` is the exact
ID of a local agent.

For the exchange, `handled` and `read`, send the item ID without `@<name>` through the same prefix. The exchange is not
changed. The post and withdraw routes (`/api/me/open-loops/posts`) do not pass the relay. A linked gateway that
is offline gives `gateway_offline` with status 502. A linked gateway without Open loops gives its own 404.
The read state is on the gateway that owns the item, for the account of the link. An older linked gateway sends no
`read` and answers the `read` route with its own 404. A client reads a waiting item without `read` as unread, and
cannot mark it.
A room shows only in the list of the gateway that hosts it.

#### Memory loops

The open loops that agents keep in memory are in the list, with type `loop`. The list reads
only the agents above, and of each agent only these memory documents:

- the private memory of the caller;
- the memory of a room, when the agent is a local member and the caller can open the room now;
- the memory of a team job or a team webhook, when the caller may read the team runs of the
  agent (an admin with access to it).

Slack and Mattermost places that are not a room have no page, so their loops are not listed.

```json
{
  "id": "WyJtIiwicGlsb3QiLCJ1c2VyOmxvY2FsIiwidF8yIl0",
  "type": "loop",
  "status": "waiting",
  "agent": { "id": "pilot", "name": "pilot" },
  "place": { "kind": "memory", "opens": "chat" },
  "href": "/chat/pilot",
  "text": "Order seeds?",
  "due": "2027-01-08",
  "at": 1798552800000
}
```

- A loop is `waiting` when it has a `question` and `waitsOn` names the caller: their full or
  first name, or `user` in their private memory or on a single-user gateway. Else it is `quiet`.
- `text` is the question of a waiting loop, else the title. `due` is on a waiting loop only.
- `href` is the chat of the agent, the room, `/agents/<agent>/schedules/<job>/runs` or
  `/agents/<agent>/webhooks/<name>/runs`.
- `waiting` items with a due date come first, then the longest wait. In `quiet`, threads and
  loops are one group, oldest first. An item without `at` comes last.
- The exchange is `{ reply: { text, at? } }` with the note. It marks nothing as read.
- `handled: true` closes the loop in memory, for all people who see it. `handled: false`
  puts it back with the same ID, fields and dates, also when it became a decision. Undo works
  for 7 days. `at` in the body has no effect.
- An agent closes a loop of the memory of its own conversation with `topics_update`. `resolve` and `drop`
  of an open loop need `note`, the reason, and take `answered`.
- In a run with a person, an agent also closes and tags each of its own memory loops that
  [the list of the run](#read-the-list-in-a-run) holds, from each conversation: `open_loops_withdraw` with `id`,
  and `open_loops_tag`. A close by ID shows in `closed` and Undo puts it back.
- A repeated close or Undo succeeds and changes nothing. An unknown ID and a forbidden ID
  both give 404.
- Memory loops need no `maintenance` model.

#### Posted items

#### Read the list in a run

An agent reads the list with the `open_loops_list` tool. It takes one optional argument, `offset` (default 0).
It takes no person and no agent: the gateway finds the person from the run. It changes nothing.

| Run | List of |
| -- | -- |
| Main or a private thread, also from a paired direct message | the owner of the chat |
| A room or a room thread | the member who started the run, or the chain of agent mentions |
| A private scheduled job (on a single-user gateway, each job) | the owner of the job |
| All other runs | nobody |

The tool refuses a team job, a webhook, a shared channel, an unpaired direct message, a room run from a channel
message, an `ask_agent` run, a job script, a run outside continuous sessions and a turn with an extension input or a
subagent report.

The list is the list of `GET /api/me/open-loops` for that person, plus the lists of the linked gateways. When another
person can read the room of the run (another owner, a share or a connected channel), the tool returns only the items
of that room, and asks no linked gateway.

The result has `items` (at most 50), `total`, `counts`, `remaining`, `missingGateways`, `questionCheck` and `note`.
Each item has `type`, `status`, `agent`, `agentId`, `gateway`, `place`, `text`, `due`, `since`, `age`, `link` and
`source`. `total` and `counts` cover the whole list. A question or posted item of the agent of the run on
this gateway also has `id`, for `open_loops_withdraw`. The list has no closed items.

A memory loop of the agent of the run on this gateway also has `id` and `note`, and `waitsOn` when it is set. A loop
in the memory of a team job also has `job: "disabled"` or `job: "deleted"` when the job is off or gone. A paused job
and a finished one-time job are `disabled`. A pause can end by itself, so the mark is a hint. A job that is now
private gets no mark. A private job, and each job of a single-user gateway, saves its loops in the private memory of
its owner, without the job, so these loops get no mark.

#### Post and withdraw

An agent posts a question or a loop with the `open_loops_post` tool, and withdraws it with
`open_loops_withdraw`. It tags a memory loop with `open_loops_tag`. A job script calls the same tools on `POST /internal/tools`, or uses
[`mage open-loops`](cli.md#open-loops). The tools exist for agents that can run in continuous sessions.
Native subagents do not get them.

- `open_loops_post`: `key`, `question` (240 characters), `context` (16,000),
  `suggestedAnswer?` (1,000), `due?` (`YYYY-MM-DD`), `source?` (`{ url, title? }`, `http`
  or `https`), `waiting?` (default `true`), and `person?` (account ID or email, multi-user
  only). The result is `{ person: { id, name }, status: "new" | "updated" }`.
- An empty `suggestedAnswer` or `due` counts as left out. Text with only spaces or line breaks is empty. A `source`
  with an empty `url` counts as no source, and an empty `source.title` as no title. An update takes the stored value
  away, as an update without the field does. A wrong value that is not empty gives a 400 error.
- The tool and `POST /api/me/open-loops/posts` refuse a `context` with a block that the person cannot see. That is a
  top-level `openui-lang` block that cannot be drawn, or a block that can be drawn but has no fence lines. The error
  (400) starts with `context: ` and says how to correct the block. Nothing is saved. A block in a quote or a list, and
  a block that loses only one part, are accepted. The alerts of scheduled jobs and the questions of extension threads
  are never refused.
- `open_loops_withdraw`: `reason` (required, one line), exactly one of `key` and `id`, `answered?` and
  `person?`. `answered: true` says that the person answered the question, here or elsewhere. The item goes to
  `closed` with the reason.
  - By `id`: only an item that `open_loops_list` can show in this run. A run without a person cannot use `id`.
    `id` also takes the ID of a memory loop of the agent. The gateway closes it in memory, with the reason. Each
    person who can open a room or team memory can read the reason.
  - By `key`: from any run of the agent. In a room that other people can read, only an item that the list of
    the run shows. A room run without a person withdraws nothing.
  - An unknown item, an item of another agent and a hidden item give the same message.
- `open_loops_tag`: `id` (a memory loop of the list), `waitsOn` (`user` for the person of the run, the name of
  another person, or `null` to clear all three waiting fields, at most 100 characters), `question` (one sentence, at
  most 240 characters, required unless `waitsOn` is `null`) and `due?` (`YYYY-MM-DD`; left out, the stored date
  stays). The result is `{ status: "tagged" }`.
  - `closeOrKeep: true` says that the question asks to close or keep the loop. It needs a `waitsOn` that is not
    `null`. The loop keeps this mark for good, and a second `closeOrKeep: true` is refused and changes nothing.
  - It changes only the waiting fields and the date of the loop. It removes no other loop.
  - Outside the private memory of the person, a multi-user gateway stores their name in place of `user`.
  - Each person who can open a room or team memory can read the question.
  - Only a run with a person can use it. It follows the access rules of a withdraw by `id`.
- A scheduled job with the delivery target `openLoops` posts an item with the key `job:<job id>`. Its context starts with the count and the time of the last run. A tool call, a job script and these routes cannot change or withdraw it, also with the same key.
- Outside a run, `POST /api/me/open-loops/posts` posts and `DELETE` on the same path
  withdraws. The JSON body is `agent` and the fields of the tool (a withdraw takes no `id`). The result is the same.
  `agent` must be an agent that the caller can see and that can run in continuous sessions,
  else 404. The item goes to the caller only: another `person` gets 403.
- In a run, the agent is the agent of the run. Agent, person and key name one item, so a
  post outside a run can update an item of a run.
- Default person: the owner of a private run or job script, or the member who started a
  room run. A team or shared run must name one. A single-user gateway always uses the owner.
- The person must have access to the agent, must pass the CLI runtime rules and must have
  continuous sessions on. Only that person sees the item, while they can see the agent.
- A question is `waiting`. A loop (`waiting: false`) has type `loop` and status `quiet`. The page does not show it.
  `open_loops_list` still gives it.
  Both show without a `maintenance` model.
- The item keeps the chat of the run when the person can open it. A question that the agent
  posts and also asks in the reply of that run shows once.
- A handled posted item stays 30 days. A new post under its key opens it again and removes the record of a
  close. A question that an agent withdrew stays 7 days.
- The exchange of a posted item is `{ reply: { text, at }, place }`: the context, then the
  suggested answer. `place` is `{ kind, room?, thread? }` with the raw IDs of where the item is now.
- `context` takes 16,000 characters. A longer one is refused: the error names the field and the limit, and nothing
  is saved. The alert of a job is not refused. Above the limit it arrives as plain text. A plain text that is still longer is cut with `[truncated]`.
- `PUT /api/me/open-loops/handled` with `handled: true` also takes `thread`: a private
  thread of the caller with that agent. An item without a chat keeps it as its place.

`GET /api/me/open-loops/exchange?id=<id>` takes the ID of a `reply`, `thread` or
`question` item. A question gives the stored exchange of the reply that asked it last.
The route returns `{ request?: { author, self, text, at }, reply?: { text, at, message?, answered? }, mark?, place? }`.
`text` is the full Markdown. For a hidden thread of a project and a memory loop, each drawn block is replaced by its
plain text, and so is each block of the `request` of a room. `reply.message` is the ID of the reply in the chat or
room feed. A posted item does not have it. To answer the page of that reply, send
`answer: { to: { message }, values }` to `POST /api/agents/:id/messages`, or to the message route of the room or room
thread. `reply.answered` is the saved answer (`by`, `at`, `values`) of a reply item of a room. `place` is only on a
posted item. With an unread reply, `reply` is the newest agent
message. Else, a request with no answer comes back alone. `mark` is the read mark of
the reply: its finish time for Main and private threads, its sequence for rooms and
room threads. An unknown ID and a forbidden ID both give 404.

`PUT /api/me/open-loops/handled` takes `{ id, at, handled }`, with `id` and `at` of a
list item, and answers `{ ok: true }`. It says that the caller is done with the item.
It does not change the chat or the read marks. `handled: false` undoes it. An unknown
ID and a forbidden ID both give 404. After a change, the caller gets an
`agent_activity` frame.

- `reply: true` says that the mark follows a reply of the person. A memory loop that waits and had a
  `closeOrKeep` question then stays open: the gateway clears its waiting fields and sets its update date. A second
  `reply` to it changes nothing. For a loop without such a question, `reply` has no effect.

- An accepted send with `answer` in a private chat handles the open questions of that conversation whose
  exchange has this reply as `message`, also a posted item that the question check joined with the reply. The
  reply is handled too, so a check that ends later asks nothing. A retry changes nothing more. A typed message, a
  refused answer and a 409 handle nothing. An answer in a thread that started from Main leaves the item of Main.
- An accepted send with `answer` in a room or room thread handles the questions of that reply for each person who has
  one, also a posted item that the question check joined with the reply. A check that ends later stores no question.
- A handled question is not listed and does not count as waiting. The reply that asked
  it last is handled too. The same question in a later reply is a new item with a new
  ID. The gateway removes a handled question one day later, at the next write; until
  then, `handled: false` puts it back.
- A handled reply gives no `new` item. A newer reply of the conversation does. A check
  that ends after its reply was handled stores no question.

A `subscribeStatus` socket receives `{ type: "agent_activity", agentId }` for
its owner's changing activity and can refetch the summary.

It also receives `{ type: "room_activity" }` when an agent run starts or ends in
a room, or in a thread of a room, that the user can access, and for each new message
in a thread of such a room. A read mark of a room thread that moves sends it to the
sockets of the reader only. The frame names no room. The client reads its room lists again. Linked gateways pass the frame through.

It receives `{ type: "sidebar_changed" }`, with no other field, when an extension
says that its sidebar items changed for this account or for everyone. Read the
items again.

### Last focused tab

`PUT /api/me/agent-focus` accepts `{ agentId, thread }` and returns `{ ok: true }`.
Use a thread ID or `null` for Main. The agent's own gateway saves the value per
user and agent. A save for a qualified linked agent ID is forwarded to its gateway
with the plain agent ID and returns HTTP 502 if the peer save fails. After a
successful forward, the calling gateway also records the focus under the qualified
ID. Each saved entry carries `at`, the save time in epoch milliseconds.

`GET /api/me/agent-focus` without `agentId` returns `{ agentId, thread }` for the
most recently focused agent, or both `null`. It skips deleted, hidden and
non-Durable agents, and linked agents whose peer is unreachable or untrusted.
`thread` is the saved open thread or `null` for Main. Entries saved before `at`
existed are ignored here.

`GET /api/me/agent-focus?agentId=<id>` returns `{ thread }`. It picks the conversation
with the newest assistant reply newer than both the agent's read mark and the
caller's baseline. Candidates are Main and the caller's open threads. When
there is no unseen reply, it returns the saved open thread or `null` for Main.
The lookup can initialize the baseline. The read mark advances through
`PUT /api/me/agent-read`.

Both routes support local and linked agents. The owning gateway requires Durable
mode and a visible agent. Multi-user gateways require authentication.
The sidebar looks up focus when switching agents. Explicit conversation links
open their target directly.

For trusted link requests, `GET /api/me/agent-focus?agentId=<id>&local=1` returns
the saved open thread or `null`, along with `replies: { main, threads }`.
The owning gateway accepts the loopback relay guard or, through a reverse proxy,
a bearer verified by multi-user authentication without `Origin`, `Sec-Fetch-Site`,
or a cookie.
`main` is the latest Main reply time in epoch milliseconds and `threads` maps
open thread IDs to their latest reply times. A conversation with no reply has
time `0`. The calling gateway uses its own read mark for the qualified ID to
choose the tab. If the peer is unavailable or omits `replies`, the calling gateway
returns `{ thread: null }`.

### Chat

The WebSocket `send` message and `POST /api/agents/:id/messages` accept
`clientSendId`, a client-generated id of up to 128 ASCII letters, digits,
underscores or hyphens. Reuse that id to retry a composed send and mint a fresh
id for each new send. It deduplicates admission within the caller's Durable
Main, including after a gateway restart.

With Durable mode off, `GET /api/agents/:id/history?sessionId=durable-main` or
`sessionId=thread:<id>` reads the caller's own Durable Main or private thread in
the legacy message shape, read-only, and `GET /api/agents/sessions` lists them as
rows with `readOnly: true`. Agents and users without a Durable store get no rows
and no store is created. A send to `durable-main` returns 409, a send to `thread:<id>` returns 404,
and a WebSocket send gets `send_rejected`. Such a send never becomes a legacy
session.

With Durable mode on, send, history, and subscribe select the caller's Main
for active non-sandboxed agents when `sessionId` is absent or equals
`durable-main`. Logical keys such as `main` and `web-*` all resolve to that
Main. An explicit legacy session id uses the legacy runner. Ordinary sends
without a `clientSendId` also use the legacy runner. Main rejects project and
desktop turn IDs. Main sends on either transport and HTTP private thread sends accept an `attachments` array
with the `path`, `mimeType`, `filename` and `size` fields returned by
`/api/media/upload`. Only `path` and `mimeType` are required. The feed shows
the filenames, and the model receives images, extracted document text, or file
paths. Uploads have a 25 MB limit.

Both the agent list and agent detail include `durable: true` when Durable mode applies
to that agent for the caller. Otherwise it omits the field.
Durable HTTP sends return `202` with `{ status: "accepted", submissionId, inTurn? }`
after admission. A retry with the same `clientSendId` returns the same ID.
Each successful WebSocket send receives `{ type: "admitted", inTurn? }`.
The optional `inTurn` is the busy-turn admission decision (`steer`, `queue`, or
`interrupt`). Idle and duplicate admissions omit it.
Admission errors return an error status with `{ error }`. Read replies and
model failure notices in the feed. A linked agent route whose gateway sends no
response headers within 30 seconds returns `504 remote_timeout` with
`Retry-After: 5`. Connection failures return `502 gateway_offline`.
The socket receives ordered public `text` across tool
rounds, then `done` or `error`. Main send refusals carry `code: "send_rejected"`
and a readable `userMessage`. An `error` with `code: "run_failed"` means that
the feed has a failure notice for this run, also for a reply withheld by review,
so a client does not show the error a second time. If a provider retry replaces
text the socket already sent, the send ends with `error` and history shows the
stored reply.
A Main WebSocket subscription receives the owner's `active_turn` snapshots
and `history_updated` events for Main and their threads. Main events carry
`sessionId: "durable-main"` and thread events carry `sessionId: "thread:<id>"`.
The initial active snapshot covers Main. Clients get a thread's initial live
state from its HTTP feed and refresh it on matching events. `subscribeFeed`
still streams Main's feed.
An interrupted WebSocket send settles with `meta.aborted: true`.

The history route serves the existing simple or full view, paging, and active
turn fields. The synthetic id is identical across accounts and resolves using
the authenticated caller. Sidebar, search, compact, delete and share routes
continue to use legacy sessions.

Full history includes captured view references on tool calls and results. The
existing `POST /api/agents/:agentId/sessions/:sessionId/mcp-apps/:toolCallId/:operation`
route accepts `durable-main` when Durable mode applies and reads the
caller’s record. An unknown record or a record owned by another user returns
404.

### Stop

`POST /api/agents/:id/stop` stops the current run in the caller's Durable Main.
Send `{ "runId": "<observed id>" }` to bind the stop to a specific run, or omit
the id to stop whichever run is current. Both outcomes return HTTP 200.
`{ "status": "stopped" }` confirms the abort. `{ "status": "already_finished" }`
means Main was idle or the supplied id no longer matched. The route returns
403 when the caller lacks access and 404 for unknown or non-Durable agents.
Queued sends kept by the abort start immediately afterward. If the gateway
restarts before they start, it resumes them for callers with Durable Main access.

Main also accepts trimmed `/stop` and `/abort` as unbound stop commands, including
sends without a `clientSendId`. The HTTP send returns the same stop result.
WebSocket sends return `done` with `meta.stopStatus` set to `stopped` or
`already_finished`, or an `error` with message `Forbidden` when access is denied.
The model and the transcript receive neither command.

### Memory

`GET /api/agents/:id/memory` reads the authenticated caller's memory for the
agent. The feed access check applies. Denied callers receive 403 and
ineligible agents return 404. An empty memory returns 200 with empty lists.

- `topics` entries contain `id`, `kind` (`open`, `decision`, or `digest`),
  `title`, `note`, `refs`, and `updatedAt`. Resolvable references contain
  `id`, `role`, `sender` when present, `timestamp`, and a clipped `text` quote
  from the caller's public Main feed. The newest resolved reference supplies
  `updatedAt`. When no reference resolves, the stored topic timestamp
  supplies it, or `null` when the topic has none. A thread digest also has
  `threadId`. An open loop can also have `waitsOn` (`user` for the caller, else
  a person's name), `question`, and `due` (`YYYY-MM-DD`). The records of closed
  loops are not returned.
- `plan` contains `goals`, `nextSteps`, and `updatedAt`.
- `gauge` contains `inputTokens` from the active context since the latest
  seam and `ceilingTokens` from the Main model's compaction ceiling, or
  `null` when the ceiling is unavailable. For a CLI runtime agent,
  `inputTokens` is the size of the Main CLI session (reported or estimated,
  0 with no session) and `ceilingTokens` is its renewal limit: from the
  window that the CLI reported for the configured model, else 150,000.

`POST /api/agents/:id/memory/topics/:topicId/drop` takes a JSON body with the
displayed `title` and removes a matching open loop from the caller's memory.
The gateway keeps a record of the close with the caller for 7 days.
It returns 204 on success, 409 when the ID is missing or the title has changed,
and 400 when the matching topic is a decision or summary. Send
`Content-Type: application/json` to avoid a 415 response. The same access and
eligibility checks apply as for the read route.

A dashboard's `chatHref` for a caller with access to an eligible Durable
agent is `/chat/<agentId>?dashboard=<id>`. This opens Main alongside the
dashboard, including for legacy dashboards. The legacy session and new-chat
links still apply when Durable mode is off or the agent is ineligible.

### Context details

`GET /api/agents/:id/context` gives the numbers of one chat, from its last memory refresh to now.
Without `thread` it reads Main. The answer has `Cache-Control: no-store`. The type is
`AgentContextDetails` in `@mage/shared`:

- `refreshedAt`: the last memory refresh (epoch ms), or `null`.
- `counted`: `{ unit: "request", count }`. A CLI runtime agent has `unit: "reply"`.
- `runtime`: `{ name }`, only for a CLI runtime agent.
- `model`: `{ id, contextWindow }` of the configured primary model.
- `context`: `{ usedTokens, limitTokens, estimated, parts }`. `limitTokens` is the limit of the memory gauge. `parts` has `instructions`, `tools`, `summary`, `user`, `assistant` and `toolResults`. They are estimates that add up to `usedTokens`. Without a request with a size, `estimated` is `true`.
- `cache`: `{ lastRequest, all }`, each `{ read, write, input }` tokens or `null`.
- `cost`: US dollars at list prices, as `{ total, input, output, cacheRead, cacheWrite, lastReply: { requests, total }, lastRequest }`. It is `null` before the first request. It is `{ unknown }` with `no_price`, `not_reported` or `partly_reported` when the numbers are not known.

A thread that started from a Main message counts only its own requests. A failed or stopped request
with tokens counts, but it is never the last request. A CLI reports one usage for each reply, so a CLI
agent has `parts: null`, `cache.all: null` and an unknown cost.

The gateway checks the [level](configuration.md#context-and-cost-of-a-chat) first (403). Then it
checks the chat: Main answers 403 and a thread 404, as for the feed. The memory route gives
`contextDetails: true` to a caller who can use this route.

### Feed

When Durable mode applies, `/api/agents/:id/feed` exposes the caller's Main.
IDs take the form `m_<entry id>` and remain stable across gateway restarts and
context resets. An assistant item groups consecutive answer and tool rounds.

User items carry a `sender` and a `surface` of `web`, `slack`, `mattermost`,
`webhook`, or `job`. Main shows closed-thread notes, background results, and
subagent reports as `role: "event"` items. Private threads also show subagent
reports. The event's `text` contains only the outcome. Web feed search and
thread previews ignore subagent events. Agent session history, memory, and
compaction retain the original subagent report as a user message.

| Event kind | Fields in addition to `id`, `role`, `timestamp`, and `text` |
| --- | --- |
| `thread-closed` | `title`, optional `closeKey`, optional `surface` (`web`, `slack`, `mattermost`, or `discord`), optional `group`, optional `threadId` |
| `background` | `name`, `surface` (`job` or `webhook`), `status` (`done`, `unanswered`, or `aborted`), `run` |
| `subagent` | `label`, `run`, `status` (`done`, `error`, or `interrupted`), optional `error`, optional `instruction` |

A closed-thread event does not split an answer. The feed shows only the latest
close per `closeKey`. This key stays the same when the thread closes again,
even if `threadId` is absent. For old notes, the server reads the original
request ID. A legacy note for a known thread with no user turn of its own
is hidden. If the server cannot recover the thread identity, it omits
`closeKey` and keeps the row separate.
If `threadId` is present, the caller can reopen the thread with
`POST /api/agents/:id/threads/:threadId/reopen`. The web shows Reopen only if the current thread list contains that ID as closed.

Use the background event's `run` field as the key in `run=<key>` on a window
or message detail request. The run owner must have Durable feed access on the
agent that owns the run. A missing or foreign key returns 404. Do not combine
`run` with `thread`. Team-run feeds keep digests as user items with a
`run` key (see Team runs). Run windows also return
`run: { name, surface, startedAt, status? }`. The status is absent until the
run settles.

`POST /api/agents/:id/messages` also takes an optional `answer`. Use it to answer
a drawn block in a reply of the agent:

```json
{
  "message": "I pick celadon.",
  "clientSendId": "pick-1",
  "answer": { "to": { "message": "m_12" }, "values": { "glaze": "celadon" } }
}
```

Only a send to Durable Main or to a thread takes `answer`. `message` is the text
that the agent gets. `values` is an object with string, number, boolean or
`null` values. Its JSON form has a limit of 32 KB.

The gateway returns `400` for a wrong form and for the text `/stop` or `/abort`.
It also returns `400` for an answer in a legacy chat or a new thread. For rooms, see [Rooms](#rooms). A
WebSocket send to Durable Main with an answer gets `send_rejected`. The gateway returns `404` when `to.message` is not a reply of the agent
with a drawn block. It returns `409` while the run of that reply is live. A
reply that a person stopped takes an answer.

The `202` body of an answer has the saved record in `answered`:
`{ by: { id, name }, at, values }`. A retry with the same `clientSendId` returns
the same record. Each reply takes one answer. Another `clientSendId` returns
`409` with `{ error, answered }`, and the gateway saves no message. A
`clientSendId` of another message also returns `409`. That body has no `answered`
when the reply is still open.

A subagent event starts a new answer group. Its `text` contains the report
output with a trailing standalone `DONE` line removed. Its `run` is the
subagent run ID used by `mage subagents status` and `mage subagents logs`.

Assistant items with channel delivery include `deliveries`, an array of
`{ surface, state }` entries. A delivery is `pending` while queued or sending,
`sent` after a channel receipt, or `uncertain` when the post could not be
confirmed. Delivery changes appear in live feed frames.

An assistant item with an answered block includes `answered`:
`{ by: { id, name }, at, values }`. Live feed frames send the changed item. A
thread has the record when it starts at the answer message or after it. An
answer in a thread does not change Main.

Assistant items and the current `live` state can include a `plan` object
with `steps` (1–20 entries with `id`, `text`, `status`, and an optional
one-line `note` of 1–200 characters) and an optional one-line `explanation`.
Step status is `pending`, `in_progress`, `completed`, or `attention`.
The agent writes the note and status. Slack and Mattermost render an attention
step as `- [ ] text (needs attention)` and indent the note two spaces on the next line. The latest checklist replaces the previous one in the answer
group. It can arrive before any live text and stays on the assistant item
after the turn ends and across reloads and restarts. Its tool calls are
hidden from the activity trace and tool count.

An interrupted top-level tool produces one localized `role: "failure"` item
with `kind: "tool_interrupted"` after its round's tool results. It appears in
feed windows, watch updates, and compatibility history. The notice persists
across reloads and restarts and contains no tool arguments or output. Nested
calls inside replay-safe Code Mode do not produce a notice.

Native Main compaction adds a `role: "seam"` item with its own stable `id`,
`timestamp`, label `text`, and `reason` (`threshold`, `overflow`, or `manual`).
`carried.firstKept` gives the first retained entry ID and `carried.indexed` is
the number of older requests in the model's summary. All earlier feed items
remain pageable. A mid-run seam appears immediately before the grouped
assistant item for rounds after compaction. Earlier rounds keep their original
assistant item. The summary stays in model context.

| Request | Result |
| --- | --- |
| `GET /api/agents/:id/feed?limit=50` | Latest items in feed order with `hasBefore`, `hasAfter`, and the current `live` state. |
| `GET /api/agents/:id/feed?before=<id>` | Items immediately before the anchor. |
| `GET /api/agents/:id/feed?after=<id>` | Items immediately after the anchor. |
| `GET /api/agents/:id/feed?around=<id>` | Items around and including the anchor. |
| `GET /api/agents/:id/feed/search?q=<text>&limit=20` | Case-insensitive matches in public user and assistant text, newest first. |
| `GET /api/chat-search?q=<text>` | [Chat search](#chat-search) across all conversations of this gateway. |
| `GET /api/agents/:id/feed/messages/:messageId` | An assistant item's ordered parts, public reasoning, tool calls and results. |

Detail `parts` follow stored block order. Each part is a `thinking` block
with `thinking` text, a `text` block with its own `timestamp`, or a `tool`
block with a `call` including its status and result. The flat `reasoning`
and `toolCalls` fields are still available.

- A Durable assistant item has optional `hasTrace: true` when its public detail
  contains thinking or a tool call. Use it to load detail even when
  `toolCallCount` is zero. The feed window and search omit thought text.
- Thinking parts may have `startedAt` and `endedAt` in epoch milliseconds,
  live and in detail. An open or interrupted thought can lack an end time.
  Legacy thoughts can lack both times.
- Settled Code Mode children appear in creation order after their parent,
  including calls without a view. They keep the live ID and
  `parentToolCallId`. Detail includes available times and may include a
  successful text result capped at 2,000 characters plus an ellipsis. Failed
  children omit the preview. The child call owns its optional `view`. Live
  nested rows omit times and results, and legacy rows may lack those fields.
- A classified CLI call interrupted by Stop has `stopped: true`,
  `status: "error"` and `isError: true`, with no result or end time. Calls
  that finished before Stop keep their results and status under the stopped
  item. The item and its tool count survive reload even when Stop happened
  before the first saved partial.

Windows accept limits from 1 through 200 and one selector. Search accepts limits
from 1 through 50. Invalid limits or multiple selectors return 400. A missing or
out-of-scope anchor, or a detail request for a user message, failure notice, or seam,
returns 404. A superseded close in this feed still anchors `before` and
`after`, but is not returned as an item and does not anchor `around`.
Before the first send the caller's tail and search are empty.
Search and compatibility history omit seams and events. In compatibility history,
`activeContextUsage` counts input and cache tokens from the latest assistant
usage after the most recent seam. It reports zero until that usage is available.

Send `subscribeFeed` on `/ws` with the agent ID and optional window limit.
Each subscription starts at sequence 1 with a `feed_snapshot`. A snapshot
replaces the client window. For a `feed_delta`, update or append the listed
items by ID and then discard all items before `dropBefore` when present.
Both frames carry the latest `hasBefore` and `live` values and may include seams.
A user item that an agent passed on for a person (`project_send`) has
`agent: { id, for? }`: the ID of the sending agent and the name of the person.
Its `sender` is the name of the agent. Other user items have no `agent`.
A user item that a schedule or a webhook sent to a project has
`trigger: { kind: "schedule" | "webhook", about? }`, and its `sender` is the label
of the trigger. `about` is at most 80 characters of plain text. While this item is
the newest message, the sidebar item has `lastMessage`
`<label> woke this project`, with no name before it.
User items admitted as a steer or interrupt include that `inTurn` value in live
feed updates and history. Queued and idle sends omit it.
A frame can include `revokedCloseKeys`, the close keys of deleted threads.
Remove Reopen from matching cached rows without adding any rows to the tail.
Reconnects, changes coalesced during a pending send, and feed reorderings
receive a fresh snapshot.
While a run is live, `live.runId` and the compatibility `active_turn.runId`
carry its opaque stop id when available. The id stays stable through steers,
tool rounds, and after-run work. A kept-input run started by a stop receives
a different id. Idle feed windows have `live: null`.
If account or agent access is revoked or Durable mode is turned off, the
gateway ends the subscription with `feed_end`. Send `unsubscribeFeed` to stop
receiving updates.

Code Mode file and MCP views retain their nested call IDs in live and full
history. URL-encode the entire call ID in the MCP Apps route, including any
slashes. When Durable mode applies, either `main` or `durable-main` selects the
caller's Main in that route.

### Team runs

On a multi-user gateway, `admin` and `superadmin` callers with agent access can
read the agent's Durable team webhooks and jobs, regardless of their personal
Durable preference. Other roles receive 403 `{ "error": "forbidden" }`.
Single-user gateways, ineligible agents, and unknown run keys return 404.

| Request | Result |
| --- | --- |
| `GET /api/agents/:id/team-runs` | `{ parents: [...] }` with `key`, `kind` (`webhook` or `job`), `name`, `lastActivityAt`, and the latest 20 `children`. Each child has `key`, `status` (`running`, `completed`, `failed`, or `stopped`), and `time`. Times use Unix milliseconds. `lastActivityAt` is null before any run is admitted. |
| `GET /api/agents/:id/team-runs/feed?run=<key>` | Feed window for a parent or child. The `limit`, `before`, `after`, and `around` parameters match the feed API above. |
| `GET /api/agents/:id/team-runs/messages/:messageId?run=<key>` | An assistant item's public reasoning, tool calls and results. |

Parent keys are `hook:<route name>` and `teamjob:<job id>`. The parent feed
contains a passive digest per settled run. Each digest carries a `run` key
that can open the child transcript, including runs older than the latest 20.
Pass that key as a URL-encoded query value. Team histories are read-only and
have no entries in personal feeds, threads, search, or memory.

### Agent runs

An agent run is one `ask_agent` request from one agent to another. These routes
use the agent access check of `/api/agents/:id` on multi-user gateways. The
viewer sees only their own runs, and only if they can use the asked agent.
All these routes return 404 when Durable mode (Natural conversations) is off.

| Request | Result |
| --- | --- |
| `GET /api/agents/:id/agent-runs` | `{ items: AgentRun[] }`, newest first. It includes the runs where the agent asks or is asked. |
| `GET /api/agents/:id/agent-runs/:runId` | `AgentRunDetail`. An unknown run, a hidden run, or a run of other agents returns 404. For a run outside a room, the caller, path, children, waits, `ask_agent` steps and `steps.live.activity` name no agent of this gateway that the viewer cannot use. The first agent of the conversation keeps its name. A viewer who cannot use each agent gets no `steps.live.activity`. `?tree=visible` gives the same answer. |
| `POST /api/agents/:id/agent-runs/:runId/stop` | `{ status: "stopped" \| "already_finished" }`. It stops the run and all runs below it. It returns the same 404 as the detail route. |
| `POST /api/schedules/:agentId/:id/stop` | `{ status: "stopped" \| "already_finished" }`. It has the access rule of "Run now". It returns 409 while the check script runs. |

For a job or webhook run, `?conversation=<run key>` on the run list gives the agent runs that this run asked for.
The keys are `job:<job id>:<time>` and `webhook:<name>:<delivery>`.
`origin.source` on `AgentRun` and `AgentConversation` is `{ run, name, kind, schedule?, team? }`.
`kind` is `job` or `webhook`. `schedule` is present only for a job. Such a conversation has no `origin.place`.
While a job can be stopped, `GET /api/schedules` gives `state.stoppable: true` for it.
Admins who can use the job agent can see and stop the runs of a team job or webhook.

The list accepts `conversation` (`main` or `thread:<id>`), `limit` (default 50,
maximum 200), and `before` (a run ID cursor). `conversation` selects only runs
asked directly from a chat with that ID. The gateway applies `limit` before the
asked-agent check, so a page can have fewer items.

`AgentRun` contains `id`, `conversationId`, `parentRunId`, `agentId`, `name`,
`callerAgentId`, `callerName`, `toolCallId`, `origin` (`kind`, `agentId`,
`conversation`, `request`, and the conversation `title`), `task`, `status` (`working`, `waiting`, `done`,
`failed`, or `stopped`), `waits`, `startedAt`, and `hop`. Optional fields are
`resumes`, `role`, `avatar`, `callerAvatar`, `waitingFor`, `endedAt`, `error`,
`stoppedBy`, and `handedOff` (the caller does not wait for the run in its turn).
`stoppedBy` is a display name: an agent name or a user name. It is absent for a stopped turn of an unknown user.
`needsOk: true` is set on a live run that asks, and on all runs above it, while a
request waits for the OK of the user. A request that has no answer yet, or that
ended without one, is not a run: no list or detail shows it.

A run on a [linked gateway](relay-configuration.md#agent-runs-on-linked-gateways)
has `gateway` (the link name), and its `agentId` is `<id>@<gateway>`. A live run
also has `offlineSince` while that gateway is not connected. Its detail has the
`reply` and the last steps that this gateway read over the link. `working` leaves out agents of an offline gateway.

An agent run can also have these fields:

- `offline`: the periods without a connection to its gateway that overlap the run, as `{ startedAt, endedAt? }`. Periods shorter than 5 seconds are not kept.
- `stepsMissing` (detail): this gateway has no steps of the run.
- `fullView: false` (detail): the gateway that runs the run does not allow tool details for this account.

A detail request for a run on a linked gateway waits at most 2 seconds for new steps. Then it answers with the kept steps.

`AgentRunDetail` adds `reply` (optional), `steps` (`items` and `live`),
`hopLimit` (the limit that applies, never lower than the `hop` of the run), `user` (`{ name }`, absent when unknown), `path`
(`{ agentId, name, avatar? }[]`, from the first agent to the agent of the run),
and `children` (`AgentRun[]`, the runs that this run asked for, oldest first,
with the same visibility rule). `steps` contains all turns of the run, also
while a woken run works. A linked gateway with an older version sends none of
`hopLimit`, `user`, `path`, and `children`, and has no stop or
`askable-agents` route. The relay adds the gateway suffix to the agent IDs and
avatar URLs of these fields. It leaves `instructions` unchanged.

With `conversation`, the list also returns `working`: `{ agentId, name, avatar? }[]`.
It names each agent with a `working` run at any depth below the handed-off runs
of that chat, once, oldest run first.

`AgentRunDetail` also has optional `files` (of the request) and `replyFiles`:
`{ fileId?, name, size, mimeType }[]`. `fileId` is a media ID of the gateway
that answers, for `GET /api/media/download/:id`. It is absent for a file that
could not be copied. A live or stopped run has no `replyFiles`.

`AgentRunDetail` also has optional `additions`: the messages that the asking agent added with `ask_agent` `steer`, oldest first, each with `id`, `text`, `sentAt` and `readAt`. `readAt` is the time when the input got its place in the conversation of the asked agent. It is absent while the addition waits, and also when the run ended first. An addition is not an item in `steps`. For a run on a linked gateway, the optional `error` says why an addition did not arrive. Only the asking gateway sets it. The asking gateway also sets `waitsForOk: true` while the addition waits for the OK of the user of the linked computer. `needsOk` covers such an addition too.

The feed shows one `agent-reports` event for each report delivery, with
`reports` (`run`, `agentId`, `name`, `status`, `text`, `error?`, `stoppedBy?`,
`endedAt`) and an optional `request` (`id`, `text`, `later`).

The `agent_run_changed` WebSocket event contains `runId`, `status`, and
optional `owner` and `agentId`. The gateway sends it for the caller of the run,
for the asked agent, and for the agent where the conversation started. Multi-user gateways send it only to the owner.
For a room run, the event has `roomId`. The gateway sends it to each person who can open the room.
The gateway also sends it when the linked gateway of an unfinished run connects or disconnects.
When a thread gets or changes its title, the gateway sends it for the last run of each conversation of the thread.

### Agent conversations

A conversation holds the runs that one request caused. These routes also read the
conversations of each room that the user can open now. A room conversation has `origin.room` and `origin.user`. Else, these routes read only the
conversations of the signed-in user, from the store of this gateway. They return
404 when Natural conversations is off for that user.

| Request | Result |
| --- | --- |
| `GET /api/agent-conversations` | `AgentConversationsResponse`: `running` (all running conversations, only without `before`) and `items` (one page of ended ones). |
| `GET /api/agent-conversations/runs` | `AgentConversationRunsResponse`: `items` (`AgentRun[]`). The first page has all live runs and one page of the others. |

Both responses have `counts` (`conversations` that run, and distinct `agents`
with a `working` run), `agents` (`{ agentId, name, avatar? }[]`, every agent in
the visible runs, by name), `live`, `access`, and optional `user` (`{ name }`) and `next`.
`live` has the IDs of the running conversations that `counts` counts. An agent
with a `working` run has `working: true`. An agent of a linked gateway has
`gateway`. `counts`, `live` and `agents` ignore `agent` and `q`. `access` names the agents that the
viewer can use. When it changes, read the older pages again.

| Query | Meaning |
| --- | --- |
| `started` | `here` gives only the conversations that started on this gateway. It applies to entries, `counts`, `live`, `agents` and paging. |
| `agent` | An agent ID as the API gives it (`pom` or `pom@ridge`). The agent asks or is asked. |
| `q` | Text in the task, in the name of either agent, or in the title. Case does not count. `%` and `_` are plain characters. |
| `limit` | Ended conversations (default 30) or runs that are not live (default 50) on one page, at most 100. |
| `before` | The `next` value of the page before. An invalid value returns 400. |

- A run is visible when its asked agent is linked or the viewer can use it.
  Hidden runs are not in the lists, counts, `agents` or search. `parentRunId`
  is the nearest visible parent, or `null`.
- A request that waits for the OK of the user is not a run. It is not in the
  lists, counts, `agents` or search.
- A conversation is listed when it has a visible run. It matches when one
  visible run matches both `agent` and `q`. It then has all its visible runs,
  oldest first.
- A conversation runs while a visible run is `working` or `waiting`. Running
  ones come by newest start. Ended ones come by newest end.
- Runs come live first, then the others, each by newest start. A run that ends
  between two pages can be on both. Join the pages by run ID.

An `AgentConversation` has `id`, `title`, `origin` (`agentId`, `name`,
`avatar?`, `place?`), `request`, `startedAt`, `endedAt?`, `hopLimit`, and
`runs`. `place` is `Main`, the thread title or `Thread`. A conversation that a
linked gateway started has no `place` and an empty `request`.

The title is the thread title, if the thread has one. If not, it is the first
sentence of the request, at most 80 characters. Line breaks count as spaces. A
request without text uses the message of the first run that the viewer can see.

### Askable agents

`GET /api/agents/:id/askable-agents` returns the agents that this agent can ask
for the viewer. It has the same access check as the agent run routes. It returns
404 when Durable mode is off. While Agent Conversations is off, the answer is 200 with no agents and empty `instructions`.

```ts
{
  agents: { id: string; name: string; role?: string; avatar?: string; gateway?: string; working?: true }[];
  instructions: string; // the <available_agents> and <agent_hops> blocks of a new chat, "" without agents
  hopLimit: number; // the setting of this gateway; absent from an older linked gateway
}
```

`working` is true when the viewer has a `working` agent run of that agent. An
agent of a linked gateway has `gateway`, and its `id` is `<id>@<gateway>`. In
the chat of a linked agent, the relay adds the gateway suffix to each `id` and
avatar URL and sets `gateway`. It does not change `instructions`.

A local relay changes the runs and `working` of a linked agent's chat: an agent of
this computer has its local `id` and `avatar`, and no `gateway`. In
`askable-agents`, its `id` and `gateway` stay and only its `avatar` is local.

### One conversation

| Request | Result |
| --- | --- |
| `GET /api/agent-conversations/:id` | `AgentConversationDetail`: one conversation, with the row of the first agent (`first`) and its visible `runs`. Each row can have a `replyPreview` (plain text, at most 300 characters). |
| `GET /api/agent-conversations/:id?view=timeline` | The same body plus `timeline` (`AgentConversationTimeline`). Without the parameter, the gateway reads no steps of runs. |
| `GET /api/agent-conversations/:id/first` | `AgentRunDetail` of the first agent. The steps and the reply come from the chat, or the job or webhook run, where the conversation started. |
| `POST /api/agent-conversations/:id/stop` | `StopAgentConversationResponse`. It stops all runs and the turn of the first agent. For a conversation of a job or webhook it also ends that background run. No report wakes an agent. 409 for a conversation that started on a linked gateway. |
| `GET /api/agent-conversations/:id/runs/:runId` | `AgentRunDetail` of one visible run, without the names of hidden agents. The page uses it for a run of a linked gateway. |
| `POST /api/agent-conversations/:id/runs/:runId/stop` | Stops that run and the runs below it. |

The first row has `needsOk` while a request that the first agent made waits for the OK of the user. `.../first` and `.../runs/:runId` have `fullView: false` when the viewer may not use the Full view.

A linked gateway can read these routes through the [relay](relay-configuration.md#agent-conversations-on-linked-gateways).

The three routes for one conversation give the same 404 body when Natural conversations is off, the ID is unknown, the conversation belongs to another user, or the viewer can see no run of it. A room conversation follows the access to its room in place of the user: without it, each route returns that 404. Its `origin.room` and `user` name the room and the member who started it, and `canStop` is true for that member and the room owner. `first` and its steps come from the room log. `POST .../stop` and `POST .../runs/:runId/stop` return 403 to other members, and stop as in the room. `endedAt` of the page is absent while the page is live. `GET /api/agents/:id/agent-runs?conversation=…` also returns `conversations`: `{ id, startedAt, endedAt?, agents, working, runs }[]`, where `agents` and `runs` count the first agent.

`timeline` has these fields:

- `now`: the clock of the gateway.
- `bars`: the bars of each visible row, by row ID (`first` too), oldest first and without overlap. The last bar of a live row has no `endedAt`.
- `asides`: the times of other messages of the user in the chat that started their own turn. The text does not go out.

A bar is `work` (with an optional `label` from the tool step with the longest time, or the live line), `wait`, `unknown` (not recorded) or `offline` (the linked gateway of the run was offline, which replaces work and waits). A `wait` names the visible `runs` that it waits for. It has `beforeStart` for the wait for the start of a run. It has `chatFree` for a wait of the first agent between its turns in a chat. A wait for hidden runs has no names.

A conversation starts at the time of its request message. A run that needed an OK or a file copy starts when it becomes a run.

A room conversation also takes `?view=timeline`, with the access rule of the room. It has no `asides`. The waits of the first agent run from each of its messages to the end of the runs that the message asked for. Labels come from the steps of the run detail. A row without the necessary data is `unknown`. `origin.user.viewer` is true when the signed-in user started the room conversation.

### Requests to ask a local agent

A request of a linked agent reaches the page as a `device_approval_request` with
`tool: "ask_agent"`, `toolCallId` (the run ID), empty `cwd` and `arguments`, and
`ask`: `{ asking: { id, name }, asked: { id, name }, message, files?, runId,
conversationId, viaRunId?, parentRunId?, requestedAt, endsAt, connected }`. `files` is `{ name, size }[]`. For a conversation that started on the linked gateway, `parentRunId` is the asking run as that gateway sent it. The same `approvalId` sent again updates the
card. The page answers with `device_approval_answer`.

`GET|PUT /api/relay/device-settings?agentId=<id@gateway>&chat=<chat>` also has
`askAgents` (boolean). For a local agent, send `agentId=<id>&chat=<chat>&gateway=<link name>`.
`GET` returns `{ agentId, chat, askAgents }`. `PUT` accepts only `{ askAgents }`,
and any other body returns 400.

A request for an addition to a live run has `ask.addsTo`: the task of that run, cut to 300 characters. Its `runId` is the run that gets the addition, `message` is the whole addition, and `toolCallId` is the addition ID.

## Durable threads

Threads are private to the caller and their agent. Enable Durable mode for
the account to use these routes. In single-user mode the caller is `local`.
An unavailable agent or disabled Durable mode returns 404.

| Request | Body | Success |
| --- | --- | --- |
| `POST /api/agents/:id/threads` | Optional `{ messageId?, title?, dashboardId?, message?, clientSendId?, attachments? }` | 201 with the thread |
| `GET /api/agents/:id/threads` | | 200 with open and closed threads, newest activity first |
| `POST /api/agents/:id/threads/order` | `{ ids: string[] }` in tab order | 204 with an empty body |
| `POST /api/agents/:id/threads/:threadId/close` | `{ generation }` | 200 with the thread description (`closed: true`) |
| `POST /api/agents/:id/threads/:threadId/reopen` | | 200 with the open thread |
| `POST /api/agents/:id/threads/:threadId/rename` | `{ title }` | 200 with the thread description |
| `DELETE /api/agents/:id/threads/:threadId` | | 204 with an empty body |

`message` and `clientSendId` come together and start the thread with the first message of
the caller. The checks are those of `POST /api/agents/:id/messages`. `clientSendId` is a
UUID, and it becomes the thread ID. A missing or empty message, `/stop` and `/abort` give
400 before a thread exists. The first message can have `attachments`, as a message of
`POST /api/agents/:id/messages` has them. A file outside the inbound media directory gives
400. A blank `message` with files gives 400: the web app sends `Attached file(s).` for files
without text. If the message is not accepted, no thread stays. A second call
with the same `clientSendId` returns the same thread and sends nothing. An ID that is the
thread of another owner gives 404.

Each response row has `id`, `title`, `preview`, `createdAt`, `lastActivityAt`, `order`,
`closed`, `generation`, and optional `dashboardId` and `forkedFrom`. Dates are
Unix milliseconds. A stored title wins: a rename, or the generated title that
lands after the first exchange. Until then the title comes from the first new
user message (up to 80 characters), then `New thread`; a fork never borrows
the forked message as its title. Rename keeps the first line of `title`, trimmed
to 80 characters. It returns 400 for a blank title or for Main, and 404 for a
thread the caller does not own. A renamed title is never replaced by the
generated one, even if generation was already running. The preview
comes from the latest new message (up to 120 characters), then the forked
message, then an empty string. Activity starts at creation and follows the
latest new message. `dashboardId` is a caller-provided string of 1–128
characters and survives archiving and reopening.

The gateway saves the caller's open-tab order for each agent, including linked
agents on their owning gateway. Display open tabs in ascending `order`, with
Main pinned first. Older threads default to `createdAt`. Create and reopen
append at the right. Exclude Main from the reorder request. Unknown, closed
and other callers' IDs are ignored. Open threads omitted from the request keep
their order values.

Create an empty thread with no `messageId`. Supply a public `m_<n>` ID from
the caller's Main to inherit history through that user message or the whole
settled assistant answer. A missing or inaccessible message returns 404
`Message not found`. An unsettled assistant answer returns 409
`Message is still running`. The first send places a snapshot of available
agent memory in model context before the new input.

Close requires the current generation. It starts at 1 and advances once per
successful reopening. Retrying a close for an archived thread at the same
generation completes any pending effects and returns the same description. A mismatched generation
returns 409 `Stale generation`. A live turn returns 409
`Stop the thread before closing it`. Closing `main` or `durable-main` returns
400 `Main cannot be closed`. Missing and other users' threads return 404
`Thread not found`. Closing a thread with no user turn of its own soft-deletes
it. Inherited turns do not count. The thread leaves the list without writing a
Memory digest or Main note, and subsequent requests by ID return 404. Each
close of a thread with its own user turns replaces the thread's Memory digest
and stores one model-visible note per generation, using only
the thread's own turns for its conclusion. Main shows only the latest close
row for that thread. Reopening finishes pending close effects and preserves
the digest. Reopening an already open thread returns its current generation.
Each close of a private thread, by this route or by the agent's `thread_close`
tool, publishes `history_updated` with `sessionId: "thread:<id>"` to the owner.

The agent's `thread_close` needs `reason`, one line. The thread then shows in `closed` of
`GET /api/me/open-loops` for 7 days. A reopen or a new message cancels the record or the request.

Delete requires a closed thread and returns 409 `Close the thread before deleting it`
for an open thread. Deleting `main` or `durable-main` returns 400
`Main cannot be deleted`. Deleted threads are excluded from results and return
404 `Thread not found` on later requests by ID, including a repeated delete.
The gateway retains the stored conversation and Memory digest.

Send with `POST /api/agents/:id/messages` and
`{ "sessionId": "thread:<threadId>", "clientSendId": "<client id>", "message": "<text>" }`.
The response is the same `202` admission acknowledgement as Durable Main.
Sending to an archived thread returns 409 `Thread is closed`. Read both open and archived
threads by adding `?thread=<threadId>` to the feed, feed search, or message detail
route. Forked messages keep their original IDs. Stop a running thread with
`POST /api/agents/:id/stop` and `{ threadId, runId? }`, or send `/stop` or
`/abort` with the thread's `sessionId`. Thread chat uses HTTP. Main keeps its
own WebSocket events, compatibility history, and channel delivery.

## Durable legacy chats

Both routes use the authenticated caller's canonical JSONL history for the
requested agent. URL-encode `:sessionId`, including any `#` or `%`. Both routes
accept archived chats by ID, read the file without backfilling from Pi, and
leave legacy files untouched.

| Request | Success |
| --- | --- |
| `GET /api/agents/:id/legacy-sessions/:sessionId` | 200 with `{ agentId, sessionId, title, archived, messages }` |
| `POST /api/agents/:id/legacy-sessions/:sessionId/continue` | 201 with the new [private thread](#durable-threads) |

The GET returns the full persisted `FullHistoryMessage[]` in transcript order
and a boolean `archived` flag. The POST takes no body and creates a thread whose
first model request includes a handoff with the legacy transcript and available
agent memory. The handoff points to `legacy_history` to recover older messages
and includes the archive flag when needed.

An unsafe session ID returns 400. Missing or foreign sessions and agents
unavailable in Durable mode return 404. Agent access denial returns 403.

## Artifacts

`GET /api/artifacts` lists captured agent files, external MCP App views, and accessible live room files newest first. Multi-user requests use the caller's own captures and current agent and room access. Dashboard and extension-frame views are excluded.

- `agentId` limits the list to one accessible agent and skips room files.
- `kind` accepts `file`, `app`, or `room-file`. `roomId` scopes the list to one accessible live room.
- `q` matches title, filename, app server or tool, or a stored thread title, case-insensitively.
- `limit` defaults to 50 and accepts 1 through 200. Pass `nextCursor` as `cursor` with the same filters to read the next page.

The response contains `items`, matching `total` before pagination, `agentTotal` before kind, room, and search filters, and `nextCursor` (null on the last page). On a linked gateway use `/api/relay/gateways/:name/api/artifacts`.

## Rooms

A room uses the owner's chat project ID. Create a room directly to list it
before the first message, or open a room for an existing project as its owner.
The `/api/chat-projects` routes require project ownership. Room routes use the
effective room role. Single-user mode uses `local` as the owner. Rooms are
available independently of the Durable mode preference.

| Request | Body | Success (200) |
| --- | --- | --- |
| `GET /api/rooms` | | `{ items: [{ id, name, role, ownerUserId, archived, pinned, unread, working, roomWorking, lastMessageAt?, lastMessage }] }`. Lists live rooms only. `working` is `true` for a run in the room or in one of its threads, and `roomWorking` only for a run in the room itself. `lastMessageAt` (ms) is the time of the newest message in the room from a person or an agent. Thread summaries, subagent reports and messages in threads do not count. A room without messages has no `lastMessageAt`. `lastMessage` is `{ author, text, own? }` for the same message, or `null` for a room without messages. `text` is short plain text, or `Sent <file>` for a message with only files. `own: true` means the viewer wrote it: a post that an agent made for the viewer has no `own`. An older linked gateway leaves `lastMessage` out, which differs from `null`. `?archived=1` lists only archived rooms, each with `archivedAt` (ms). |
| `POST /api/rooms` | `{ name, agentIds? }` | `{ id, name, role, ownerUserId, archived }` (201) |
| `GET /api/rooms/borrowable-agents` | | `{ items: [{ id, name, description?, avatar? }] }` for the caller's connected lending gateways. A stored image avatar is a URL to `borrowable-avatar`, never image bytes. |
| `GET /api/rooms/borrowable-avatar?agent=<id>@<gateway>&v=<version>` | | The lent agent's image, fetched from the lender over the link (`Cache-Control: private, max-age=3600`). Only for the user who owns the link. 404 with `no-store` when the lender is offline or the file is unusable. |
| `GET /api/rooms/recipients` | | `{ users: [{ id, name, email, image }] }` |
| `GET /api/rooms/:roomId` | | `{ id, name, role, ownerUserId, archived, owner, shares, people, agents }` |
| `GET /api/rooms/:roomId/agent-avatar?agent=<id>@<gateway>&v=<version>` | | A borrowed member's image, for any reader of the room. Same response as `borrowable-avatar`. |
| `DELETE /api/rooms/:roomId` | | `{ ok: true }` |
| `PATCH /api/rooms/:roomId` | `{ name }` | `{ id, name, role, ownerUserId, archived }`. Owner only. The name has 1 to 200 characters after a trim, else 400. Another member gets 403 and an outsider 404. It sends `room_activity` to the people of the room and starts no agent. A linked gateway without this route answers a plain 404. |
| `PATCH /api/rooms/:roomId/sharing` | `{ shares }` | `{ shares }` |
| `GET /api/rooms/:roomId/{instructions,notes}` | | `{ text }` |
| `PUT /api/rooms/:roomId/{instructions,notes}` | `{ text }` | `{ text }` |
| `PUT\|DELETE /api/rooms/:roomId/pin` | | `{ ok: true, pinned }` |
| `PUT\|DELETE /api/rooms/:roomId/owner-history` | | `{ ok: true, ownerHistory }`. Owner only. Turns on or off the agents' access to the owner's direct chat and private threads. `GET /api/rooms/:roomId` returns `ownerHistory` to every reader. |
| `PUT\|DELETE /api/rooms/:roomId/archive` | | `{ ok: true, archived }`. Owner only. The archive is shared by all members: the room leaves every member's list but keeps its history, pins and read marks. |
| `PUT /api/rooms/:roomId/read` | `{ seq }` | `{ ok: true }` |
| `PUT /api/rooms/:roomId/threads/:threadId/read` | `{ seq }` | `{ ok: true }`. Marks only advance, and never past the last thread message. A mark that moves sends `room_activity` to the caller. See [open threads](#open-threads). |
| `GET /api/rooms/:roomId/files` | | `{ items: [...] }` with file metadata and an `extracted` boolean |
| `GET /api/rooms/:roomId/files/:fileId` | | Original file bytes as an attachment |
| `POST /api/rooms/:roomId/files` | Multipart `file` | File metadata (201) |
| `DELETE /api/rooms/:roomId/files/:fileId` | | `{ ok: true }` |
| `POST /api/rooms/:roomId/members` | `{ userId, mode? }` | `{ ok: true }` |
| `DELETE /api/rooms/:roomId/members/:userId` | | `{ ok: true }` |
| `POST /api/rooms/:roomId/agents` | `{ agentId }` | `{ ok: true }` |
| `DELETE /api/rooms/:roomId/agents/:agentId` | | `{ ok: true }` |
| `POST /api/rooms/:roomId/agents/:agentId/stop` | Optional `{ runId }` | `{ status: "stopped" \| "already_finished" }` |
| `GET /api/rooms/:roomId/agents/:agentId/run` | Optional `runId` query parameter | `{ runId, items, live, stopped? }` |
| `GET /api/rooms/:roomId/channels` | | `{ items: ChannelBinding[] }` |
| `PUT /api/rooms/:roomId/channels` | `{ surface, workspace, channelId }` | `ChannelBinding` |
| `DELETE /api/rooms/:roomId/channels/:bindingId` | | `{ ok: true }` |
| `POST /api/rooms/:roomId/messages` | `{ clientSendId, message, answer? }` | `{ id, seq, duplicate }`. An archived room answers 409 `Room is archived`, and ignores channel mentions and thread messages the same way. Runs already in flight may still add their reply. |
| `DELETE /api/rooms/:roomId/messages/:messageId/mentions/:agentId` | | `{ ok: true }` |
| `GET /api/rooms/:roomId/feed` | | `FeedWindow` |
| `GET /api/rooms/:roomId/feed/messages/:messageId` | | `FeedDetail` |
| `POST /api/rooms/:roomId/threads` | Optional `{ messageId }` | Thread description (201) |
| `GET /api/rooms/:roomId/threads` | | `{ items: ThreadDescription[] }` |
| `GET /api/rooms/:roomId/threads/:threadId/feed` | | `FeedWindow` |
| `GET /api/rooms/:roomId/threads/:threadId/feed/messages/:messageId` | | `FeedDetail` |
| `POST /api/rooms/:roomId/threads/:threadId/messages` | `{ clientSendId, message, answer? }` | `{ id, seq, duplicate }` |
| `POST /api/rooms/:roomId/threads/:threadId/rename` | `{ title }` | Thread description. Needs `write` or `owner`, so a `read` member gets 403. A blank or missing title returns 400. |
| `POST /api/rooms/:roomId/threads/:threadId/close` | `{ generation }` | Thread description |
| `POST /api/rooms/:roomId/threads/:threadId/reopen` | | Thread description |
| `POST /api/rooms/:roomId/threads/:threadId/agents/:agentId/stop` | Optional `{ runId }` | `{ status: "stopped" \| "already_finished" }` |
| `GET /api/rooms/:roomId/threads/:threadId/agents/:agentId/run` | Optional `runId` query parameter | `{ runId, items, live, stopped? }` |
| `DELETE /api/rooms/:roomId/threads/:threadId/messages/:messageId/mentions/:agentId` | | `{ ok: true }` |

Lists include owned rooms, explicit shares and general-access rooms. The room
owner has the `owner` role. Everyone else uses the higher of their explicit share
and the general-access share. General access applies to eligible platform users.
A `read` member can read, send messages, mention agents, and manage shared files.
A `write` member can also edit instructions and notes, and rename room threads. Sharing, agent registration,
channel management and deletion require `owner`. Missing or inaccessible rooms
return 404. An accessible route that requires a higher role returns 403.

Shares have shape `{ kind: "user", id, mode }` or `{ kind: "all", mode }`, where
`mode` is `read` or `write`. PATCH replaces the whole list. Extra fields,
duplicate shares, and users outside the eligible recipients list return 400
`invalid_shares`. Recipients use the dashboard picker and are empty in single-user
mode. Detail includes an `owner` with `id` and `name`, `people` with `id`, `name`
and nullable `image` for the owner and explicit recipients, and `agents` with
`id` and `name` for registered agents. The `all` share appears only in `shares`.

The members POST defaults to `read` and existing members migrate to `read`.
Owners can remove explicit members. A member can leave by deleting their own
explicit share. Owners and members with general access alone receive 400 when
they try to leave. Adding an ineligible user returns 400.

Room names use 1–200 characters after trimming. Creation with an inaccessible
or duplicate agent ID returns 400 and creates nothing. Room deletion also
deletes the project and withdraws agent work. An owner can remove a registered
agent after losing access to it.

Create and add-agent requests accept borrowed IDs returned by `borrowable-agents`,
such as `scout@workstation`. Use `@scout` in message text. Detail includes
`borrowed: true` and the lender's `description` and `avatar` (when sent) on these agents and lists them after their home gateway is
ready. When either agent is borrowed, equal mention IDs ignoring case return
409. This check also includes agents whose gateways are offline. An unavailable
agent on create or add returns 400.
When all joined agents are unavailable, detail includes `hasAgents: true` so
members can continue writing room context.

Stopping a run, cancelling a mention, and fetching a live run return 409 with
`{"error":"Agent's gateway is offline"}` while that agent is unavailable.
Message details still return the stored answer even when its trace is
unavailable. The host keeps room files and notes.

Pins and read marks are per user on the room's gateway. The first list that
includes a room initializes the read mark to its latest sequence. Read marks
only advance. `working` is true while any room agent has a run. `unread` is true
when another author has sent a message after the read mark and the room is idle.

Each new room run reads the shared instructions and the last 4,000 characters
of notes. A running turn keeps the text it started with. The append tools
`room_notes_append` and `project_notes_append` write plain-text bullets in
`- [Dec 1 · Ray] text` format with an English month and day and the agent's
display name. Older bullets can also use `- [2026-12-01] text` without an author.

A channel binding includes `id`, `roomId`, `surface` (`slack`, `mattermost` or `discord`),
`workspace` (Slack team ID, Mattermost server URL or Discord guild ID), `channelId`, `boundBy`,
and `createdAt` (epoch milliseconds). Members can list bindings. Only the
owner can create or delete them. Binding the same channel again returns
the existing binding. A channel in another room returns 409. An invalid
or unverified channel returns 400. Removing a missing binding returns 404.
Removing a room deletes its bindings.

File routes check current room membership on each request. Missing rooms,
inaccessible rooms, and missing or invalid file IDs return 404. Uploads share
the project MIME allow-list, text extraction, and 25 MB limit (413 above the
limit). Downloads use the stored MIME type, an attachment filename, and
`X-Content-Type-Options: nosniff`. Changes appear in the owner's project file
list and in the next room round's file context.

Sends accept a string message and a client ID of 1–128 letters, digits, dashes
or underscores. Attachments and stop commands are unsupported. Reusing a
client ID in the same room as the same author returns the original ID and
sequence with `duplicate: true`.

Mention a registered agent with `@<agentId>`. A word character immediately
before the `@` prevents a match. Letters, digits, underscores and hyphens
belong to the ID, so `@scout.notes` mentions `scout`. Matching ignores case
unless registered IDs differ only by case, in which case the spelling must
match exactly. [Bound channels](channels.md#channels-bound-to-rooms) accept platform bot mentions.

#### Mentions between agents

The final message of an agent can mention another agent of the room. Mentions in code blocks (also in a list item), inline code, quotes and links (also reference links) do not count. An agent's own ID, an agent that waits for this answer and any mention in an archived room are plain text.

- An agent has at most one run in a room or thread. A run is `working` in a turn, and `waiting` while an agent that it mentioned did not answer.
- A mention of a running or waiting agent joins that run.
- The asking agent gets one more turn when all mentions of its message are answered, failed, stopped or refused. An answer that is exactly `NO_REPLY` posts no message.
- Each accepted mention counts as a hop of the pair, with the `agentConversations.hopLimit` of the gateway that hosts the room.

An agent message in the feed has `agentId` and `mentions`. A mention can have these fields:

| Field | Meaning |
| --- | --- |
| `state` | `received`, `working`, `replied` or `ended` |
| `live` | The run that took the mention in, while it is live: `status`, `runId`, `waitingFor`, `startedBy`, and `offline: true` while the linked gateway is disconnected |
| `agentRunId` | The stored agent run, when an agent mention started it |
| `cancelBy` | On a `received` mention of an agent: the user who may cancel it, besides the room owner |
| `notStarted` | `{ reason: "hop_limit" \| "offline" \| "not_allowed", text }` |

#### Answer a drawn block in a room

Both message routes take the same optional `answer` as the chat route. `to.message` is the ID of an agent message with a drawn block in this room (`r_12`) or this thread (`t_3`). The access checks are those of a typed message.

The gateway puts the mention of the agent who wrote the page in front of `message`, unless `message` has it already. No other `@name` in the text wakes anyone.

A success returns the usual body and the saved record in `answered`: `{ by: { id, name }, at, values }`. The feed item of the page has the same `answered`. A retry with the same `clientSendId` returns the same record.

| Status | Case |
| --- | --- |
| 400 | A wrong form, or the text `/stop`. |
| 404 | `to.message` is not in this room or thread, is a message of a person, or has no drawn block. |
| 409 `{ error, answered }` | The page already has an answer. No message is saved. |
| 409 `{ error }` | The agent left the room or its gateway is offline, the room is archived, or the `clientSendId` is that of another message. Nothing is saved. |

#### Room runs

Each person who can open the room can read these routes.

| Route | Result |
| --- | --- |
| `GET /api/rooms/:roomId/agent-runs` | `{ items }`: the agent runs of the room and its threads, newest first, at most 200 |
| `GET /api/rooms/:roomId/agent-runs/:runId` | The run detail with `canStop`. `steps.items` also has the turns that ended with `NO_REPLY`, with empty `text`. Each entry of `children` has `turnId`, the `id` of the step item that asked it |
| `POST /api/rooms/:roomId/agent-runs/:runId/stop` | `{ status: "stopped" \| "already_finished" }`. It stops all runs below too |

The member who started the conversation and the room owner can stop a run. For a conversation from a bound channel, only the room owner can. `POST /api/rooms/:roomId/agents/:agentId/stop` also accepts the run ID of a waiting run. The `origin` of a room run is `{ kind: "room", agentId, roomId, room, threadId?, thread?, request, title, user, mentionAt? }`. `mentionAt` is where `task` names the asked agent in place of its mention; it is absent when the mention was at the start. A stop also withdraws the resume that is queued behind the stopped turn; other queued requests stay.
Untagged messages contribute context in room order, including during a turn.
Added agents receive a handoff of earlier room history and begin to see new
messages. Removing an agent withdraws its queued room inputs and aborts its run.
Room turns use Durable for active, non-sandboxed agents regardless of account
preferences.

The run starter or room owner can stop a run. Channel-origin runs can be stopped
by the room owner. Supply the `runId` from `roomRuns` to target a specific run
or use an empty request for the current one. An absent or different active run
returns `already_finished` before checking who started it. Stopping another
member's active run returns 403. An invalid body or empty `runId` returns 400.
A missing registration or inaccessible room returns 404. Kept mentions start
a continuation after stop. Kept unmentioned context waits for the next mention.

The mention author or room owner can cancel a `received` mention. The message
stays in room context. Cancelling one mention of an admitted queued batch ends
only that mention. The batch stays queued and answers the other requests.
A working or terminal mention returns 409. An absent mention returns 404.

Any member can inspect the working run in a room or thread via `GET .../run`.
Omit `runId` or use the active run ID for finished assistant rounds in `items`
and the current round in `live`. Each round includes public reasoning, tool calls,
and ordered `parts`.

For a stopped local run, use `GET .../run?runId=<runId>` with the ID from the
ended mention. The response is `{ runId, items, live: null, stopped: true }`.
The partial trace survives gateway restart. Completed calls retain their results
and calls cut by Stop have `status: "error"`, `isError: true` and `stopped: true`
with no result or end time. When a CLI reply is held for review, the stopped
trace includes only public calls. Finished calls keep their status without
results or views, and the trace omits narration, thinking and the draft.
Stopping a run adds no room message. The endpoint
returns 404 for an inaccessible room, an unknown or mismatched run ID, a run
that already replied, or an omitted ID when no run is active.

Feed windows are ordered by increasing sequence. The default limit is 50 and the
allowed range is 1–200. Supply at most one of `before`, `after`, or `around`
with an `r_<seq>` anchor. A missing anchor or detail ID returns 404. All items
have `id`, `text`, and `timestamp` (Unix milliseconds). Member messages have
`role: "user"`, the display name in `sender`, the author ID in `senderId`, and
`surface: "web"`. An item can include `mentions: [{ agentId, state, replyId?, runId? }]`.
`received` means queued or waiting for delivery. `working` means placed in a run.
`replied` includes the ID of the public answer or failure row. A failed run posts
one `role: "assistant"` row from the agent, with the failure text and `replyTo`.
`ended` covers stop, cancellation and agent removal. It also covers a failed run if
the room refuses the failure row. An ended mention for a stopped local run includes its `runId`.
Public agent answers appear once with `role: "assistant"`,
the agent name in `sender`, `toolCallCount` (the answer's tool calls, 0 for
answers stored before it was recorded), optional `hasTrace: true` when public thinking
or tools are advertised, and optional `replyTo` with the IDs of mention messages
they answer. The trace flag also applies in thread feeds and to linked agent rows. Thread digests have `role: "user"` and
`sender: "Thread digest"`. Window `live` is null. The room-only `roomRuns`
array contains `{ agentId, messageId, runId, startedBy: { id, name } }` for each working agent.
`messageId` is the `r_<seq>` ID of the first mention in that run's inputs.
The array is empty when the room has no active runs. `roomQueued` contains
`{ agentId, messageId }` for every received mention across the entire room.

Agent message detail keeps the room message ID, timestamp, and text, and includes
the answer's public `reasoning`, `toolCalls` with public results, and ordered
`parts` for thinking, text and tools. Thinking parts in detail and run responses
include `startedAt` and `endedAt` in Unix milliseconds when those times were
recorded. A placed
steer begins a new answer group, matching the Main feed. Member messages,
thread digests, and answers whose Durable trace is unavailable return empty
trace arrays.

### Room tools for direct chats

Main and the user's own private threads have these tools. Each tool acts as the
chat's user with the access rules of the routes above. Room conversations, room
threads, channel places, group DMs, jobs, webhooks, team runs, `ask_agent` runs
and subagents do not have them. The tools are deferred: an agent loads them when
it needs them.

| Tool | Result |
| --- | --- |
| `room_list(name?, archived?)` | ID, name, role, archived flag and agents of each room. The name filter ignores case. |
| `room_read(room_id, thread_id?, action, ...)` | List, search or read the room and its threads, with the arguments of `session_history`. Read marks do not change. |
| `room_post(room_id, text)` | `message_id`. Posts to the room, not to a thread. Any room role can post. An archived room refuses the post. |
| `room_create(name, agent_ids?)` | `room_id` and `name`. The calling agent joins only if `agent_ids` names it. |
| `room_archive(room_id)` | Archives the room. Only the owner can do this. There is no delete tool. |

The feed shows a post as a message of the agent, with `agentId` and no trace.
The user is the starter of its mentions, so that user can stop or cancel them.
Mentions in code, quotes and links ask nobody. With Agent Conversations off, a
mention starts nobody. A post that mentions a CLI runtime agent that the user
cannot use stores nothing.

### Chat search

`GET /api/chat-search?q=<text>` searches the Main chats and the private threads of the
caller, open and closed, of each agent that the caller can use. It also searches the logs
of the live rooms that this gateway hosts and that the caller can open, with their threads.
Matching is the same as in agent feed search. It answers for this gateway only. On a linked
gateway use `/api/relay/gateways/:name/api/chat-search`.

The response is `{ items, capped, closedChats }`. `items` holds at most 50 hits, newest first.
`capped` is true when more hits exist. An empty query returns no items and `closedChats: []`.
A hit has `{ id, role, timestamp, snippet, threadId?, threadTitle?, item? }` and one of
`{ kind: "chat", agentId, agentName, avatar? }` or `{ kind: "room", roomId, roomName, sender }`.
A message that a forked thread takes from Main is a hit of Main only. Search changes no read
mark, reopens no thread and creates no agent store. With Natural conversations off, the
response has no hits.

A hidden thread of an extension is searched only when [`getThreadItems`](extensions.md#thread-items-in-chat-search)
of that extension names it for the caller, such as the chat of a project. A hit of such a
thread has `item`, and `threadTitle` is the title of the item:

```ts
type ChatSearchItem = {
  extension: string; id: string; title: string;
  type: { id: string; name: string; icon: string };
  archived?: true;
  role?: string; // for example "Lead"
  panel?: { name: string; icon: string; path: string }; // the Board
};
```

`closedChats` holds the closed threads and the archived items whose own title matches the
query as a name: each word starts a word of the title, or from 3 letters is inside it. The
name of an agent or a room alone brings none. It has at most 50 entries, newest
`lastMessageAt` first, and an entry without a message is last. A closed thread without a
message of its own gives no entry. An archived item without a message gives one. An active
item is never in this list.

```ts
type ClosedChat = { threadId: string; title: string; lastMessageAt?: number } & (
  | { kind: "chat"; agentId: string; agentName: string; avatar?: string; item?: ChatSearchItem } // `item`: an archived item
  | { kind: "room"; roomId: string; roomName: string; messageId: string } // its newest message
);
```

A link to a closed room thread needs `#m=<messageId>`; without it the room page leaves the
thread. A linked gateway of an older release sends no `closedChats` and no `item`.

### Room threads

A room thread is a side conversation inside one room. Every member who can see the room
sees every thread, and a `read` ("Can chat") member can start, post to, close and reopen
one. Outsiders get 404 on every thread route. An unknown `threadId` returns 404
`Thread not found`. A thread is a scope of the room log with its own message order, not a
personal Durable thread: it never appears in `GET /api/agents/:id/threads`, in Main, in
session search or agent feed search, in agent activity or in Memory. [Chat search](#chat-search)
finds its messages.

`POST /api/rooms/:roomId/threads` opens an empty thread. With `{ messageId }` it opens the
thread from that room message, and an ID that is not a message of the room log returns 404
`Message not found`. Thread descriptions have shape
`{ id, title, preview, createdAt, lastActivityAt, closed, generation, startedBy: { id, name }, working, replyCount, participants, workingAgents, lastReplyAt?, fork? }`.
The title is the first line of the first message, at most 80 characters. A thread opened
from a message takes the first line of that message. It is `New thread` until the first
message. A member who can write can rename a thread. The new title is its first line,
trimmed and cut at 80 characters. A stored name is never replaced by an automatic title.
A rename changes only the title, also on a closed thread or in an archived room, and sends
`room_activity` to the people of the room. `preview` is the first line of the last message, at most 120 characters, and
falls back to the fork message. `fork` is `{ messageId, authorName, text }` with the text
capped at 500 characters. `replyCount` counts the thread's own messages from people and
agents, not the fork source, and is 0 before the first reply. `participants` is up to three
distinct authors, newest message first, as `{ id, name, kind: "user" | "agent" }`.
`workingAgents` is `{ id, name }` for each agent with a live run in the thread, and is empty
when `working` is false. `lastReplyAt` is the time of the last message and is absent before
the first one. `lastActivityAt` also moves on `reopen` and on a close by the sweeper, so use
`lastReplyAt` for "last reply". The thread feed holds only the thread's own messages, with IDs
such as `t_1` that are unique inside the thread. The list returns open and closed threads,
newest activity first.

Message bodies follow the room message rules (no attachments, no stop command). Agents
run in a thread only when a member @mentions them, with the same room scope as in the
room, and answer in the thread. A thread conversation starts with the room up to the
position where the thread branched: the selected message, or the end of the room log when
the thread was created. Later room messages do not reach it. Mention states, `roomRuns`
and `roomQueued`, stop, cancel and the run trace follow the room rules, with the thread's
runs and queue. Agents from linked gateways run in threads like local ones: the room's host
keeps the thread and the agent's own gateway runs it, so the answer shows in the thread feed
and not in the room feed.

After 24 hours without a message, or when a member closes it, a thread writes one digest
row into the room log: `[thread "<title>" closed] <first line of the last agent answer, or
no conclusion>`. It writes nothing anywhere else, and a thread with no message closes
without a row. `close` needs the current `generation`. A retry for an already closed
generation succeeds, and a stale generation returns 409. `close` returns 409 `Stop the
thread's runs before closing it` while a run is live or a mention is queued. A message to a
closed thread, or `reopen`, opens it again with the next `generation` and restarts the
24 hour clock. The next close writes a new digest. `working` on `GET /api/rooms` is true
when an agent runs in any thread of the room, but a thread message never sets `unread`.

Send `{ "type": "subscribeRoomFeed", "roomId": "orchard", "limit": 50 }` to
`/ws`. The subscription uses the same snapshot and delta rules as the agent
feed, with `roomId` as the feed identifier. Snapshots and deltas carry the
current `roomRuns` and `roomQueued` arrays, including when only status changes. Subscribing
replaces the current feed subscription. Send `unsubscribeFeed` to stop. An inaccessible room returns
a WebSocket `error`. Losing effective access through share changes, leaving,
or room deletion ends the watch with `feed_end` and `reason: "forbidden"`.
A role change that preserves access keeps the watch open. Add `"threadId"` to watch a
room thread. Its snapshots, deltas and `feed_end` frames carry `roomId` and `threadId`,
and frames of the room carry no `threadId`, so a late frame of one feed never updates or
ends another. An unknown thread returns a WebSocket `error`. See
[linked room transport](relay-configuration.md#rooms-on-linked-gateways).

## Authentication

Single-user mode has no Mage user boundary; keep it private. Multi-user extension guards `/api/*` and `/ws` using Better Auth cookie session or bearer API key. Both resolve same request auth context and agent/team access checks.

```bash
curl -H "Authorization: Bearer $MAGE_TOKEN" \
  https://host.example/api/agents
```

Webhook URL secret and internal tool token are separate authentication mechanisms.

## Media

Inbound upload is capped server-side and MIME allowlisted. Gateway stores managed files beneath `$MAGE_HOME/media`; access is subject to auth ownership in multi-user mode. Outbound agent files are registered before download.

## Settings audit

`GET /api/audit/settings` lists settings changes for admins and superadmins.
In single-user mode the local owner may read it. Other multi-user members receive
`403`. Optional query filters: `agentId`, `actorUserId`, `action`, `since`, `until`,
`limit` (default 100, maximum 500), and `cursor` (the prior response's
`nextCursor`). Dates are ISO timestamps; invalid dates, limits, or cursors return
`400`.

The response is `{ entries: [...], nextCursor: string | null }`, ordered newest
first. Entries include `id`, `createdAt`, actor user/email, impersonator ID,
action, agent, target type/ID, scope, and `changes`. Non-secret changes include
`field`, `before` and/or `after`; secret changes include only `field` and
`secret: "set" | "removed"`. Environment references in non-secret fields remain
references, never resolved environment values.

The gateway creates `$MAGE_HOME/audit.db` lazily on the first effective settings
change, independently of multi-user `auth.db`. Rows are retained indefinitely.
Audit write failures warn and allow the settings change to succeed. Direct edits
to agent YAML on disk are outside the audit; the audit covers extension settings,
credential removal, OAuth connections, model access sign-ins and keys of a
multi-user gateway, scheduler credential modes, and admin
user/team/membership/assignment/fork changes. Extensions may append events using
optional `ctx.audit?.record(entry)`; secret fields must use markers rather than
values. Empty change arrays write no row.
