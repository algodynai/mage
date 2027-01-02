# Extensions

Mage optional features are extensions. Root `extensions.<id>` loads/configures extension; agent `extensions.<id>` opts into tool-style features unless `enabled: false`.

```json
{
  "extensions": {
    "subagents": { "enabled": true }
  }
}
```

The scheduler is on by default and needs no key. `"scheduler": { "enabled": false }` turns it off.

```yaml
# agent.yaml
extensions:
  scheduler:
    enabled: true
```

Some messaging transports retain supported per-agent compatibility config. Webhooks load on every gateway, with no config switch, so an agent's **Webhooks** page opens before its first webhook exists.

## Built-in catalog

| ID             | Purpose                                    | Detailed reference                                                                          |
| -------------- | ------------------------------------------ | ------------------------------------------------------------------------------------------- |
| `discord`      | Discord guild/DM/forum transport           | [Discord guide](discord.md) / [package README](../packages/extensions/discord/README.md)    |
| `heartbeat`    | Periodic check-ins, scheduler-gated        | [Scheduling](scheduling.md)                                                                 |
| `human-chat`   | Short replies with one hidden rewrite     | [Short chat replies](#short-chat-replies-human-chat)                                         |
| `irc`          | IRC transport                              | [package README](../packages/extensions/irc/README.md)                                      |
| `langfuse`     | Agent tracing and observations             | package source/config schema                                                                |
| `mattermost`   | Mattermost channel/thread/DM transport     | [Messaging channels](channels.md#mattermost) / [package README](../packages/extensions/mattermost/README.md) |
| `multiUser`    | Better Auth, teams, agent forks, isolation | [package README](../packages/extensions/multi-user/README.md)                               |
| `orchestrator` | Tracker-backed autonomous workers          | [package README](../packages/extensions/orchestrator/README.md)                             |
| `projects`     | Projects with a lead agent in its own thread | [package README](../packages/extensions/projects/README.md)                                 |
| `scheduler`    | Cron, scripts, delivery                    | [Scheduling](scheduling.md) / [package README](../packages/extensions/scheduler/README.md)  |
| `slack`        | Slack Socket Mode transport                | [package README](../packages/extensions/slack/README.md)                                    |
| `subagents`    | Project-agnostic CLI runs                  | [package README](../packages/extensions/subagents/README.md)                                |
| `telegram`     | Telegram transport                         | [package README](../packages/extensions/telegram/README.md)                                 |
| `webhooks`     | HTTP webhook triggers                      | [Webhooks](webhooks.md)                                                                     |

## Short chat replies (`human-chat`)

The optional `@mage/extension-human-chat` package provides this feature, using the `human-chat` library from `github:agentropie/human-chat`. Opt-in for each agent outside rooms, off by default:

```yaml
# agent.yaml
extensions:
  human-chat: {}        # or a bare `human-chat:` key. `enabled: false` turns it off
  # human-chat:
  #   log: /path/to/long-mode.jsonl  # default: <workspace>/data/human-chat/long-mode.jsonl
  #   max_sentences: 5       # limits: all optional. The human-chat library sets these defaults
  #   sentence_leeway: 0     # extra sentences allowed before the lint fails
  #   max_sentence_words: 25
  #   word_leeway: 5         # extra words allowed in a sentence before the lint fails
```

When on, replies to a human follow the human-chat rules: one topic, 1-5 sentences, at most one question. Human sources are web, Telegram, Discord, Slack, Mattermost, and IRC. The agent gets the rules in its system prompt, a nudge on each human turn, and a `reply_mode` tool to declare long mode. The extension reviews the held reply when the turn ends; on failure, the gateway asks for one hidden rewrite and delivers that rewrite even if it fails review again. Live streaming stops for these turns. In normal chat, a follow-up waits for its own turn. Scheduler, heartbeat, webhook, agent-sender, background, and compaction runs keep their normal behavior. A message that is exactly `/topics` after trimming lists the open topic plans in `<workspace>/topics/` without calling the model. Internals: [llms.md](llms.md).

In a room, human-chat is on for every agent, with or without this block. The agent gets the room reply rules (at most 5 short sentences of at most 25 words by default, or its own limits) in its prompt and on each incoming message, an over-long draft is sent back for one rewrite before it posts, and `reply_mode` is not offered. There is no per-room opt-out; `enabled: false` on the agent still excludes it. Non-Pi agents get the nudge and the rewrite, but not the prompt rules.

A [drawn block](web-ui.md#drawn-blocks) is allowed in a short reply. The rules count only the text outside it, and they want at least one sentence there. The room rule forbids headings and Markdown lists and tables.

The gateway always loads the extension, but it stays inert outside rooms until an agent opts in. If the package or one of its dependencies is missing, startup and config reload continue with human-chat unavailable; each enabled agent gets an error identifying the agent, extension, package, and underlying import failure. Other extension failures retain their existing behavior.

## External extensions

External extensions load from `extensionsPath`, or `$MAGE_HOME/extensions` by default. Discovery accepts directories and symlinked directories.

Extensions can contribute routes, services, lifecycle hooks, capabilities, CLI commands, web routes, prompt text, tools, delivery sinks, and OAuth requirements. Tool bundles use `packages/shared/src/tool-extension.ts` and object-shaped Zod parameter schemas.

### Catalog installs and manual installs

Open **Admin → Extensions** to use the catalog. In multi-user mode, only a
superadmin on the selected gateway can use it. Install, update, and removal do
not require a restart.

A valid `.install.json` in an extension folder marks a catalog install. The
catalog never changes a folder without a valid record. It also never changes a
symlink, even if its target has a valid record.

A manual install can have a `manifest.json` with `{ "version": "1.2.3" }` in its
folder. A build of the public extensions repo writes this file, and a release
archive holds one. The catalog shows this version on the **Managed by hand** row,
and says when the catalog has a newer one. Without the file, the row shows
**Version unknown**. The file does not make the folder a catalog install.

Removal keeps the agent settings. A loaded extension that needs the target
blocks removal. Agent use alone does not block removal.

If the gateway crashes after moving the old version out but before moving the
new version in, the extension folder may be missing. There is no automatic
restore. With the gateway stopped, check the backup's `.install.json` under
`<extensionsPath>/.trash/<id>-<uuid>` for the expected ID and version. If
`<extensionsPath>/<id>` is absent, move the matching backup folder back to
that path and restart the gateway. Do not overwrite an existing folder.

Runtime extensions become available to all eligible agents after installation.
Enable other extensions on each agent that needs them. In multi-user mode,
you need permission to manage the agent to enable an extension for the team.

Catalog updates refuse to stop an installed extension while a working local
agent uses it (directly, through a loaded dependent extension, through a runtime
it provides, or through MCP with `mcp.json` servers). Callers receive HTTP `409`
with `code: "in_use"` and `inUseBy`, unless `?now=1` is passed to skip the wait.
The check covers legacy streaming sessions (including background runs), live
Durable runs (excluding queued inputs and sleeping timers), and running
subagents with an `agentId`. Extension installs never count as an agent using
an extension.

See [Configuration](configuration.md#extension-catalog) and the
[catalog API](api.md#extension-catalog).

### Agent runtimes

An extension can return `AgentRuntime[]` from `getRuntimes()`. The gateway calls the hook while loading the extension, before it calls `start()`. An agent selects a runtime by ID in `agent.yaml`, for example `sdk: field-notes`. Runtime IDs use lowercase letters, digits and hyphens. The gateway rejects conflicting IDs at extension load and names both owners. Core reserves `pi`, `claude` and `openclaw`.

An installed external extension that returns at least one runtime loads with
an empty config by default. If that config fails validation, the gateway logs a
warning and skips the extension. Set `extensions.<id>.enabled: false` in
`mage.json` to disable it on the gateway, or in `agent.yaml` to opt out one agent.

`@mage/shared` is the extension SDK. It uses the [MIT license](../packages/shared/LICENSE); the rest of Mage uses the [GNU AGPL 3.0](../LICENSE).

Import `AgentRuntime`, `RuntimeRunParams`, `RuntimeHost`, `SdkRunResult` and `SdkCapabilities` from `@mage/shared`. A runtime supplies an ID, display name, capabilities, `resolveDisplayModel(agent)` and `run(params)`. Use `features` to opt in to `modelRouting`, `fallbackModel`, `codemode`, `toolDeferral` or `autoTitle`. Omitted flags default to false. Model routing can select `params.model` per turn, and auto-title runs a separate host completion. Web compaction, managed skill selection per turn and sandbox execution are Pi-only.

Set `singleUserOnly: true` to restrict the runtime to a single-user gateway. A multi-user gateway refuses it unless a superadmin allows CLI runtimes for a level of accounts (`cliRuntimes.multiUser`, see [configuration](configuration.md#cli-runtimes-on-a-multi-user-gateway)); accounts below that level cannot see or use agents on it. An optional `validateAgentConfig(agent)` returns `{ valid, errors }`. Optional `status()` returns `RuntimeStatus` with `installed` and optional `binaryPath`, `version`, `signedIn` and `loginCommand`. `binaryPath` is the resolved executable, whether detected or overridden. Optional `listModels()` returns `RuntimeModel[]` with an `id` and optional `label` per model. The latter two hooks can reject. Optional `quota(signal?)` returns `{ groups: [{ id, label, windows }] }` (`QuotaWindow[]` from `@mage/shared`) or `undefined` when there is nothing to show. With `modelQuota.enabled`, the gateway polls the `antigravity` runtime's `quota()` every 5 minutes (100 s timeout, exponential backoff on `undefined`, a throw or a timeout) and shows one nav-rail ring per group; a missing runtime or hook means no ring. Gateway code can discover installed runtimes and their feature and hook flags through `listAgentRuntimes()`.

A runtime extension that detects its binary reads the optional gateway override
at `extensions.<id>.path` in `mage.json`. An absent key means auto-detect.
Admins can set **Binary path** on the installed catalog row. **Clear** removes
the key and restores detection.

`status()` feeds Account settings → Local CLIs. Mage displays `loginCommand` for users to run themselves.

#### Turn contract

Each `run` owns one whole agentic turn and handles its model calls and tool results internally. Normal chat and Durable use the same contract. In Durable, the model layer calls `run` once per generation and streams the reply and thinking to the feed, and records each native tool call as a tool row (name, arguments, status) outside the thinking text. Runtime agents can answer in Main, private threads, background conversations, rooms, shared channel conversations and DMs. The runtime manages its own tools, credentials and native context. Durable skips model retries and automatic compaction for runtime agents.

- Pass `message` through verbatim. It may include sender headers such as `[from Alex via web]` and attachment text. Durable can combine pending inputs in order, separated by a blank line, with each input's own header. Treat that whole string as one input. Append `nudge`, when provided, to model input after `message` and omit it from history.
- Files reach the runtime by path. Add attachment lines only for `params.attachments`, after calling `host.normalizeAttachments(list)`. The host checks real paths against the inbound media directory. Durable inlines file paths and document text in `message`, for example `Image: sample.png\nPath: /path/to/sample.png`.
- Use `host.sessionMeta.read(key)` and `write(key, value)` for session state such as a native session ID. Scope is the run's agent, opaque `sessionId` and opaque `sessionOwnerId`, where null is shared storage. A new session starts with no runtime metadata. Durable stores it per conversation and runtime, including across gateway restarts. A thread fork starts a fresh native session and receives its thread seed and new inputs.
- Treat the text from `await host.systemPrompt()` as opaque. In chat it joins the Mage preamble, system files, rendered context, first-run bootstrap, extension contributions, self-improvement guidance when enabled, the conversation files directory and allowed workspace and global skills. The Durable prompt uses the shared builder and explains the sender header. Use the separate `renderedContext` with `params.context` for the `system_context` history event.
- Call `await host.mcp?.()` for a turn-scoped Streamable HTTP endpoint. Pass its `url` and `Authorization: Bearer <token>` header to the CLI. Keep the token out of prompts and logs. The endpoint binds to loopback and closes access on completion or abort. Calls use the turn's Mage identity. In Durable chats, the gateway emits Mage tool events for calls without a native tool-call ID. Emit Mage tool events from the extension only for calls whose MCP request carries your CLI's native ID. Strip your CLI's MCP server prefix and pass the advertised tool name, native tool-call ID, and `"call"` or `"result"` to `resolveTool`. Use the returned name and view on stream and history events, and suppress hidden tools. If an oversized list advertises search and dispatch tools, the gateway emits dispatch events under the real target name even when the request uses a native ID. The wrapper is hidden from the runtime’s event projection. Older gateways may omit `host.mcp`.
- Emit the reply once through `onEvent` as `text` stream chunks and through `onHistoryEvent` as `assistant_text`. Emit a `meta` history event with usage and stop reason. When the CLI reports the model window, add `contextWindow` and, if known, `maxOutputTokens` (positive integers). Durable then renews the CLI session at the limit of that window instead of 150,000 tokens. Return the same final text in `SdkRunResult.text` for HTTP and channel replies and silent-turn detection. Durable can use the returned answer and may ignore history events.
- Stop on `abortSignal`, including when the host never calls `abort(handle)`. The optional `abort` hook also runs in Durable when the runtime publishes a session handle. Normal chat also supports `queueMessage` and the `queueWhileStreaming` and `fullHistory` capability flags.
- In Durable, `run(params)` receives optional `params.images` with `RuntimeImage` blocks from newly consumed user inputs in send order. Each block contains a MIME type and base64 data without a data URL prefix. The field is `undefined` when there are no images. `message` still includes `Image: <filename>\nPath: <path>`, so runtimes without inline image support can ignore `params.images` and use the file path.
- To enable mid-turn steering in Durable, declare `capabilities.steering: true`, publish the active handle through `onSessionHandle`, and implement `steer(handle, message, images?)`. Pass the text and any images to the running turn verbatim. Document text is included in `message`. When present, `images` holds `RuntimeSteerImage` blocks with a MIME type and base64 data without a data URL prefix. Return `"accepted"` once the CLI takes the input, by the time `run` settles. Return `"rejected"` or throw when it cannot. If `images?.length` is nonzero and the runtime cannot forward them, return `"rejected"` so the input stays queued for the next turn. Durable tries only the oldest queued input in steer mode, for a human send from the same requester. Accepted inputs are placed in the active turn and share its settlement. Other inputs remain queued for later.
- Throw `UserFacingError` for messages safe to display in chat. Both hosts honor the `userFacing` brand across bundled copies of `@mage/shared`. Check the Durable Main or private-thread feed for runtime availability and other user-facing errors. Future additions to `RuntimeRunParams` and `host` will be optional.

Catalog installs, updates and removals publish a new runtime set without restarting the gateway. A running turn keeps its original runtime, including native queue and Stop. Keep resources needed by in-flight turns alive through the extension's `stop()`; those turns finish on their own. The next turn uses the new version or shows the unavailable-runtime notice. See [agent runtime configuration](configuration.md#agent-runtimes).

### Browser pages and tool frames

`registerPageRoutes(app)` optionally registers Hono routes relative to `/x/<extensionId>`. The host checks that the extension is enabled on every request. In multi-user mode it supplies `c.get("multiUserAuthContext")`; unauthenticated page GETs redirect to `/login?returnTo=...`, while other methods return 401. Cookie-authenticated writes remain read-only during impersonation. Single-user gateways pass through without an account.

Declare cookie-free POST patterns in `tokenAuthenticatedRoutes: [{ method: "POST", path: "/:id/submit" }]`. These routes still require the extension to be enabled, but the extension must authenticate an expiring signed token, re-check its viewer and form access on every call, and provide CORS headers. Sandboxed pages can post `text/plain` JSON without cookies or a preflight, following Canvas. Never issue a write token while `multiUserAuthContext.impersonator` is active. `ctx.canUserAccessAgent(userId, agentId)` re-checks current account eligibility and agent authorization without importing host auth internals; it returns true in single-user mode.

The context bound to an extension exposes `pageRoutePrefix` only when its page hook is supported, and `supportsFrameViews` advertises tool-frame support. A tool can return a top-level `frameView: { url, title, key }`: `url` must be a same-origin path within that extension's `/x/<extensionId>` prefix. Absolute URLs, foreign extension paths and escaping traversal are refused. The host captures the frame in the existing owner-scoped view records; it never uses an extension's MCP Apps provider. Keys are namespaced by extension, and repeated keys reuse the same panel tab. Live results open the existing opaque sandbox on wide screens; history replay stays inline. Older hosts lack these optional context fields, so extensions can return a link or a clear unsupported-host error.

A page that calls back must derive its base path from `location.pathname`, trimming a trailing slash. Linked gateways proxy token-authenticated POST operations one segment below that path. [Extension view proxy](relay-configuration.md#extension-view-proxy)

Secrets resolve before extension validation. Missing IDs and invalid config fail or warn at startup according to extension contract. Missing tool-extension tokens remain configurable at runtime: affected calls return a configuration link while unrelated tools keep working. Agent-local `.env` lets two agents reuse names such as `SLACK_TOKEN` without sharing values.

### Run origins and delivery

Messaging transports set optional `RunAgentParams.origin: { sink, destination }`.
The gateway forwards it to `ExtensionAgentToolContext.origin` for both Pi and
container tool calls. Extensions can retain it with a pending interaction and
later call `ctx.getDeliverySink(origin.sink)` using the saved destination.
Web, scheduler and IRC runs leave it unset; older hosts also omit it.

| Sink | `destination.channel` |
| --- | --- |
| `slack` | `CHANNEL_ID[:THREAD_TS]` |
| `mattermost` | `CHANNEL_ID[:ROOT_POST_ID]` |
| `telegram` | Chat ID |
| `discord` | Channel ID (a forum reply uses its thread channel) |

Slack and Mattermost preserve the supplied thread or parent. Sinks throw on delivery failure. Telegram and Discord delivery stays at the chat or channel level.

Slack, Mattermost, and Discord register an optional `ctx.registerChannelOwnerResolver`
and submit eligible DMs with `ctx.submitChannelInput`. Pass the verified
speaker, bound owner, stable platform request ID and reply route. The route
records the Slack team, Mattermost server, or Discord guild as the workspace,
along with the bot key, channel, and optional
`ingress.thread` parent ID. Pass saved inbound files as `attachments`, even
when the typed `text` is empty. A failed text-file download can supply
`attachmentPreview` for model context. Pass available parent text as
`threadRoot` for the child's first input. Channel thread replies carry it too, as
`"<author>: <text>"` of the thread's first post (the agent's name when it wrote it);
omit it when the post cannot be fetched. An `admitted`
result transfers delivery to the gateway, including on duplicate admission.
When the gateway observes the turn this input started, `admitted` also carries
`settled`, a promise that never rejects and resolves `done`, `failed` or
`stopped`. Extensions show their working reaction only when `settled` is set
and clear it when it resolves.
A `not_durable` result uses the legacy route.
The verified envelope establishes the DM at admission. The resolver also
receives `verifyDestination: true` before delivery to recheck the channel
type and participants with the provider.

Discord uses the guild ID for guild places and `@me` for DMs. Guild thread
ingress supplies the parent channel as `channel` and the thread channel as
`thread`. A root reply can carry the original message ID in `replyUnder`.

Use `ctx.submitChannelCommand` with the same agent, owner, actor and route.
`command: "stop"` targets the running turn of Main or the specified child and
returns `stopped` or `already_finished`. `command: "ignored"` checks
eligibility for reset and compact commands and returns `ignored`. A
`not_durable` result hands the command back to the extension's legacy flow.

For a shared place, omit `owner` and pass `kind: "dm" | "group" | "channel"`,
the verified platform actor and route, a `mentioned` flag, and `message`
with the platform ID and Unix timestamp in milliseconds. An `ignored`
admission ends processing. A `not_durable` result delegates fallback to
the extension. Use the same place kind and actor for channel commands.
The gateway selects room bindings before opening shared channels.

Register a `ctx.registerChannelPlaceVerifier` for the ingress surface.
Verify the route and destination with the bot credential. When
`unpaired: true` is requested, require a verified 1:1 DM and a confirmed
absence of an account link. In multi-user mode a missing pairing service
cannot confirm that absence. A thrown verification or lookup permits the
extension to release the event claim and let the platform redeliver.
With `command: true`, verify the group or channel actor's membership even
when they are outside the mention allowlist. Delivery rechecks verification
and the shared conversation's current generation.

Register `ctx.registerChannelParticipants` to list group members and
optional linked owners using the workspace or server pairing lookup.
This lookup applies independently of a 1:1 DM route. The host retries
failed lookups during thread close. The channel history reader can
receive a place `kind` to select the matching route and sender policy.

Delivery sinks can return `{ receipt: string }` for an acknowledged post.
A Durable reply supplies a `durable` argument with `ingress` and an optional `feedUrl`.
Main replies can also supply a configured `durable.feedUrl`. Send through
that ingress bot in one attempt and return the
provider post ID. The worker records a missing receipt or thrown error as
uncertain. Existing scheduler and tool callers can use sinks that return void.

### Chat commands and reply review

Extensions can implement `getChatCommands(agent, context)` to return commands matched against the complete, trimmed incoming message. Each command's `run(context)` returns its reply without a model turn. `ExtensionTurnContext` extends the normal hook context with the resolved `workspaceDir` and `sessionId`.

In normal chat, `reviewsReplies(agent, { sessionId })` prevents follow-ups from steering into an active turn. The session is optional. `getReplyReviewer(agent, context)` selects the turns to review. Creating a reviewer must have no side effects: `begin()` and `end()` own its per-turn state. A reviewer may provide a `nudge`; `review(draft)` returns `{ ok: true }` or `{ ok: false, rewriteHint }`; optional `done(verdict, { rewritten })` observes its final verdict. The gateway holds reply text and history, combines all failing reviewers' hints into one hidden rewrite, reviews the rewrite once, then delivers it. Silent and aborted replies do not call `done`.

These hooks are optional; extensions without them keep their existing behavior. `ExtensionAgentTool.core: true` keeps a tool directly declared on the host Pi adapter when deferred tool loading is enabled.

### Tool result schemas

Tool authors may declare an optional Zod `outputSchema` beside `parameters`:

```ts
{
  name: "get_deal",
  description: "Read a deal",
  parameters: z.object({ id: z.number() }),
  outputSchema: z.object({ id: z.number(), org_id: z.number().optional() }),
  execute: async ({ id }) => client.getDeal(id),
}
```

The helper converts both schemas to JSON Schema with `$refStrategy: "none"`. Direct `ExtensionAgentTool` records declare `outputSchema` as JSON Schema. Agent and discovery tools retain it, including tools deferred until `tool_search`; scripts can call deferred tools before loading their declarations.

For a tool with an output schema, both Pi hosts add `structuredContent`, a JSON-safe copy of the full raw result, alongside the existing text `content` and raw `details`. Codemode resolves that object and describes its fields; scripts can read `deal.org_id` without `JSON.parse`. Container text previews, spill files and timeout notes remain unchanged, while scripts receive the full result. Success schemas describe results but are never enforced at runtime, so refusal/error objects can have different shapes.

Only a schema-bearing result whose top-level `isError` is exactly `true` sets the Pi error flag. Such a result still resolves its structured data in codemode; thrown failures reject. Existing `{ ok: false, error }` results keep their behavior. Connection/reconnection refusals carry `isError: true`. Tools without an output schema retain their text-only script behavior and existing error classification. Older hosts ignore the additive metadata; newer hosts accept older extensions without it.

Adapted external MCP tools expose one generic `CallToolResult` schema (`content`, optional `structuredContent` and `isError`), without forwarding a server-specific output schema. Disconnected MCP stubs declare the same metadata but retain their refusal payloads.

## Per-scope settings for OAuth extensions

For OAuth extensions without credential fields (for example Google Drive's **Enable creating and writing files**), the extension form follows the connect card's **Just me** / **Whole team** tab. Each tab keeps its own value and its own OAuth scopes: **Just me** is stored per user and applies only when you have your own connection (unset means off, never the team value); **Whole team** is the admin-managed agent setting. Clicking **Connect** or **Reconnect** saves the tab's pending checkbox first, so no separate Save is needed. `PATCH` with `credentialScope: "personal"` works for any member; the catalog adds `oauth.personalScopes` for the Just me tab.

## Personal extension API tokens

Open an agent's extension configuration form and fill in the **Just me** tab: your token plus any setting you need to differ, such as your own Jira email or subdomain. Fields left at the team value keep following it. This is available to signed-in users with access to that agent. Admins of a linked team and superadmins can manage shared settings and credentials. Other members can view team settings and edit their own settings in **Just me**.

Each tool call uses your personal token first, then existing team configuration. Without either, it asks you to configure the extension using an exact form link. Scheduled jobs and other runs without a signed-in requester use team configuration only. Existing YAML/env tokens remain shared; no migration is needed. Saving or rotating a personal token takes effect on the next call, including tools already collected for a conversation.

Personal token fields are encrypted in `$MAGE_HOME/credentials` using `oauth.encryptionKey`; a missing encryption key prevents saving. The UI and model receive field presence and links, never stored personal token values; your non-secret overrides are shown back to you only. Personal values are literal, so `$env:` references are rejected. The catalog masks credentials, including channel tokens, and displays non-secret team references as `$env:NAME`. Team saves send only changed fields, and personal OAuth saves omit inherited references.

The existing `PATCH /api/agents/:id/extensions/:extensionId` endpoint accepts `{"credentialScope":"personal","config":{"email":"<you>"},"secrets":{"apiToken":"<token>"}}`. Personal scope accepts any declared config field. `config` replaces your previous setting overrides, while secrets merge. The server derives the user from authentication and rejects a supplied `userId`.

`credentialScope: "team"` or an omitted scope requires agent management in multi-user mode for every extension, including settings changes and Enable/Disable. Single-user operators can edit team settings. In both modes, team `config` rejects `$env:` references, including inside nested objects and arrays. Team `secrets` accepts literal values for declared secret fields, and the server writes their references to `agent.yaml`. Every catalog entry includes `canConfigureTeam`. When applicable, entries also include `personalSecretFields` (names only) and `personalConfigValues` (your setting overrides).

To unset credentials, the extension form shows **Remove my credentials** (Just me) or **Remove team credentials** (Whole team, agent managers). Personal removal uses `DELETE /api/agents/:id/connections/extension/:extensionId` and clears all your values for that extension. Team removal uses `DELETE /api/agents/:id/extensions/:extensionId/credentials`, which drops the secret fields from `agent.yaml` (and the `.env` values Mage wrote for them) while keeping non-secret settings and the enabled flag. Secrets configured at the gateway root are not affected.

An extension can also save its own per-agent config. It calls `ctx.updateAgentExtensionConfig(agentId, extensionId, patch)`. The patch has the same shape as the REST write: `enabled`, `config`, `secrets`, and `removeSecrets`. The host writes `agent.yaml` and the agent `.env`, then reloads the config. An extension can write only its own `extensionId`.

An extension can also set and remove variables in the agent `.env` with `ctx.updateAgentEnv?(agentId, { set, remove })`, for a secret that a config file refers to as `${NAME}`. Names must start with the extension id in upper case plus `_` (`MCP_` for `mcp`). The host writes the `.env` (mode 0600) under the agent lock and signals the env change, so the agent's Durable sandbox containers restart. The hook is absent on older gateways.

## Private threads

An extension can own a private Durable thread for a person.

```ts
const threadId = await ctx.createPrivateThread!(agentId, owner, { title: "Orchard", hiddenFromSidebar: true });
await ctx.submitExtensionInput!({ agentId, owner, target: { threadId }, label: "Orchard", requestId: "orchard:1", text: "Start." });
const page = await ctx.readPrivateThreadHistory!(agentId, owner, threadId, { limit: 50 });
```

`owner` is the account ID, or `local` on a single-user gateway. Both calls wait for the Durable connection, so do not await them inside `start`.

`createPrivateThread` returns a new thread on each call. Keep the ID. The ID has no `thread:` prefix. The title is the first line, 80 characters at most. It must not be empty. The call rejects when the person cannot use the agent in Durable mode.

`readPrivateThreadHistory` returns the newest messages before `before` (exclusive), oldest first. The default `limit` is 50 and the maximum is 200. When older messages exist, the page has `before`. Pass it to get the next page.

- A message has `id`, `role`, `text` and `timestamp`. A user message has `sender`. Subagent reports are user messages. Events and context that only the model sees are not in the page.
- `includeToolDetails: true` adds `toolCalls` to assistant messages.
- An extension reads only the threads that it created. An unknown or deleted thread, a thread of another person or extension, and lost access to the agent all give `Thread not found`.
- The calling agent does not matter. A tool in a chat with agent A can read a thread of agent B for the same person.

### Questions of a private thread

```ts
await ctx.postThreadQuestion!(agentId, owner, threadId, { key: "gate", question: "Which gate?", context: "Two gates." });
const keys = await ctx.waitingThreadQuestions!(agentId, owner); // ["gate"]
await ctx.withdrawThreadQuestion!(agentId, owner, "gate");
```

- `postThreadQuestion` puts one item into the Open loops of the person. The same `key` updates the item, and opens a handled one again. With `ifWaiting: true`, it only changes a question that still waits. It accepts only a thread that your extension created for this person, and it has the access checks of a post.
- The gateway puts the extension ID into the item key. An extension reaches only its own items. The agent of the item can withdraw it with its Open loops tools, and the question is then closed.
- `withdrawThreadQuestion` takes the item away, also a handled one, so no **Undo** brings it back. It adds no **Closed by agents** record. A missing or handled item is no error.
- `waitingThreadQuestions` gives the keys of your extension that still wait for the person.

The three methods are optional. An older gateway does not have them.

### Decide if a thread may run

```ts
async getPrivateThreadScope(agent, { owner, threadId }) {
  if (!mayStillUse(owner)) throw new Error("You cannot use Orchard now. Ask an admin for access.");
}
```

The method can return a scope. For an agent with a sandbox, `{ sandbox: {} }` gives the thread its own conversation files and a container without the agent workspace. `{ sandbox: { folder } }` also mounts that folder at `/project`, which becomes the working directory. `folder` is a real host path, apart from the gateway data folder and agent workspaces. `undefined` keeps the usual mounts.

The method is optional. The gateway calls it for a private thread that your extension created: before each run, model request and gateway tool call, and before it stores a send, a subagent report or an extension input. `owner` and `threadId` come from the thread record. Without the method, the thread works as usual.

Throw to refuse. The message is for the person:

- A send gets a 403 with the message. `submitSubagentReport` and `submitExtensionInput` reject. Nothing goes to Main.
- A report of an asked agent stays undelivered until the next gateway start.
- A running turn gets no new model request, gateway tool call or container. Work in progress can finish. On a CLI runtime, the current turn can finish, and its gateway tools are refused.
- The thread stays readable, and Stop works. A queued message stays and starts no run.

The gateway refuses the thread in the same way while your extension is off.

## Handoff of jobs and webhooks

An extension with a `handoff` hook takes the ticks and calls of the jobs and webhooks that name its ID. `accepts(source)` is asked before any script; `deliver(input)` returns when the message is stored. The types are `HandoffSource` and `HandoffInput` in `@mage/shared`. Only the scheduler and webhooks extensions get `ctx.getHandoff`.

## Project Lead setup

`ctx.ensureProjectLead?({ agentId? })` makes sure that the agent `project-lead` exists, and returns `project-lead`. It changes nothing when the agent exists. `agentId` is the preferred agent to copy the model from. It is bound to the `projects` extension only. It waits until the gateway is up and until a running extension operation ends, so do not await it inside `start`. It rejects when the agent was deleted (it is in the trash), when the ID is not free, when the discovery rules refuse the folder, and on a multi-user gateway with no superadmin.

### Hidden threads

With `hiddenFromSidebar: true`, the thread is in none of these: the thread list and tabs, the sidebar activity, automatic Open loops items and the question check, chat search (unless [`getThreadItems`](#thread-items-in-chat-search) names the thread), `session_history` from another conversation, and the read-only list after Durable mode is off. The owner still opens, reads, renames and writes it by ID. The agent cannot close it with `thread_close`. Without the flag, the thread is a normal thread.

A closed or deleted thread sends `submitExtensionInput` to Main. With `mainFallback: false` it rejects instead, and nothing goes to Main. Older gateway releases ignore the hidden flag.

`fromAgent` is the ID of an agent that passes the message on for the owner; give its name as `label`. The model reads `[from AGENT for PERSON via web]`, and the feed item has `agent: { id, for? }`. The gateway takes the name of the person from the account, or from the local profile.

`fromTrigger` marks an input that a trigger sends: `{ kind: "schedule" | "webhook", about? }`. Give the label of the trigger as `label`. The feed item has `trigger`, and the chat shows one line, `<label> woke this project`, in place of a bubble. `about` is a short plain text for that line. The model reads the same text as without the mark.

### Model and thinking level of a thread

`getPrivateThreadScope` can also return `model` (`{ provider, model, source?, runtime? }`) and `thinking`. The turns of that thread then run as the agent with this model, runtime and thinking level. Sandbox, tools, skills, prompt and permissions stay those of the agent. The Durable host reads both when it configures a turn, and the turn keeps them until it ends. A CLI model drops `fallback_model`.

The `projects` extension gets the models that a person can give an agent, and the check of one, from `ctx.projectLeadModels({ agentId, userId, choice? })`. It is bound to `projects` only.

### Know the thread of a run

For the tool calls of the `projects` extension, the Durable host sets `context.run.turn`: `key` is the same for each call of one turn, and in a room `room: { userId, startMessage }` names the local member who wrote the message that started the turn, and the full key of that message. `room` is absent for a message of an agent or a channel author, and in a room of a linked gateway.

In a private thread, `context.run.sessionId` in `getSystemPromptContributions` and `getAgentTools`, and `context.sessionId` in a tool's `execute`, are `thread:<threadId>`. In Main the value is `durable-main`. Compare it with the IDs that you stored. The gateway does not filter hooks by owner.

## Multi-user mode

To turn it on from a single-user gateway, use **Set up** under **Settings → Features → Access**. It writes `extensions.multiUser`, keeps the secrets in `$MAGE_HOME/.env` and needs no restart. In the Mac app, setup with Google also saves `gateway.port`, and the app does not move the gateway to another port. See [multi-user setup](../packages/extensions/multi-user/README.md#set-up-from-settings).

To do it by hand, add `extensions.multiUser`:

```json
{
  "extensions": {
    "multiUser": {
      "enabled": true,
      "oauth": {
        "google": {
          "clientId": "$env:GOOGLE_CLIENT_ID",
          "clientSecret": "$env:GOOGLE_CLIENT_SECRET"
        }
      },
      "allowedDomains": ["example.com"],
      "sessionSecret": "$env:BETTER_AUTH_SECRET"
    }
  }
}
```

At least one sign-in method is required: `oauth.google` and/or `"emailAndPassword": { "enabled": true }` (Better Auth email/password; the login page shows whichever are configured).

Gateway creates `$MAGE_HOME/auth.db`. First registered user becomes an approved superadmin. Later users are approved automatically unless `"autoApprove": false`, which leaves them pending admin approval. Superadmins create/delete teams and see every agent; admins manage only the teams they belong to and their agents. Sessions and history become user-scoped. Enabling multi-user mode does not migrate existing single-user history.

New users receive no explicit team membership at sign-up; legacy `autoJoinPublicTeams` config keys are accepted and ignored. All users teams retain live membership. Public agents are available to every approved user, including users with no team; Private agents require membership in a linked team (superadmins bypass this). Agent team links decide management independently of visibility: only a superadmin or an admin in a linked team may change visibility, assignments, team credentials/OAuth, or pause/resume/delete Team jobs. Legacy All teams assignments migrate once to teamless Public agents; writes accept only explicit team lists. The team Private field remains in the API but is inert and hidden in the UI. Staff can use Teams → No team to place newcomers into teams they manage; pending users remain blocked from all agents until approved.

Roles are user/admin/superadmin. Headless clients can use `mage user token create|list|revoke` and bearer authentication. Full setup and agent visibility and team behavior: [multi-user README](../packages/extensions/multi-user/README.md).

An agent with no access record is Public by default. Every approved user and admin can list and use it, including chat, avatars, and capability self-enable. Once a record exists, its Public flag and team links govern who lists and uses the agent. Admins manage agents through shared teams, and a superadmin can set visibility before an agent joins a team.

## Optional web routes

Web app fetches `/api/capabilities` and lazy-loads enabled route bundles.

## Sidebar items

An extension can give items of its own to the sidebar: items for each person,
entries for the New and Add menus, and row actions. It gives data, and Mage draws
the row. The gateway serves the items on
[`/api/me/sidebar-extensions`](api.md#sidebar-items-of-extensions). The web app
shows the items of this gateway and of [linked gateways](linked-gateways.md#extension-items-of-a-linked-gateway)
in the sidebar and on the group page. A click opens the page of the item in the
frame of the main area, or the chat of an [item that opens a thread](#items-that-open-a-thread).

**A page on a linked gateway.** The local gateway loads it through the
[proxy for linked pages](relay-configuration.md#extension-view-proxy), which is
strict:

- The page is one exact address without a query. A write goes one segment below it.
- A link to another page does not load. Use [*navigate*](#pages-in-the-frame).
- Scripts and styles must be inline, or come from the assets that Mage gives to
  dashboards (`/d-assets/`). Images must be `data:` or `blob:`.
- The page gets no `mage-theme` cookie, so it has the theme of the system.

**Access.** The gateway cannot check who may see an item, because it does not
know the items. `getSidebar` must return only what that person may open. The page
of an item and `runSidebarAction` must check the access again.

**Speed.** `getSidebar` must be fast and must not block the process. The time
limit cannot stop synchronous code.

### Contract

All three functions are optional. An extension without `getSidebar` works as before.

```ts
getSidebar?(person: { userId: string }): Promise<ExtensionSidebar>;
runSidebarAction?(
  person: { userId: string },
  action: { type: string; id: string } & ({ rename: string } | { action: string }),
): Promise<void>;
// On ExtensionContext
notifySidebarChanged?(userId?: string): void; // no userId: everyone
```

`userId` is the account ID in multi-user mode, and `local` on a single-user
gateway. During impersonation it is the viewed person.

`getSidebar` returns `{ types, entries?, items }`:

| Field | Meaning |
| ----- | ------- |
| `types[]` | `id`, `name`, `icon`. Each item has one of these types. |
| `entries[]` | `name`, `icon`, `path`. One list for the New menu and for Add on a group page. |
| `newProject` | Only `projects` sets it. With `true` on one gateway or more, New, Add and the Projects page have **New project**. An older gateway drops the field. |
| `items[].type`, `id` | The type and the ID. They name the item and give its key. |
| `items[].title` | The text of the row. |
| `items[].path`, `thread` or `list` | What a click opens: a page, a chat, or [the list of a type](#a-list-item). An item has exactly one of them. |
| `items[].lastMessage`, `activityAt`, `unread`, `working` | Optional. `activityAt` is in epoch milliseconds. |
| `items[].question` | Optional. The text of [a question that waits](#a-question-that-waits). |
| `items[].tasks` | Optional `{ done, total }`: the number of tasks of the item, and of those that are done. |
| `items[].pills` | Optional `{ icon, text }[]`: short labels at the end of the row [on the page of a list](#a-list-item). The sidebar does not show them. |
| `items[].canRename` | Optional. `true` offers Rename. |
| `items[].actions[]` | Optional one-click actions: `id`, `name`, optional `icon`, optional `confirm`. `confirm` is the question text. Without it, the action runs at once. |

`icon` is a name from the icon set of Mage. The gateway passes an unknown name on.

**Paths.** A path of an item or entry stays inside `/x/<extension>` and has no
`?` or `#`. The gateway drops an item or entry with another path and logs a
warning. It also drops an item of a type that `types` does not declare, and the
second of two items with the same type and ID. It removes all other fields, so an
extension gives no HTML, CSS, pin or place.

#### A list item

`list` is a type ID of the same answer. The item opens a page of Mage, not of the
extension. The page shows all items of that type from this extension, on this
gateway and on linked ones. Items with a `question` come first, then the newest
`activityAt`. A row shows the title, the question or the last message, the agent
of the thread, `tasks` and `workers`. At the end of the row, it shows the first of
the `pills` and "+1", "+2" for the others. The tooltip and the name for screen
readers have all texts. Projects gives one such item, **Projects**.

- The item is one entry for all gateways: its key has no gateway. The local one
  names it. Keep its `type` and `id`, because each saved order has them.
- Its dot shows while an item of the list has a `question`. It has no other dot.
- The gateway drops a list item that names a type that `types` does not declare.
  An older local gateway drops the list item of a newer linked gateway.

**Limits.** These are starting values.

| Call | Limit | Environment variable |
| ---- | ----- | -------------------- |
| `getSidebar` | 2 s | `MAGE_SIDEBAR_LIST_TIMEOUT_MS` |
| `runSidebarAction` | 10 s | `MAGE_SIDEBAR_ACTION_TIMEOUT_MS` |

An extension that throws, is too slow or returns data of the wrong shape is
`unavailable` for this read. Only its own items are lost.

**Row actions.** Before an action, the gateway calls `getSidebar` again and runs
the action only when the item still offers it. To show your own error text, throw
an error with `userFacing: true` (`UserFacingError` in `@mage/shared`). The
gateway sends no signal after an action. Call `notifySidebarChanged` yourself,
because only you know who else sees the item.

### Thread items in chat search

Chat search (⌘K) does not know your items. To have it find the chats of your items, also
hidden and archived ones, add one optional hook:

```ts
getThreadItems?(person: { userId: string }): Promise<{
  types: { id: string; name: string; icon: string }[];
  items: {
    type: string; id: string; title: string; archived?: true;
    thread: { agentId: string; id: string; role?: string; panel?: { name: string; icon: string; path: string } };
  }[];
}>;
```

Return every chat that the person may open, also an archived one, and only those. The
gateway calls it on each search, so answer fast and read no other data. It has the time
limit and the checks of `getSidebar`: a declared type and the path rules for `panel`. When
the hook fails or is too slow, the gateway logs a warning and the search answers without
your items.

The gateway searches a hidden thread only when an item names it, your extension made it and
it belongs to this person. A thread with an item shows as the item. Only an `archived` item
is found by its title, because the sidebar has the active ones.

### Items that open a thread

An item can open a private thread of your extension in the normal chat view:

```ts
thread?: {
  agentId: string;
  id: string;    // the ID from createPrivateThread
  role?: string; // what the agent is in this chat, for example "Lead". Default: the name of the agent.
  panel?: { name: string; icon: string; path: string }; // a page of your extension beside the chat
}
```

The chat of the item is the page of the item: its header has the icon of the
type, the title, the gateway and the agent, and the agent's own tabs and panels
are not there. See [web UI](web-ui.md#chat-of-an-item).

`panel` adds one button that opens your page beside the chat, or over it on a
phone. `path` follows the rules for the `path` of an item. With a wrong path,
Mage drops only the panel and logs a warning. The page runs in the same
[frame](#pages-in-the-frame) as an item page, with its own
[messages](#messages-of-a-panel-page). The page loads again only for a new path
or gateway. An older local gateway drops `panel` from the items of a linked
gateway.

Mage also gives `workers`, the number of running subagents of the thread. An
extension cannot set it. After a gateway restart it counts only the workers that
the new process started.

Do not give `lastMessage`, `activityAt`, `unread` or `working`. Mage fills them
in and replaces your values:

- `lastMessage` and `activityAt` are those of an open thread. The message starts
  with `You: `, or with `role` for a reply. A wake-up of a trigger is the whole
  line, `<label> woke this project`, with no name before it.
- `unread` follows the read marks of the list of open threads. When the person
  reads the newest finished reply in the chat, Mage clears `unread`. Your
  extension does nothing.
- The row is selected while its thread is on screen, and then has no dot. The
  row of the agent is not selected. A linked gateway shows only in the tooltip.
- `working` is true while the agent runs in the thread, or an async subagent of
  the thread runs.
- The browser also gets `reply: { startedAt, finishedAt }` of the newest
  finished reply.

Mage shows the item only when this extension made the thread for this person, and
the person can use the agent with Natural conversations. If not, it drops the
item and logs a warning. It also drops an item with both `path` and `thread`, or
none. After a rename of such an item, Mage also renames the thread (at most 80
characters).

For a [linked gateway](linked-gateways.md#extension-items-of-a-linked-gateway),
the local gateway adds the gateway name to `agentId`. An older local gateway
needs `path`, so it shows this extension of a newer linked gateway as not
available. Other extensions are not affected.

### A question that waits

Give an item `question` (a field of the item, not of `thread`) while something
waits for the person. The value is the text of the question. While it is not
empty, the row of the item in the sidebar, its tile, its group and the group page
have a dot, also after a read of the chat. A screen reader hears "Needs you". The
row of the open chat has no dot. The panel button also has a dot, and its desktop
tooltip shows the text. A new
value does not load the page again. After a change, call `notifySidebarChanged`.
An older local gateway drops the fields that it does not know from the items of a
linked gateway. An item of an older linked gateway does not have `tasks`,
`workers` and `pills`, and it works as before.

### Messages of a panel page

A panel page can send 3 messages to Mage:

```javascript
parent.postMessage({ type: "mage:open-log", run: "<run ID>" }, "*");
parent.postMessage({ type: "mage:answer" }, "*");
parent.postMessage({ type: "mage:open-webhooks" }, "*");
```

- `mage:open-log` opens the log of a worker of this chat in place of the panel.
  For a run that this chat does not have, the person sees "This log is not
  available."
- `mage:answer` closes the panel and puts the cursor in the message box. It
  writes no text. On a phone it also closes an open file or dashboard.

- `mage:open-webhooks` opens the Webhooks panel of the agent of this chat, at
  `/chat/<agent>?panel=webhooks`. Mage takes no agent ID and no address from the
  message. An older gateway ignores it.

The Projects panel also sends `mage:project-dirty` with a Boolean `dirty` field. Mage uses it to ask before it discards a draft. `mage:ask-lead` focuses the message box and closes the panel on a phone only. When the linked Board frame loads, Mage sends `mage:project-gateway` with the linked gateway name in `name`. The frame treats that name as text.

Mage ignores unknown messages and fields. Item pages and panel pages accept separate messages.

**On a phone.** The panel covers the chat, and the page draws the only row: make
it 40 px high at the top, and keep its last 48 px free for the close button of
Mage. `window.name` is `"phone"` then, and empty in all other cases. Read it
before you draw. A change of the window size applies when the panel opens again.

### Pages in the frame

The page of an item or entry runs in a sandboxed frame with an opaque origin. The
first load has the cookies. A link, a form or a `fetch` inside the page sends no
cookies, and has `Sec-Fetch-Site: cross-site`. So:

- A write needs a token route (`tokenAuthenticatedRoutes`, see
  [Browser pages and tool frames](#browser-pages-and-tool-frames)).
- A link to another item needs the *navigate* message.
- Your extension clears `unread` itself. Then it calls `notifySidebarChanged`.

A page can send 2 messages to Mage. They name only the type and the ID of an
item of your extension:

```javascript
parent.postMessage({ type: "mage:navigate", item: { type: "jar", id: "plum-jam" } }, "*");
parent.postMessage({ type: "mage:created", item: { type: "jar", id: "plum-jam" } }, "*");
```

- `mage:navigate` opens an item that exists. It moves nothing.
- `mage:created` says that an item is new. Mage opens it. From Add on a group
  page, Mage also puts it first in that group. Send it only from an entry page.

Mage reads the items again for each message. An item that `getSidebar` does not
return opens nothing, and the person sees a message.

The page gets the theme of Mage from the `mage-theme` cookie on its first load.

### Example

Save this file as `<extensionsPath>/pantry/index.js`. It needs no build step. It
keeps the jars in memory, so a gateway restart brings back the jars of the config.

```js
import { createHmac, randomBytes, randomUUID, timingSafeEqual } from "node:crypto";

const jars = new Map(); // by person
let ctx;

/** The jars of one person. No person can reach the jars of another. */
function shelf(userId) {
  if (!jars.has(userId)) {
    // An ID must name the same item after a restart, so it is part of the data.
    const stored = ctx?.getConfig().extensions?.pantry?.jars?.[userId] ?? [];
    jars.set(userId, stored.map((jar) => ({ ...jar })));
  }
  return jars.get(userId);
}

const entities = { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" };
const escape = (text) => text.replace(/[&<>"]/g, (char) => entities[char]);

// The gateway signs the visitor in. A single-user gateway has no account.
const visitor = (c) => c.get("multiUserAuthContext")?.session.userId ?? "local";

// A token lets the New page save without cookies. It names one person, and it expires.
const secret = randomBytes(32);
const sign = (text) => createHmac("sha256", secret).update(text).digest("base64url");
function issue(userId) {
  const body = Buffer.from(JSON.stringify([userId, Date.now() + 15 * 60_000])).toString("base64url");
  return `${body}.${sign(body)}`;
}
function holder(token) {
  const [body = "", mac = ""] = String(token).split(".");
  const [given, expected] = [Buffer.from(mac), Buffer.from(sign(body))];
  if (given.length !== expected.length || !timingSafeEqual(given, expected)) return undefined;
  const [userId, expires] = JSON.parse(Buffer.from(body, "base64url").toString());
  return Date.now() < expires ? userId : undefined;
}

// The theme of Mage, from the cookie of the first load. Without it, the theme of the system.
function page(c, body) {
  const theme = /(?:^|;\s*)mage-theme=(light|dark)/.exec(c.req.header("cookie") ?? "")?.[1];
  return c.html(`<!doctype html><html${theme ? ` data-theme="${theme}"` : ""}><meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<style>:root{color-scheme:${theme ?? "light dark"}}
body{font:15px/1.5 system-ui,sans-serif;margin:24px;background:Canvas;color:CanvasText}
button,input{font:inherit;padding:6px 12px}</style>${body}`);
}

export default {
  id: "pantry",
  displayName: "Pantry",
  description: "Jars in the sidebar",
  dependencies: [],
  routePrefixes: [],
  configSchema: { parse: (value) => value, safeParse: (value) => ({ success: true, data: value }) },
  validateConfig: () => ({ valid: true, errors: [] }),
  registerRoutes() {},
  async start(context) { ctx = context; },
  async stop() {},
  capabilities: () => [],

  async getSidebar({ userId }) {
    return {
      types: [{ id: "jar", name: "Jar", icon: "archive" }, { id: "shelf", name: "Jar list", icon: "folder-kanban" }],
      entries: [{ name: "New jar", icon: "plus", path: "/x/pantry/new" }],
      // A page with all jars is an item too.
      items: [{ type: "shelf", id: "all", title: "All jars", path: "/x/pantry/all" }, ...shelf(userId).map((jar) => ({
        type: "jar",
        id: jar.id,
        title: jar.title,
        path: `/x/pantry/jar/${encodeURIComponent(jar.id)}`,
        canRename: true,
        actions: [{ id: "discard", name: "Throw out", icon: "trash", confirm: "Throw this jar out?" }],
      }))],
    };
  },

  async runSidebarAction({ userId }, action) {
    const jar = shelf(userId).find(({ id }) => id === action.id);
    if (!jar) throw Object.assign(new Error("This jar is not yours."), { userFacing: true });
    if ("rename" in action) jar.title = action.rename;
    else shelf(userId).splice(shelf(userId).indexOf(jar), 1);
    ctx.notifySidebarChanged?.(userId);
  },

  // The form of the frame sends no cookies, so this route checks its own token.
  tokenAuthenticatedRoutes: [{ method: "POST", path: "/new/save" }],

  registerPageRoutes(app) {
    app.get("/jar/:id", (c) => {
      const jar = shelf(visitor(c)).find(({ id }) => id === c.req.param("id"));
      return jar ? page(c, `<h1>${escape(jar.title)}</h1>`) : c.notFound();
    });
    // A link in the frame sends no cookies, so each button asks Mage to open the jar.
    app.get("/all", (c) => page(c, `<h1>All jars</h1>${shelf(visitor(c)).map((jar) =>
      `<p><button data-id="${escape(jar.id)}">${escape(jar.title)}</button></p>`).join("")}
<script>
for (const button of document.querySelectorAll("button")) button.onclick = () =>
  parent.postMessage({ type: "mage:navigate", item: { type: "jar", id: button.dataset.id } }, "*");
</script>`));
    app.get("/new", (c) => {
      // No token while an admin views the app as another person.
      const token = c.get("multiUserAuthContext")?.impersonator ? "" : issue(visitor(c));
      return page(c, `<form data-token="${token}"><input name="title" aria-label="Title" required>
<button${token ? "" : " disabled"}>Add jar</button></form><p role="alert"></p>
<script>
const form = document.querySelector("form");
form.onsubmit = async (event) => {
  event.preventDefault();
  const button = form.querySelector("button");
  button.disabled = true;
  try {
    // text/plain needs no preflight request.
    const response = await fetch(location.pathname.replace(/\\/+$/, "") + "/save", {
      method: "POST", headers: { "Content-Type": "text/plain" },
      body: JSON.stringify({ token: form.dataset.token, title: form.elements.title.value }),
    });
    if (!response.ok) throw new Error();
    const { id } = await response.json();
    parent.postMessage({ type: "mage:created", item: { type: "jar", id } }, "*");
  } catch {
    document.querySelector("[role=alert]").textContent = "The jar was not saved. Reload the page.";
    button.disabled = false;
  }
};
</script>`);
    });
    app.post("/new/save", async (c) => {
      c.header("Access-Control-Allow-Origin", "*");
      const body = await c.req.json().catch(() => ({}));
      const userId = holder(body?.token);
      if (!userId) return c.json({ error: "This form is too old." }, 401);
      const title = String(body.title ?? "").trim();
      if (!title) return c.json({ error: "A title is necessary." }, 400);
      const jar = { id: randomUUID(), title };
      shelf(userId).push(jar);
      ctx.notifySidebarChanged?.(userId);
      return c.json({ id: jar.id });
    });
  },
};
```

Turn it on in `mage.json`, with the jars of two people. A single-user gateway
uses the person `local`. In multi-user mode, use account IDs as the keys. Each
jar has its own ID, which names it in a saved sidebar order.

```json
{
  "extensions": {
    "pantry": {
      "jars": {
        "local": [
          { "id": "plum-jam", "title": "Plum jam" },
          { "id": "pickled-beans", "title": "Pickled beans" }
        ],
        "second-account-id": [{ "id": "dried-mint", "title": "Dried mint" }]
      }
    }
  }
}
```
