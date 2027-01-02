# Web UI

Gateway starts Solid.js UI by default. UI discovers enabled features from `/api/capabilities`; optional routes are lazy and capability-gated.

## Core routes

- `/` — main agent home or agent list
- `/agents` — agent catalog/list
- `/chat/:agentId` — direct agent chat
- `/open-loops` — what needs you: questions, loops that wait for you, new replies and running work of all your agents, also of linked gateways (Natural conversations only)
- `/agent-conversations` — all Agent Conversations of the signed-in user (Natural conversations only)
- `/agent-conversations/:id` — one agent conversation (Natural conversations only)
- `/shared/:token` — login-required, read-only shared chat (multi-user only)
- `/p/:id` — personal Chat Project
- `/teams` — opens Administration → Teams (`/settings/admin/teams`) for multi-user staff, Your teams (`/settings/teams`) for members, or Agents in single-user mode.
- Extensions panel (chat) — a click on an extension row, in **Extensions** or **Connections**, opens its settings in the panel: switch, account sign-in, fields, **Discard** and **Save**. The header back button or Escape returns to the same row. Unsaved edits ask first. `/chat/<agentId>?panel=extensions&ext=<id>` opens the same view. MCP server rows open the same view: account sign-in (popup), JSON config, **OAuth app**, **Name and description**, and a `…` menu with **Refresh icon** and **Remove**. `/chat/<agentId>?panel=extensions&mcp=<server>` opens it.
- Extensions panel (chat) — **Add custom extension** and **Browse the catalog** open in the panel with a `← Extensions` header, and the chat stays usable. Add custom extension takes the server URL (multi-user also **Just me** or **Whole team**), and asks in the same view for an OAuth app when the server needs one. A normal sign-in returns to the list at once and waits under it, with **Cancel**. Back or a closed panel ends an add or sign-in that is not finished. Typed values ask **Discard unsaved changes?**. The catalog is the Settings › Extensions catalog of the agent's gateway, for single-user or a superadmin. Neither view is in the address.
- `/settings` — the one Settings menu (gear). One sidebar with up to three groups, same heading style. **Account** (General `/settings/general`, Your teams `/settings/teams`, Pairings `/settings/pairings`, Linked gateways `/settings/linked-gateways` on a single-user gateway or Linked devices `/settings/linked-devices` on a multi-user one). **This computer**, labelled **This gateway** in a browser (single-user gateway only: Features, Providers (only when the capabilities say `desktopSetup`), Local CLIs, Extensions, MCP servers, Skills, Subagents, Quota at `/settings/<page>`; it always means the gateway that serves the app). **Administration** (a multi-user gateway you administer: Users, Teams, Agent management, Features (superadmins only), Providers (superadmins only, also of a linked gateway), Server CLIs, Extensions, MCP servers, Skills, and Quota on a direct multi-user gateway, at `/settings/admin/<page>`, plus `?gateway=<name>` on a desktop linked to gateways). Server CLIs shows only when that gateway's capabilities say `localClis`. On a desktop linked to gateways, a custom picker under the Administration heading chooses the gateway when you administer two or more (one gateway shows its name beside the heading); it changes only Administration. There is no scope line above a page: the sidebar group says "This computer" or "This gateway", names the gateway beside Administration (one gateway) or shows the gateway and your role in the picker (two or more). On a phone, `/settings` shows the whole list as the page (44 px rows with a chevron, the picker included) and each page starts with a "← Settings" link. Settings pages and the shared pieces they use are described in `apps/web/src/components/settings/` and `apps/web/src/components/ui/`. Old `/admin/*`, `/account/*` and `/remote-gateways` links redirect.
- `/settings/admin/updates?gateway=<name>` (superadmin of a linked gateway whose capabilities have `gatewayUpdate`, first item of Administration) — the Mage version of that gateway and its update, over `/api/admin/gateway-update`. The page shows: update available, confirm dialog, wait for working agents (with **Cancel update**), restart, updated, failed (with **Try again**), still offline after 2 minutes, and "managed by its host" without `selfUpdate`. An orange dot marks the item, and the gateway picker marks that gateway. Settings reads the status once when it opens, then every 2 seconds during an update. The window keeps this state, so the gateway stays in the menu during its restart. Any other user or gateway has no item, and a direct link goes to General.
- `/settings/features` and `/settings/admin/features` (superadmins, `?gateway=<name>` for a linked gateway) — one switch each for scheduled jobs, Agent Conversations, Subagents, Projects, the orchestrator and Langfuse tracing, over `/api/admin/features`. The Projects row says when Natural conversations or Subagents is off. Before Projects turns off, Mage checks for active projects and asks for confirmation if it finds any. You can also set `extensions.projects.enabled: true` in `mage.json`. Mage asks before you turn off scheduled jobs. Orchestrator and Langfuse open a setup dialog. A feature that is off has no menu item: `/settings/agent-conversations`, `/settings/subagents` and `/orchestrator` then go to Features, and Agent management hides its Subagents section. An **Access** section below has **Set up** (multi-user) on this single-user gateway, and **On** in Administration of a multi-user gateway.
- `/settings/admin/users` and `/settings/admin/teams` — Users and Teams management for staff on this computer (a multi-user gateway) or a linked gateway.
- `/settings/providers` — **Providers** (Mac app, single-user, on the computer itself): the Claude and ChatGPT subscriptions and the saved API keys. A sign-in that the provider rejects shows **Sign-in expired**, and **Sign in again** opens the browser with no terms warning. The first Claude sign-in, and one after a sign-out, shows the warning first. **Sign out**, **Replace key**, **Remove key** and **Add a key** are on the page. **Add a key** lists the same providers as onboarding. Where `desktopSetup` is false, the URL goes to General. With `?gateway=` it goes to the page of that linked gateway, or to General when you have no page there. A multi-user gateway has the page at `/settings/admin/providers` instead.
- `/settings/admin/providers` — **Providers** of a multi-user gateway, in Administration after Features, only when the capabilities say `modelAccess` (a superadmin with a normal sign-in). `/settings/providers` goes there. The texts say "this gateway", a warning recommends API keys, and **Sign out** and **Remove key** say that everyone is affected. A Claude sign-in shows a link and a code field. A ChatGPT sign-in shows a link and a code to type on that page. A link device and all other users have no page. With `?gateway=<name>` it is the page of that [linked gateway](linked-gateways.md#providers-of-a-linked-gateway).
- `/settings/extensions` (this computer) and `/settings/admin/extensions` (a gateway) — open **Extensions** from the Settings sidebar to manage **Top extensions**: starred extensions/MCP servers sort first and are suggested in the chat **Connect <agent> to your tools** prompt (shown once per user and agent, with **Connect tools** in the sidebar footer to reopen it). Updates use the shared per-gateway queue (`apps/web/src/lib/extension-updates.ts`), wait when a working agent uses the extension with an **Update now** option, and sync live with the desktop top-right update list through `releaseCatalogChanged`.
- Desktop extension updates popup (`ExtensionUpdatesList.tsx`) — shown only in the desktop window for users who can manage local extensions (hidden in browsers, on `/login`, `/setup`, failed capabilities reads, and at `<= 768px` while the Mage update card is visible). Lists local `state: "update"` rows at the top right (shifting down below tall toasts, staying below page menus such as Threads, dialogs, and **Connect your tools**), runs **Update all** sequentially without stopping on one failure, waits on `in_use` with **Update now**, auto-closes 4 s after all succeed (pausing on hover/focus), and persists dismissed `sha256` values in `desktop-preferences.json` through the preload IPC rather than `localStorage`.

Persistent left navigation adapts to capabilities and role. Branding comes from capability config when set.

The account menu is at the bottom of the sidebar. In single-user mode, open
**Local**. In either mode, choose **Light**, **Dark**, or **System** under
**Theme**. The choice applies immediately and persists across reloads.

### Search

Search is the first navigation item, including in the collapsed sidebar. Click it
or press Cmd+K (Ctrl+K on Windows/Linux) on any page except login to search your
chat titles and user/assistant message text across accessible agents and chat
Projects. For chat titles and older chats, all whitespace-separated words must occur, in any order, ignoring
case. Archived chats and other users' chats are excluded.

With Natural conversations on, search also finds a phrase in agent Main chats, agent
threads, rooms and room threads, on this gateway and on linked gateways. Closed threads
are included. A result opens the conversation at the message. The palette names a linked
gateway that does not answer.

With Natural conversations on, the palette is also the way to switch chats. With an
empty field it lists agents (their Main chat), rooms, open threads and extension items
such as projects, newest message first, without the open chat. Cmd+K then Enter opens
the newest other chat. A chat without a message is at the end. Opening a chat does not
move it. The list is the same with **Show threads as tabs** on and off, and it includes
linked gateways. A thread of a linked gateway without a thread list does not show.

When you type, **Go to** shows matching names at once: agents first, then other names,
then open threads whose agent or room also matches. From seven matches it shows five
and **Show N more**. **Messages** and **Older chats** follow.

**Go to** also finds closed threads and archived projects by their own name, once the
message search answers. They show only when you type, below the active matches of the same
step, marked **Closed thread with <agent>**, **Closed thread in #<room>** or **Archived
project**. Opening one does not reopen or restore it. An archived project opened from the
palette shows as a project with its Board; after a reload or on a direct link it shows as a
thread of its lead. A message hit in a project chat shows the project, not the lead. On a phone the palette is
full screen and has a close button.

With Natural conversations off, the palette opens with a focused input and no recent-session list. Results show
the chat label, agent, relative date and a highlighted content snippet. Durable
Main results show a message snippet, agent, role and relative date, newest first.
Message results come first. Session results retain title matches first. Use Up/Down and Enter, or click a result, to open the
chat. Escape or clicking outside closes search.

## Theming

The gateway serves `$MAGE_HOME/theme.css` at `/api/theme.css`. The app loads it
after the defaults in [Mage design tokens](design/tokens.css).

Set `--primary` for primary buttons and selected marks, and pair it with
`--on-ink` when the new fill needs a different foreground. Set `--accent` for
Send and attention marks. Customize `--on-accent`, `--accent-ink` and
`--accent-wash` to match. You can override any design token. Changing
`--ink` changes the default text color and `--primary`, which defaults to `var(--ink)`.

```css
:root {
  --primary: #bfdbfe;
  --on-ink: #0b0b0b;
  --accent: #fbbf24;
}

[data-theme="light"] {
  --primary: #1e3a8a;
  --on-ink: #ffffff;
  --accent: #eab308;
}
```

Use `:root` or `[data-theme="light"]` for light-mode overrides. Both have higher
specificity than `html`. Use `[data-theme="dark"]` to override dark defaults.

The Slack pairing, Slack credential connect and surface-link pages (Mattermost,
Threadit) follow the same theme. They read the `mage-theme` cookie and set
`data-theme` on `<html>`. With no cookie, there is no `data-theme` attribute, so
`[data-theme="…"]` blocks do not match and only `:root` overrides apply. The
pages follow the system setting through CSS. A theme with different values per
mode can repeat them for these pages:

```css
@media (prefers-color-scheme: light) {
  :root:not([data-theme]) { /* same values as [data-theme="light"] */ }
}

@media (prefers-color-scheme: dark) {
  :root:not([data-theme]) { /* same values as [data-theme="dark"] */ }
}
```

Unqualified `:root` overrides apply in both system modes. The web app always
sets `data-theme`, so these blocks never affect it.

### Migration

A `theme.css` that sets `--accent` to restyle primary must rename it to
`--primary`. `--accent` sets the orange brand accent.

The web app no longer reads the legacy aliases. Rename any old name in `theme.css`
to its design token:

| Old name | Design token |
| -- | -- |
| `--bg-base`, `--bg-primary` | `--canvas` |
| `--bg-surface`, `--bg-input` | `--surface` |
| `--bg-raised`, `--bg-hover` | `--hover` |
| `--bg-overlay` | `--raised` |
| `--bg-inset`, `--bg-sunken`, `--subagent-bg` | `--sunken` |
| `--border-default`, `--subagent-border` | `--line-control` |
| `--border-subtle` | `--line` |
| `--text-primary`, `--tone-live` | `--ink` |
| `--text-secondary`, `--subagent-text` | `--ink-muted` |
| `--text-tertiary`, `--text-muted`, `--scrollbar-thumb` | `--ink-faint` |
| `--tone-error`, `--danger-solid`, `--error`, `--error-strong` | `--danger` |
| `--tone-warning`, `--warning-strong` | `--warning` |
| `--tone-user`, `--done`, `--success-strong` | `--success` |
| `--shadow` | `--elev-2` |
| `--mention-bg` | `--accent-wash` |
| `--live` | `--accent` |
| `--shadow-md` | `color-mix(in srgb, var(--scrim) 50%, transparent)` |

## Chat

Core chat supports:

- WebSocket streaming and background subscriptions
- simple and full structured history views
- Copy reply after the last agent bubble's timestamp copies all text in a completed turn, excluding tools, thinking, files and failure notices. Rich paste preserves structure while using the destination's font and colors; plain paste removes markdown formatting. Incomplete turns from paginated history cannot be copied until their beginning is loaded.
- Copy code on each agent code block copies its raw text, including indentation and newlines. Both copy controls support keyboard/touch and remain visible on narrow screens. Clipboard access requires HTTPS or localhost; browsers without rich clipboard support fall back to plain text. Reply copying is limited to the main chat; code copying also works in shared read-only chats.
- thinking/tool/file blocks where authorized
- file picker and drag-and-drop uploads
- stop/abort with partial response preservation
- explicit sessions and session history
- empty chats open on a centered hero: avatar, random one-liner, composer, and prompt suggestions (or a note when none are configured); the composer animates to the docked position on first send
- clicking "Chat" in the Agents catalog always starts a fresh session (new logical session key per click; never the agent's "main" session)
- `/new`, `/reset`, and `/compact`
- context usage warning and automatic compaction near limit

Full tool/thinking/model view is restricted in multi-user mode. Canonical transcript lives in gateway history store; Pi runtime session files are not UI source of truth.

### Drawn blocks

A reply can hold a top-level code fence with the language `openui-lang`. The chat draws it at that place, also while the agent writes. It draws in private chats, private threads, project chats, shared and older read-only chats, on the page of a job run, and in agent messages of rooms and room threads. User messages, subagent reports and compaction summaries keep it as a code block.

The components are Stack, Grid, Panel, Heading, Text, List, Badge, Divider, Code, Stat, Table, Compare, BarChart, Meter, Timeline, Details, LineChart, Flow, Diagram and Mockup, the Button, and the controls Tabs, Choice, Select, Toggle, Slider and Input.

A control writes a variable such as `$trash`. A statement gives its start value, which is a plain text, number, boolean or `null`. Other parts can compute with it: `+ - * / %`, comparisons, `&& || !`, `? :`, brackets, and `@Count`, `@Sum`, `@Avg`, `@Min`, `@Max`, `@Round`, `@Abs`, `@Floor` and `@Ceil`. A computed value is a name without `$`.

The controls work in a private Durable chat (Main, private threads and project chats) and in rooms and room threads. They are off while the block is written, during impersonation and in all other places. A new message keeps the values. A reload gives the start values again.

`Button(label, action, kind)` answers in the chat. The action is `@ToAssistant("sentence")`. Without an action, the label is the sentence. The kind is `primary` (default) or `secondary`. A button without a label, or with another action, is left out. A button with an empty sentence is off.

A button works where the controls work, and after the reply is complete. A press sends the sentence as a message of the person, with the values of all variables. While the send waits, the buttons and controls of the reply are off. If the send fails, the error shows below the button and the choices stay. A retry of the same answer uses the same send ID.

The first answer counts. Then each block with a button in that reply folds to **You answered**. **Show the page** opens it with the saved values, with buttons and controls off. **Hide the page** closes it. A typed message is not an answer, so the page stays open.

**In a room,** any member who can send a message can answer a page. The first answer counts for the whole room. The answer is a message of that member, and it mentions only the agent who wrote the page. The page then folds for every member: the person who answered sees **You answered**, and all others see **Answered by <name>**. If the agent left the room or its gateway is offline, the error shows below the button and nothing is saved. The live feed folds a page in the newest 50 messages at once. An older open page folds after a reload, and a press on it shows the saved answer. The controls are off in an archived room, during impersonation and in the reply of the run panel. Agents in a room are told how to draw. [Open loops](#open-loops) shows a room page with **Decide**. Other places show a button as its label in brackets, for example `[Order the seeds]`.

A block shows **This visual could not be drawn.** in these cases:

- It uses another `@` function (only `@ToAssistant` is open as an action), a query, a mutation, an `Action`, a field or index of a name, a computed start value or a computed option value.
- It is over 50 KB, over 20 components deep or over 20,000 nodes or over 200,000 characters of text, with each use of a name counted.
- A name refers to itself or is defined twice, or an object uses the key `k`, `type`, `steps` or a key that starts with `__`.
- The renderer does not load, or no part of the block can be drawn.

A finished block with a wrong part draws the other parts, with **A part of this visual could not be drawn.** below them. Agent text is never run as HTML, with one exception: the HTML of a **Mockup** runs in a locked frame. A block sends nothing until the person presses a `Button`. The renderer loads with the first drawn block.

**LineChart** shows 1 to 4 lines over time, each with one value for each label. A `null` value is a gap. The scale starts at zero, or at the lowest value below zero. The name of each line is at its right end, or above the chart in a narrow block. Labels that do not fit are left out at equal steps.

**Flow** shows parts and the links between them. It goes from left to right when that fits the width of the block, else from top to bottom. A Flow that is still too wide scrolls in its own box. A Flow holds at most 100 parts and 200 links, and each of its texts at most 200 characters.

**Diagram** shows a Mermaid sequence or state diagram. Other Mermaid types are not drawn. The drawing has no links, images or scripts. A wide diagram gets smaller until its text is 11 px, then it scrolls.

**Mockup** shows HTML of the agent, with its own style and scripts, as a desktop screen or a phone screen (at most 260 px wide). The person can click in it. It gets the colors, fonts and corner sizes of Mage.

- The HTML runs in a frame inside a fixed page (`GET /api/mockup-frame`) with its own policy and no origin. It sends no HTTP request, loads nothing, has no storage and reads nothing of the Mage page. Links to other pages and forms do nothing.
- Two ways out stay open. WebRTC can send small packets to an address that the HTML names. A browser can also open a connection before the policy stops a request, so a server sees the host name, but no path and no content.
- The frame takes the height of its content, from 40 to 900 px. Higher content scrolls. It only grows, until the HTML or the width changes.
- A change of a control that the HTML uses, or of the theme, starts the mockup again. What the person clicked in it is then lost.
- A mockup that does not answer for 10 seconds is removed, with **This mockup does not respond.** and **Try again**. A script that never ends freezes the whole page in Safari and Firefox until a reload. The next visit does not start that mockup by itself. In Chrome and the desktop app, the page stays usable, but the other mockups of the tab share its process. They can show the same text until the browser ends that process.

Flow and Diagram show **Drawing…** until the block is complete. All three follow the theme and have a text for screen readers.

A place that cannot draw shows a plain Markdown version of each block (a Mockup gives **A mockup. Open it in Mage.**). Channels, `mage notify` and the question check get the text of the reply with that version in the place of the block. Short previews (sidebar, threads, rooms and Open loops) show the text of the reply without the block, or the plain version when the reply has no other text. **Copy reply** and search give the same plain version: search matches it and cuts the snippet from it. A search finds no words inside a Mockup. **Copy message** of a person keeps the text as it is. The stored message and the `read` action of `session_history` and `room_read` keep the source. See [Drawn blocks in channels](channels.md#drawn-blocks).

**When agents draw.** Agents draw in normal replies without being asked, when a visual is faster to read than text:

- options compared on two or more points: a comparison with the pick marked
- three or more numbers of one kind: a bar chart, or a line chart over time. A table only to look up exact values, or when the units differ
- steps with an order or a status: a timeline
- parts that talk to each other, or where something runs: a flow
- a screen or a design: a mockup
- a decision with two or more choices to make, or with options to compare on two or more points: a decision page

A yes or no, one fact, a path, a link, a command, "done" with what changed, and an opinion or explanation of at most three sentences stay text. A message with a block starts with the answer or the question in normal text.

**Who is told.** Mage adds one fixed drawing text to the prompt. It has these rules, the language, the components of the catalog and the rules for a decision page. The kind of conversation decides: Main (also a turn from a paired DM), a private thread, a project chat, and a scheduled job of an agent with Open loops on. Rooms, room threads and the channel threads of a room also get it, also for an agent of a linked gateway. Shared channels, group and unpaired DMs, webhook runs, runs for another agent, subagents and chats outside Natural conversations get no drawing text. The text goes after the system files of the agent and before the text of extensions, so that the prompt cache holds.

**Turn it off.** Set `drawing.enabled` to `false` in `mage.json` (see [Configuration](configuration.md#root-configuration-reference)). No agent gets the drawing text then, for replies or for decision pages. The change applies to the next turn, without a restart. Blocks in messages still draw.

### Durable Main

Press **Stop** to interrupt a reply. Any text already streamed stays in the
chat, marked **Stopped**, and is still there after you reload the page.

With Natural conversations on, the sidebar is one list of agents, rooms and groups. You put it in your order, and new messages move no row. New agents and rooms come in at the top. **New** adds an agent, a room or a group, and a thread with [Show threads as tabs](#show-threads-as-tabs) off.

- **Move:** drag a row, a group heading or a pinned tile with the mouse. On a touch screen, hold the item for a moment, then move your finger. You can also press Option+↑/↓, or use **Move up** and **Move down** in the row menu.
- **Menu:** right click a row, a group heading or a pinned tile. On a touch screen, hold the item and release without a move. With a mouse, **⋯** also shows on the row.
- **Group:** drag an agent or a room into a group, or use **Move to group** in its menu. **Ungroup** leaves the items at the place of the group.
- **Pin:** use **Pin** in the menu of an agent, a room or a group, or drag it to the top. **Unpin** puts it back at its old place. A click on a pinned group opens its page.
- **Open and close:** the arrow of a group heading opens and closes the group in the list.

### Group page

A click on a group heading or on a pinned group opens `/groups/<groupId>`. The page shows all items of the group in their sidebar order, with the pinned ones. Each row shows what the item is, its last message, the unread dot, and the time or **Working**. A click opens the same place as a click in the sidebar. A group of another person and a deleted group both show "This group is gone". The page needs Natural conversations.

**Add** has the entries of the **New** menu, so a new agent, room or [thread](#show-threads-as-tabs) goes to the top of this group. **New agent** shows only if you can create agents. Under **Move to this group**, find an item of your sidebar and click it. It goes to the top of the group, out of its old group and out of the pins. **Ungroup** on the open page takes you to the first item of the group, or to the home page. On a phone, the button at the left of the header opens the list.

The gateway saves the order for each person, so it is the same on all your devices.

### Items of extensions

An agent with `hiddenFromSidebar: true` in its `agent.yaml` has no row, tile or place in a group. It does not light the dot on **Chats**. It stays in the Agents page, the settings, the search and the agent pickers, and its threads have their rows. **Project Lead** has this field from its creation.

With Natural conversations on, [items of extensions](extensions.md#sidebar-items) on this gateway and on [linked gateways](linked-gateways.md#extension-items-of-a-linked-gateway) are in the same list and on the group page. A linked item has the name of its gateway, as `@Mac-Studio`. You move, group and pin them like an agent or a room. A row has the icon of its type, the title and a time. The unread dot and the spinner are what the extension says. An item with a [question that waits](extensions.md#a-question-that-waits) keeps the dot until the question has its answer, also after you read the chat. A screen reader hears "Needs you". A closed group shows that dot in place of the spinner, and says how many items need you. The row of the open chat has no dot, and the dot on **Chats** does not change. The row menu has **Rename** and the actions of the extension. An action with a question asks first. **New** and **Add** have the entries of extensions. When several gateways have an entry, the menu asks for one: **This computer**, then the linked gateways. While you view the app as another person, there are no entries, no **Rename** and no actions.

A click opens `/items/<extension>/<type>/<id>`: the page of the item in the main area. An entry opens `/items/new?entry=<page path>&group=<group ID>`, with the group only from **Add**. For a linked gateway, the addresses are `/items/<gateway>/<extension>/<type>/<id>` and `/items/new?entry=<page path>&gateway=<name>`. The header of a linked page has the gateway name and **Reload**, for a page that expired or did not load. An item or entry that the gateway does not list shows "This item is not available". An open page stays when its extension or its gateway misses one read. While an extension does not answer, or you have linked items or a linked gateway that does not answer, Mage reads again every 15 seconds. It hides the items that do not answer. They come back to their old places.

### Page of a list

A [list item](extensions.md#a-list-item), such as **Projects**, is one entry for all gateways, without a gateway name. It has the dot while an item of its list has a question, also while its page is open. You pin, move and group it like each other item.

Its page is at `/items/<extension>/<type>/<id>`. Mage draws it from the sidebar items, without a frame. The header says how many items need you (not on a phone). On **Projects**, the header also has [**New project**](#new-project). With no project, the button is also below **No projects yet**. When a gateway did not answer, only the header has it. The sections are **Needs you** and **Other projects**, or **All projects** without a question. Each row has the title, `@gateway` for a linked one, the question or the last message, the lead, the tasks and the running workers. The last column has a pill for an item with `pills`: the first one, and "+1" for each more one. A long text is cut, and the number stays. When the page is 720 px wide or less, the pill is below the other content of the row, at the left edge. A click opens the chat. While a gateway does not answer, its rows are gone. The page stays, and with no row it says which gateway did not answer. On a phone, the back arrow of the chat of an item opens this page.

### Chat of an item

A chat whose agent and thread are those of an [item that opens a thread](extensions.md#items-that-open-a-thread) is the page of that item.

- The header has the icon of the item, its name, `@gateway` for a linked one and `Led by <agent>`. The browser tab has the name. There are no thread tabs, thread menu or agent panels.
- The header of a project shows the model ID and the thinking level of its Lead after `Led by <agent>`, for example `claude-opus-5-5 · High`. A CLI has its name first. `(default)` means that the project follows its lead agent. A click opens **Model & thinking**. On a phone, it is an item in the More menu. **Save** applies from the next message. **Use <lead>’s default** and **Save** remove the setting of the project. An archived project has no control. While you view the app as another person, the control is disabled.
- Each reply has the avatar and the `role` of the item, or else the name of the agent. It shows again above text that follows worker rows. The message box says `Message the Lead…`.
- Subagents are called workers in the strip, the rows and the reports.
- A `panel` of the item has one button. On a desktop it opens at half of the chat area, where the chat keeps at least 480 px beside a project Board. Drag its edge or use the arrow keys to resize it, and double-click the edge to reset it. It has no title row. It covers the chat on a phone. See [Project board](#project-board) for the Projects opening rules. Device access and Agent Conversations open from their cards and rows. The **Full access** warning button stays.
- The panel button has a dot while the item has a `question`. The desktop tooltip shows the text.
- On a phone the page of the panel draws the only row, and Mage puts the close button at its right end.
- The page can [open the log of a worker or send you to the message box](extensions.md#messages-of-a-panel-page).
- The log of a worker has a back button with the name of the panel, such as **← Board**. It shows the panel again. The **×** button closes the side panel.
- A log of a worker or of a subagent opens at its latest entry and follows new entries while you are within 64 px of the end. After a scroll up it stays in place, and **Jump to latest** returns to the end.
- On a phone the header has a back arrow to `/` and a More menu with Device access and Reply sound.
- On a direct link, the header and transcript wait until the thread list has the thread or the items answer. When the items cannot be read, the page is the thread page of the agent until a later read has the item. A page stays while its gateway or extension misses a read.

### Project board

An empty project chat shows its name and the Lead’s avatar. The message box says **Message the Lead…**.

- The **Board** panel opens on a desktop if at least 480 px remain for the chat. The browser remembers when you close the panel for that project. A panel named in the address takes priority. On a phone, use the **Board** button.
- The panel starts on **Files** if there are no tasks, or **Board** if there are tasks. The first task can open **Board** once. Mage keeps your tab if you select a tab or open an editor.
- Both tabs show the project folder if you can choose folders. **Copy folder path** copies the displayed path without the linked gateway name.
- **Board** groups tasks by state. A task with a worker opens its log. A PR link opens a new tab. On a phone, a question has **Answer in chat**.
- **Files** shows rules and notes. Use **Add** or **Edit** to change either file. Use **ask the lead agent** to focus the message box without adding text.
- The panel reads data every 5 seconds while visible. If a file changes during your edit, use **Use new version** or **Save mine**. If you leave with a draft, Mage asks before it discards your changes.
- After 8 hours, close the panel and open it again for a new session. A linked panel also stops when your gateway restarts. A linked panel uses the system theme.

### Instructions passed on to a project

An agent passes an instruction to a project with `project_send` (see the [Projects extension](../packages/extensions/projects/README.md)).

- **In the chat of the sender**, one line below the activity of the reply says `Sent to <project> · <summary> · Open project`, with the time of the send. A long summary is cut with "…". **Open project** opens the chat of the project, on the same gateway as the chat you are in. A room shows the line without **Open project**, because only the owner can open that chat. A repeated send that stored nothing has no line, and a failed one shows as a failed step.
- **In the chat of the project**, the message is on the left, with the picture and name of the agent, `for <person>` and the time. An agent that your agent list does not have gets the default picture.

### What woke a project

A schedule or a webhook wakes a project (see [Triggers](../packages/extensions/projects/README.md#triggers)). In the chat of the project, this message is one closed line and not a bubble: the icon of the kind, the label, `woke this project`, the short text of the filter script if there is one, and the time. Click the line to read the full text that the Lead got, as plain text. While it is the newest message, the sidebar and the Projects page say `<label> woke this project`. The line is the same for a project on a linked gateway. An older gateway shows the message as a bubble.

### Show threads as tabs

**Show threads as tabs** is in Settings > General, under **Natural conversations**. It shows only with Natural conversations on, and it is on by default. The gateway saves it for each person. Another open browser gets a change after a reload.

With the setting off, each open thread of an agent or a room is its own item in the sidebar:

- **New thread** is the first entry of **New** and of **Add** on a group page. It asks for an agent with continuous sessions or a room. With more than 6 of them, a field searches by name. **New thread** is also first in the row menu of an agent or a room, at the foot of the **Threads** menu and, on the desktop, next to **Threads** in the header.
- **New thread** opens a draft on the page of the agent or room, and the composer has the focus, except on a phone. Your first message creates the thread, opens it and adds its row, which is **New thread** until the message names it. The row is at the top of the list, or first in the group from **Add**.
- A draft has no row, and nothing is saved until you send. To leave it, click its agent or room in the header or in the sidebar. Its text and files stay while you are on that agent or room and its threads, and **New thread** there brings them back. They are gone when you go to another agent, room or page, or reload.
- **Rename** in the row menu of a thread edits its name in the row, with at most 80 characters. A **Can chat** member of a room has no **Rename** on its threads. An admin who views the app as another person has no **New thread** and no **Rename**.

- A thread row shows the avatar of its agent, or a thread icon for a room, then the title and the time or the unread dot. A spinner shows while it works. Point at the row to see the agent or room, the linked gateway and the last message.
- You move, group and pin a thread like an agent or a room. A pinned thread has a small thread badge. The group page shows with whom or in which room it is, and its last message.
- An agent row and a room row show only the state of Main or of the room itself. A click on an agent opens Main.
- The agent, room and thread pages have no tab bar. A thread header shows its agent or room, which you click to open it, then the title. The **Threads** button in the header of an agent or a room lists open threads under **In the sidebar** and closed ones under **Closed**. It also has search, **New thread** (which opens a draft), and delete for closed agent threads. The gateway deletes only closed threads.
- **Close thread** is the last entry of the row menu of a thread, and a button at the right in the header of an open thread. A closed thread leaves the sidebar. If you reopen it from the **Threads** menu, it is a new item at the top. After a close of the thread on screen, the page shows its agent or room.
- A message after the close has **Undo**, which puts the thread back at its old place, in its group and in the pins. The message stays for 6 seconds, and longer while the pointer or the focus is on it. Command or Control + Z does the same, except in a field with text. An agent thread without a message is deleted on close, so its message has no **Undo**.
- A thread that still works does not close, and a message says whom to stop. An admin who views the app as another person cannot close a thread.

A switch back to tabs, and off again, puts each thread at its old place. With tabs on, a group that has only threads says "Only threads here, shown as tabs".

A linked gateway of version 0.34 or older sends no thread list. A linked gateway with Natural conversations off sends none too. Its agents and rooms keep their tabs, and their threads are not items. While a linked gateway does not answer, its threads leave the list and keep their places.

Agent and room rows show the time of the last message. A dot takes its place when there is something unread. Messages in threads do not change the time of a room. A room of an older linked gateway shows no time.
Local and linked agent rows show a Nova orb and the name of the active thread
while an agent works. When the turn ends, the row shows the latest message time
and a plain-text excerpt from Main or the newest thread reply. A row with an
unread reply in Main or in an open thread gets a dot and full-contrast text, and
can show the dot and the orb at the same time. The collapsed Chats icon shows a
dot when any agent has an unread reply. Thread tabs show the same dots and orbs.
Open a conversation to read it: the other conversations keep their dots. A read
on one device clears the dot on your other devices. The conversation on the
screen has no dot. A row of an agent on a linked gateway of version 0.34 or
older follows one mark for the whole agent, and its thread tabs have no dots.
With reduced motion, the orb is still and the row updates immediately. The chat
sound toggle also controls the continuous-session finish chime.

Use **+** or **Threads → New thread** to open a draft at the right of the tab
bar. Sending the first message creates the thread. Closing the draft leaves
the closed-threads list unchanged. Switching agents or reloading discards the
draft.

Reopened threads appear at the right. Drag a thread tab or press
**Ctrl+Shift+Left/Right** on a focused tab to move it. Main stays pinned first.
The agent's gateway saves the order for web and desktop, including linked agents.

Main opens at the latest messages. Scroll up to read earlier pages. A Cmd+K
message result opens its surrounding messages and briefly highlights the match.
Share or bookmark the same position with `/chat/<agent>#m=<id>`. A missing
message link shows a notice and opens the latest messages.

Scroll in either direction from an older window. **Jump to latest** returns to
the live end and counts new user and assistant messages seen while you read
earlier pages. Sending a message also takes you to the live end.

A dashed **Context compacted** row marks where the model's context was
compacted. Hover or focus the row for the reason and the number of older
requests carried forward. Earlier messages remain readable.

The chat header's settings menu holds **Agent settings**, **Set as default agent**,
and, for saved multi-user chats, **Share link**, in that order, with icons and the
sidebar context-menu styling in both themes. It opens without hiding the chat while
sharing or preference requests load. Agent settings keeps Back navigation to the
current chat; project chats and the known accessible default agent hide the
default-agent picker. Sharing copies the link; the menu then offers **Copy link** and
**Revoke link**. Revoking takes effect immediately, and sharing again creates a
new link.

Anyone logged in to the same deployment can read a shared link, including users
without access to its agent. Logged-out visitors return to the link after login.
The **Shared, read-only** page shows the full persisted conversation, tool calls
and tool output; reload to see later turns. It has no composer or chat actions.
Files and attachments show names only, without previews or downloads, and app
views show a placeholder. Unknown, revoked or deleted chats show
“This link is not available.” Sharing never changes the agent's context.

Agent-sent PNG, JPEG, GIF and WebP files show lazy previews up to 400px high,
above their original download cards, both live and after reload. Click a preview
(or use Enter/Space) to open the image fitted to the viewport, with its filename
and Download link. Escape, Close and clicking the backdrop dismiss the viewer;
keyboard focus stays inside while open and returns to the preview on close.
Failed previews fall back to the card. SVG, other formats, inbound uploads and
older files stored with a generic MIME type keep their existing presentation.
All previews and downloads use the existing authenticated media route.

### Mention an agent in a direct chat

In a Natural conversations chat, type `@` or press the @ button. The picker lists the agents that the current agent can ask. A hint names who the agent will bring in. In the sent message, the mention shows as a pill with the name of the agent. There is no picker when the list is empty or the gateway does not offer it.

### Open loops

In Natural conversations, the rail item **Open loops** is above **Chats**. It opens `/open-loops`. The page shows the items of this gateway and of each [linked gateway](linked-gateways.md#open-loops-of-a-linked-gateway) in the same sections and in one order. Each action goes to the gateway that owns the item.

**A gateway that does not answer:** the page shows the other items and a note under the header. The note names the gateway and, for up to 3 known agents, the agents whose items are missing. **Try again** reads that gateway at once. A gateway without this list shows that it needs an update. The open item and unsent text stay. An action on such a gateway says `The gateway “<name>” did not answer.` A slow gateway delays only its own items.

- **Waiting for you** comes first. It has one row for each agent question that you did not answer, with a due date or the age of the question. [Unread loops come first](#read-and-unread-loops), then items with a due date, then the longest wait. After 10 rows, **Show more** shows the rest. A conversation that only waits for you is not also in **New replies**. A loop of a disabled or deleted job stays here.
- **New replies** has one row for each conversation (Main, private thread, room, room thread) with an unread agent reply.
- The working row names the agents with a live run. Open it to see where each agent works and on what.

The page shows only what needs you. It does not show quiet items:

- A quiet thread stays open in its agent or room.
- A memory loop that waits for nobody, or for another person, is in the [Memory panel](#open-loops-in-the-memory-panel) of its agent.
- A posted item that does not wait for you shows nowhere in the app while it is open. After a withdraw, it is in **Closed by agents**.

A row that is open, or that holds unsent text or files, stays in its section when its item becomes quiet. It leaves when you close the row, or send or clear the text.

**Memory loops:** an agent keeps open loops in memory. A loop that needs your answer is in **Waiting for you**, with its question, its due date or age, and **<agent>’s memory**. An open row shows the note of the loop and a link: **Open chat**, **Open room** or **Open runs**.

- A reply goes to your Main chat with the agent, also for a room or a team loop. It has your text, then the question or title, the note and a link.
- After a reply, a loop that waited for you is closed. A loop for which the agent asked once to close or keep it stays open: reply "keep" to keep it, or "close it" to let the agent close it.
- A redirect starts a new thread that quotes the loop, and closes the loop.
- **Close loop** closes the loop in the memory of the agent. **Undo** puts it back. In a room or a team, the change applies to all people who see the loop.

**Posted items:** an agent can [post a question or a loop](api.md#posted-items). It looks like a question from a chat. An item without a chat names its source in place of the chat, and the open row links to the source in a new tab. Your message to its agent has your text, then a quote of the item, its source link and its key. A name in the quote starts no other agent. The first answer to an item without a chat starts a new thread, and later answers on that item stay there.

A row of **Waiting for you** or **New replies** opens with a reply box. The reply goes to the Main chat, private thread, room or room thread of the item. In a room, the page puts the mention of the agent in front when your text has none. A closed private thread reopens. **Enter** sends, **Shift+Enter** adds a line, and **Escape** collapses the row. `/stop` and `/abort` work in the chat only. An impersonated session cannot send.

**Pages:** a question can come with a [drawn block](#drawn-blocks) that has a `Button`. Its row has a **Decide** button, which opens the item with the page. The item shows the question, the text with the page, the reply box (**Or answer in your own words…**) and the links. It does not show your request, and on a desktop the row keeps the focus. The open item draws the blocks of every reply, also in **New replies**. A question of a room or a room thread has **Decide** too. Project tasks and memory loops show text only, with no **Decide**. A block that cannot be drawn shows the fallback line, and the item looks like other items.

A press on the button sends one sentence to the agent of the item, also when the picker names another agent. Text and files in the box are not sent. For a page in a reply, the press counts as the [answer in the chat or the room](#drawn-blocks), with the values of the page. An answer to a room page goes to the room under your name. Any member can answer. The first answer takes the question out of Open loops for each person who has it. A reply in **New replies** with an answered page shows **Answered by <name>**. For a posted page, the message has the sentence and then the plain text of the page as a quote, and an item without a chat starts a thread. **Already answered in the chat**, or **Already answered in the room**, shows when the page has an answer already. Then no message goes out and the item leaves. A posted page in a room goes out as a typed message with the quote, and has no saved answer. If the send fails, the row comes back with your choices and the error below the button.

Your choices stay when the row closes and opens. When the agent posts a new version while a block is open, the shown version stays and **Updated, reopen** shows above it. Your answer goes to the place of the shown version. A reopen shows the new version with its start values. A new source link counts as a new version. When the new version is in a room and you typed your text before that, the first **Send** sends nothing. It says that the question is now in the room, and a second **Send** posts the text there. A quote of an item, also for a redirect to another agent, has plain text in the place of a block. During impersonation the controls and the button are off.

**Send:** the page does not wait for the gateway. The row shows a full check and **Sent** at once, then it collapses. No other item opens. The next row gets the keyboard focus and stays closed. The message goes out in the background. A redirect works in the same way.

**A send that fails:** the row comes back in its place with your text and the reason. A retry of the same text to the same agent gives one message only.

- When the row is still open, it stays open and you can change the text.
- When you are in another row, the failed row stays closed with **Not sent**, and a message gives the reason. The focus does not move. The row opens again only when no other row is open, above phone width.
- When you left the page, a message says so. The row and your text are there at your next visit. A reload clears them.

Unsent text stays while the page is open, and its row stays in its section. The text of a failed send also stays when you leave the page.

**Redirect:** the **To <agent>** button of a reply box picks another agent, among those with continuous sessions. An agent of a linked gateway is in the list only after that gateway gave its Open loops list. When two agents have the same name, the linked one shows `@<gateway>`. The send then starts a new thread with that agent. The thread has your text, a quote of the last exchange and a link to the source. The item leaves the list, the source thread stays open and gets no message.

**New task:** the **New task** button, or **N**, opens a box at the top. Pick the agent (the main agent comes first) and send. The task starts in a new thread. **Cancel** and **Escape** close the box and keep the text and the files.

Add files to a new task with the paperclip button, or drop them on the page while the box is open. Each file shows above the text, and **X** removes it. You can send files without text: the message is then `Attached file(s).`. The file types and the 25 MB limit are those of the chat. After a failed send, the text and the files stay. A linked gateway must have this version to take files.

**Files in a reply:** the reply box of an open row, and of the full-screen item, takes files in the same way, also without text (`Attached file(s).`). The agent gets the text and the files in one message. In a room, the files also go to the room files. A drop goes to the open row under the pointer, or to the New task form; elsewhere it goes to the one open form, or to New task when both are open. The drop line shows above the form that gets the files. Unsent files keep their row in its section. A failed send keeps the text and the files, also over a page change; a reload clears them. A posted item without a chat and a reply to another agent start a thread with the files, so a linked gateway needs the version of the New task files for these two.

Above phone width, a row opens in place with the last exchange and a link to its chat, thread or room. A question row shows the exchange that asked it, then the question. An open row marks only its conversation read. A reply row leaves **New replies** when you close it. A question row stays until the question has its answer.

**Close** takes an item off the list: the circle on a row, or **Close thread** or **Mark handled** in the open row. The close of a thread item closes the thread, with all its items. A room thread closes for all members. A Main or room item is only marked as handled, and its chat stays as it is. A question of a thread that is already closed is also only marked. A question of a hidden thread, such as the thread of a project, offers **Mark handled**, and the thread stays open. A close waits for the gateway. Then the row says **Closed**, or **Handled** when the item is only marked, on each row of a closed thread. The rows collapse, and the rows below slide up. A close in a thread with a send that runs starts after that send, and does not run when the send failed. A failed close keeps the row and says why. With reduced motion, the word shows and nothing moves.

After the close of an open row, no other item opens. The focus goes to the row below in the section, which stays closed. After the last row, it goes to the first row that remains in the section. A focus that you moved elsewhere stays there. A row that you opened meanwhile stays open. The message at the bottom stays for 6 seconds and offers **Undo**, which also reopens the thread. A handled item comes back only when a new reply gives a new item.

Keys: **J** and **K** move over the rows, **Enter** opens, **U** switches a waiting loop between read and unread, **E** closes, **N** starts a task, **Escape** collapses the open row. **Command+Z** or **Control+Z** undoes while the message shows.

The header counts the questions and memory loops that wait. A dot on the **Open loops** rail icon shows on every page while one of them is [unread](#read-and-unread-loops). Without a `maintenance` model, the page says that question detection is off, and the header still counts posted questions. An impersonated session marks nothing. The page reads the list again on agent or room activity, on focus and every 15 seconds while it is visible.

#### Read and unread loops

A loop in **Waiting for you** can be read. It stays open, in the list and in the count, but it has no dot and its question is gray. The state is yours, on the gateway, so your phone and your desktop agree.

- An unread loop has its question in medium weight and an orange dot under the time.
- Opening a loop reads it. The mark waits while the browser tab is hidden.
- Click the dot, or press **U** on the row, to switch a loop without opening it. On a read row, a gray dot shows under the pointer or with the keyboard focus.
- **Mark as unread** in an open loop, and **U** there, close the loop and mark it unread.
- A read loop becomes unread again when the agent asks again or changes the question, and when its due day arrives. A longer wait does not do it.

The page places the rows once for each visit: unread first, then due date, then longest wait. A mark or a new text moves no row. A loop that arrives later goes to the end. A new visit starts when you open the page, or when you come back to its browser tab with no loop open.

The header says how many loops are unread, for example "5 items wait for your answer, 2 unread." or "nothing unread." The section head says **Unread first** when the rows were placed with unread loops before read ones.

On a phone, a tap on the dot reads the loop. A read row has no dot there: open the loop and use **Mark as unread**.

**Closed by agents** is the last row, and it is closed at each visit. It counts the items that agents and their memory keepers [closed](api.md#closed-by-agents) in the last 7 days, newest first, from this gateway and the linked ones. It also says how many were closed without your answer. Open, each item shows who closed it, when and why, with **Reopen**. **Reopen** puts a question, a posted item or a memory loop back in its section, and reopens a thread. When the item has a row in **Waiting for you** or **New replies**, the page opens it. When the reopened thread has no row, a question or a posted loop of that thread with a row opens. Else a message says where the item is, with a link:

| Item | Message | Link |
| --- | --- | --- |
| Memory loop | Reopened in <agent>’s memory | **Open memory** |
| Thread | Thread reopened | **Open thread** |
| Posted item | Reopened. It does not wait for you | **Open chat**, **Open room** or **Open thread** |

A failed reopen keeps the item and says why. **Reopen** is off in an impersonated session. **J**, **K** and **E** skip these items.

**Phone width** (768 px and below): the page title and **New task** are in the top bar, and the summary line stays below it while the list scrolls. A tap on an item opens it full screen, as a dialog:

- The bar has **Back**, the position in the section ("1 of 27"), **Previous**, **Next** and the close action. **Previous** and **Next** stop at the ends of the section.
- The agent, the place and the age come next, then the exchange and the links. A memory loop or a posted loop shows its text as a title.
- The reply box stays at the bottom, above the on-screen keyboard.
- An item with a page shows the question as its title. Its reply box is below the page, in the same scroll area, so it does not cover the button.
- After a reply or a close, the bar shows the check and the word in place of the close action. Then the list shows. No other item opens, and the row below gets the focus.
- A reply that you open here stays in **New replies** until you go back to the list, so **Previous** can return to it.
- **Back** or **Escape** shows the list at the same scroll position. Unsent text stays.
- The focus goes to **Back** when an item opens, and stays on **Previous** or **Next** after a step. **Back** gives it to the row.
- The message with **Undo** shows above the reply box. Over the list, it is at the top.

### Agent Conversations

In Natural conversations, the rail item **Agent Conversations** follows **Agents**. It opens `/agent-conversations`. The page lists the conversations in which one of your agents asked another. The item is hidden while Natural conversations is off or the Agent Conversations feature is off.

`/settings/agent-conversations` and `/settings/admin/agent-conversations` (superadmins, `?gateway=<name>` for a linked gateway) set the **Hop limit**.

While the feature is off, on the gateway that serves the chat or room:

- `/agent-conversations` shows the history under the line "Agents can't ask each other right now." People who can change the switch also get a link to Features.
- A direct chat has no mention picker and no mention button. Rooms do not change.
- The panel button shows only while a run works or waits. Past runs keep their **Open conversation** link.
- A gateway that did not answer does not count as off.

- **Conversations** shows running conversations first, with a tree that gives the status of each run. Ended conversations are grouped by the day of their end.
- **All runs** shows a table with From → To, Task, Status, Started and Conversation.
- The agent button and **Find a run** filter both views. The search covers the task, the agent names and the conversation title.
- The URL keeps the view, agent and search, for example `?view=runs&agent=pom&q=crash`.
- Each entry, tree row and table row is a link to the conversation page. A tree row and a table row select their run.
- The page updates live. **Load more** reads older history.
- When the list is 760 px wide or less, it uses the phone layout.

The Agent Conversations panel has a link to all runs of the chat agent, such as **All of Pom's runs**. The link opens the table. The chat of a linked agent has this link too.

##### Conversations of linked gateways

The page also lists the conversations that started on linked gateways, in one order by time.

- The local list shows at once. The entries of a linked gateway show when it answers.
- Each conversation and each run shows once. The whole conversation of the home gateway replaces the local part.
- Search, the agent filter and the numbers under the title cover all gateways. The agent menu shows `@<gateway>` after the name of a linked agent.
- If a gateway does not answer, the page shows **Couldn’t load conversations from Mac-Studio.** with **Retry**. The loaded entries stay, and their live runs show as offline. The page tries again each 5 seconds while something is live, else each 30 seconds.
- A gateway without this feature, or a removed link, has no entries and no error line.
- An entry of a linked gateway opens `/agent-conversations/<id>?gateway=<name>`.

A scheduled job or a webhook can start a conversation. Its entry and run detail show **Schedule** or **Webhook** in place of a person. The entry shows the schedule or the webhook name, and it links to the run page.

The run page of that job or webhook shows **Open conversation** if the run asked at least one agent that you can see. The link opens the conversation page, and an "Asked" row opens that run there. A run page of a job or webhook of a linked agent has no link.

While a job runs, its run page has **Stop** in place of **Run now**. Stop ends the job run and all runs below it. The button is absent while the check script runs.

#### Conversation page

`/agent-conversations/:id` shows one conversation: the request, then each run nested below the run that asked for it, with task, status and reply.

- `?run=<run ID>` selects a run. `?run=first` selects the first agent. Without `run`, the page selects the run that needs your OK, else the first working run, else the first agent.
- In a wide layout, the run detail opens beside the outline and the selection replaces the history entry. When the page without the 420 px panel is 760 px wide or less, the page only highlights the default run. A tap opens a bottom sheet and Back closes it.
- The page updates while a run or the first agent is live. **Stop conversation** asks for confirmation, then stops all runs.
- A request that needs your OK shows its card in the detail of the run that asks. A card for an addition to a request also shows in the run that asks.
- A conversation that a job or a webhook started names the schedule or webhook in place of a person, with a link to its run page. **Stop conversation** also ends that job or webhook run.
- A conversation that started on a linked gateway reads from that gateway, the home gateway. It shows the request, the place, the first agent and the summary. **Stop conversation** stops the runs on both gateways, and the approval card works there.
- The run of an agent on this computer is read and stopped on this computer. Its path and hop line use the names of the header.
- In a room of a linked gateway, the room host reads and stops all runs.
- A run that the home gateway no longer shows is removed, with its steps.
- If the home gateway does not answer, the page keeps what it loaded and shows **Couldn’t load this conversation from Mac-Studio.** The live runs of that gateway show as offline, also in the Timeline.
- A local part of such a conversation has no **Stop conversation** until the home gateway answers.
- The web page of the linked gateway does not read your computer. It keeps its own look for a conversation that you started here.
- A room conversation opens for each person who can open the room, and names the member and the room, for example "Thinh in # Launch review". The room name links to the room. Only that member and the room owner have **Stop conversation**.

##### Timeline

The switch **Outline / Timeline** at the right end of the summary line changes the view. The browser stores the choice. The default is **Outline**. The address does not change. When the column is 760 px wide or less, the page shows only the Outline, and the switch is absent. The stored choice applies again in a wide column.

- The first lane shows you, or **Schedule** or **Webhook**. Below it, there is one lane for each run, nested as in the Outline. All lanes use one time scale.
- A dark bar is finished work. An orange bar is work in progress. A light bar is waiting. A light bar without words can be time that the gateway did not record.
- The words are in the bar when they fit. The words of the last bar can follow the bar. Otherwise, the tooltip shows them. The page never cuts a word.
- Arrows show when an agent asked another agent, and when a report came back.
- A dashed bar without fill is time in which the linked gateway of the run was offline: **Mac-Studio is offline**, or **Mac-Studio was offline** after its end. It replaces the work and waiting bars of that lane only. The lane has no orange bar while its gateway is offline.
- A lane opens the same run detail as an Outline row. Each lane gives the agent, the status and the duration to a screen reader.
- While the conversation is live, the timeline grows each second on the clock of the gateway.
- For a room conversation, the first lane shows the member who started it: **You**, or the first name. It has no last dot, because the answers are in the room.

**Open conversation** shows below the "Asked" rows of a reply and in the run detail of the panel. In the chat of a linked agent, the link names the gateway.

#### Runs on a linked gateway

A run of an agent on a linked gateway shows its steps and files in the run detail, as a local run does.

- The Outline row and the run header show `@<gateway>` after the agent name.
- In the chat of a local agent, the panel reads and stops such a run through its conversation. In the chat of a linked agent, it uses the agent routes.
- This gateway keeps the last known steps. If it has no steps, the detail shows the known "Asking" rows and says that the steps are not available.
- The detail shows the Full view only when the linked gateway also allows it.
- While the gateway of a live run is offline, the run status shows a wifi-off icon and `<gateway> is offline`. This status comes before **Needs your OK** and the elapsed time.
- While the gateway is offline, a note in the run detail gives the time it went offline. It also says what occurs next. **Stop** stays available.

### Rooms

### New project

**New** then **New project**, **Add** on a group page, or **New project** on the [Projects page](#page-of-a-list) opens the form. The entry and the button show when one gateway or more lets you start a project. They are not there while you view the app as another person. The form asks for a name, the gateway (only with a linked gateway, and nothing is picked at first), an optional folder (only when you can choose folders) and the lead. **Create project** makes the project on that gateway and opens its chat. From **Add**, the project goes to the top of the group. A linked gateway that does not answer stays a choice, with **Try again**.

Below the lead, **Model** and **Thinking** set what the Lead of this project runs on. They start with the setting of the lead agent, and you can leave them alone. A change of the gateway or of the lead removes your choice. A pick of the model of the lead agent, or the **Default** row of **Thinking**, makes the project follow its lead again. **Use <lead>’s default** does that for both. **Create project** does not wait for the model list. With a list that fails, the form says **Couldn’t load models.** and has **Try again**.

The folder box opens the folder picker for the chosen gateway. A line below a chosen folder tells if Mage makes it, if another project of yours works there, or if it is a Git repo.

#### Folder picker

The New project form and **Settings > Projects** use the same picker.

- It starts with your recent folders, then Home and the drives of the gateway. With a chosen folder, it opens the parent folder.
- Type a part of a name to search. Type or paste a path that starts with `~` or `/`.
- **New folder** and **Create it** choose a new path. The picker makes no folder.
- Keys: Up and Down move. Enter chooses or opens. Tab completes a path. Right opens. Backspace or Left in the empty field goes up. Cmd or Ctrl with Enter uses the open folder. Escape closes the name field, then clears the text, then closes the picker.
- A gateway that does not answer shows no folder, with **Try again**.

Rooms are in the one list of the sidebar. Use **New** then **New room** to create one and choose its gateway. If a linked multi-user gateway is available, it is selected by default. Pin a room from its row menu or from the Room panel to keep it at the top. A new agent or room shows first in the list. If a pin, move or group change cannot be saved, the row goes back and Mage tells you. While an agent works in a room or in one of its threads, the room shows a spinner on its `#`. An unread reply in the room or in an open thread gives the room a dot, also while the spinner shows. A closed group of agents shows the spinner, else the dot.

The owner renames a room with **Rename** in its row menu, also on a pinned tile. A text field takes the place of the name. Enter or a click outside saves, and Escape cancels. An empty name keeps the old one. The name has at most 200 characters. Everyone in the room sees the new name without a reload. It also works for a room on a linked gateway. If that gateway is too old, the old name stays and a message asks you to update it.

Mention a room agent in the composer to request a reply. Agents can mention each other too, and the runs that they start show in the room and on the Agent Conversations page. Open the mention pill to check its status or view the run, or use **View run** in the action row under an agent reply. Message actions show on hover or keyboard focus, and on tap without hover. The **Room** button opens people, agents, instructions, shared files, and notes. Owners can share rooms on multi-user gateways. In the Agents section, the owner has the **Agents can read your private chats** switch, off by default. Owners and editors can edit instructions and notes. A click on a file card, or on a file in the Room panel, opens the file beside the conversation. HTML previews are isolated from the app, and can load fonts, styles and scripts from jsDelivr, cdnjs, unpkg and Google Fonts.

#### Room threads

With **Show threads as tabs** off, a room has no thread bar, and you start and close a thread from the sidebar or its header, and rename it in its sidebar row ([see above](#show-threads-as-tabs)). The rest of this part applies to both layouts.

A bar under the room header holds the **Room** tab, one tab per open thread, **+** and a **Threads** menu. Every member sees every thread. **+** opens a Draft tab, and the first message creates the thread. **Reply in thread**, in the action row under any room message (a person's or an agent's), opens a thread from that message. The thread shows the source message, muted, above its feed. A message that already has a thread offers no second one. Once the thread has replies, a link under the source message shows who replied, the reply count, and either who is working or the time of the last reply. It opens the thread, and reopens a closed one.

A thread feed follows the room rules: mention pills with live status, the hover card, **Open run**, **Stop** for the run starter or the owner, and **Cancel request** for the message author or the owner. The Room panel then reads "Status in this thread". Threads take no attachments. A thread has its own read mark. Its tab has a dot while it is unread, and on a phone the Threads menu shows the dot beside its title. The Room tab has a dot for an unread room log. A chat also marks the open Main, private thread or room thread read by itself. Each tab keeps its own unsent text, and the open thread lives in the URL as `?thread=<id>`. An unknown or closed thread falls back to the Room tab.

A member who can write renames a thread: double-click its tab or press F2. Enter or a click outside saves, and Escape cancels. An empty name keeps the old one. The name has at most 80 characters. Everyone in the room sees it without a reload. A **Can chat** member gets no field. It also works for a room on a linked gateway. If the rename fails, the old name stays and a message says why.

Close a thread with the **x** on its tab. Closing is refused while an agent runs or a mention waits in the thread. A thread idle for 24 hours closes by itself, leaves one digest row in the room log, and moves to the Threads menu, which also reopens closed threads. The page re-reads the thread list on open, on window focus, on each room push, every 15 seconds and after each action. On a phone the tab strip shows only the Room tab and the open thread, the Threads menu lists every thread (open and closed, the open one checked), and the header names the open thread.

## Dashboards in chat

Successful `dashboard_create` and `dashboard_update` calls show the dashboard
under the tool call. Use **Expand** to open it beside the conversation, **Collapse**
to return it inline, or **Open** to view its page in a new tab. Live creates and
updates automatically open the panel when the viewport is wider than 768 px and
the chat row has at least 726 px for a split. Updates of the same dashboard reload
its view; different dashboards keep separate views. Reload and old sessions replay
saved views without automatically opening the panel. No apps origin is needed.

The dashboard page, the agent's **Dashboards** tab and the **Dashboards** page
rows (**Ask <Agent>**) offer the chat only when you have access to the dashboard's agent. Creators
return to the conversation recorded at creation if it still exists; everyone
else starts a fresh chat with that agent. Missing original conversations and
older dashboards also start fresh chats. The dashboard opens in the panel,
including the overlay on narrow screens, and stays open after the first message.
The dashboard page's Chat link opens a new tab and is hidden inside a chat frame.
Shared dashboard access alone does not grant chat access; creators who lose agent
access can still manage their dashboards but see no Chat action.

Dashboard frames use their existing `/d/<id>` access checks and published/draft
rules. Scripts run in an opaque sandbox without access to the chat's storage.
Opening a chat from a dashboard does not tell the agent which dashboard you opened;
name it in your message when asking about it.

## MCP App views

`send_file` uses the built-in `mage` file viewer without requiring `mcp.json`.
It displays HTML, sanitized Markdown, images (including SVG as an image), text
and code, PDF pages, pretty JSON and CSV (first 500 rows). Unsupported formats and files
over 10 MB show name, type and size. An optional `title` accepts up to 200 characters.
HTML runs in a nested opaque sandbox: scripts from jsDelivr, cdnjs and unpkg,
plus Google Fonts are allowed; fetch, XHR and WebSocket connections are blocked.
Anchors scroll inside reports; only HTTP(S) links open externally. A failed
capture or unavailable apps origin preserves the existing file card.

PDFs (including generic-typed `.pdf` files) render at the view width and screen
pixel density, with accessible page names. Only the first 50 pages render; larger
documents show the total and a reminder to download all pages. Invalid, damaged
or password-protected PDFs, missing bytes, and PDF.js load failures (10-second
deadline) fall back to the file card; the header's Download remains available.
PDF search, zoom and text selection are not supported. External fonts, CMaps
and Wasm decoders that require connections are unavailable under the sandbox CSP.

Markdown Mermaid fences render as diagrams; broken blocks keep their source.
PDF.js 5.4.624 and Pele 1.9.0 load from jsDelivr inside the opaque report frame,
which also renders sanitized Markdown with the existing typography, anchors,
links and height bridge. Plain Markdown loads no CDN script and works offline.
Diagrams and PDF pages need CDN access; third-party code never runs in the
bundled viewer frame. File views refuse `ui/message` and
`ui/update-model-context` and advertise neither capability; other MCP Apps
retain their existing message and context support.

File views show the title (or filename), type, size and **Download** for the
original file in their header, inline and in the side panel. Different filenames
get separate views; sending the exact same filename again updates its view and
shows **View updated** on the later row. Filenames are basenames, so files with
the same name in different directories share a view.

Markdown files also have **Copy** in the header, before Download. It puts the raw
file of the shown version on the clipboard. A check and "Copied" show for 1.5
seconds. A failure shows "Could not copy the file".

Once a file view loads, **Open in new window** opens its currently shown file on
the separate apps origin, in an app window on desktop or a new tab in the
browser. Markdown opens as a formatted page in a 720 px column, never as source.
The page has the file name as its title and follows the light or dark setting.
Its sandbox runs no script from the file: only its own nonce script and the
Mermaid library from jsDelivr, with `data:` images and fonts and no connections.
`http` and `https` links open outside the document. Markdown above 10 MiB does
not open ("Could not open the file"). HTML opens as a page, PDFs in the browser's PDF viewer,
and PNG, JPEG, GIF, WebP and SVG as images. Text, code, JSON and CSV open as plain
text. Unsupported formats have no Open button. Download stays
available for every file. If a new tab is blocked, allow pop-ups and try again;
request failures show a short status in the header.
An open request times out after 15 seconds and closes its blank tab; the file
view, Download and chat remain usable while it waits.

An opened HTML report keeps the report's CDN rules and blocked fetch, XHR and
WebSocket connections, in an opaque sandbox without access to apps storage.
Its links and fragment anchors work natively; external links navigate that tab.
Tabs have no opener or referrer. Their bearer URL expires after one hour and
is invalidated when the session is deleted.

An outbound file card hides only after its view delivers that file's data.
Loading, failed capture, unavailable origin and view errors keep the card,
including supported inline image previews. A successful update restores the
older version's card and hides the newer version's card; a failed or timed-out
update keeps the old content, header and Download while the newer card stays
available. Expand/Collapse keeps the shown file's card hidden through remount.
Reload and old sessions show cards first, then hide them as their views load.
Uploaded files keep their existing cards. Production chats require a reachable
HTTPS `apps.origin` on a separate hostname; without it all file cards remain.

MCP App tool calls appear as their own rows in the main chat, in simple and full
mode. The row starts with "Loading view…" and stays visible when surrounding
activity collapses. Non-file headers identify the server and "MCP App". The view's
inline height is clamped to 40–800 px. Ordinary tools keep their existing groups.

Use **Expand** in the view header to open one side panel beside the chat; the
composer stays usable. Drag the panel's left edge to resize the split. The panel
covers the chat at viewport widths of 768 px or less, or when the chat area cannot
fit a 320 px panel, a 400 px chat and the 6 px handle. Opening another view adds
and activates a tab; opening an existing view activates its tab. One open view
has no tab bar. With two or more, tabs show the view icon, title and close button.
Switching tabs keeps inactive views mounted, preserving their iframe state.
**Collapse** or a tab's close button closes only that view and returns it inline;
closing the active tab selects its right neighbour, or its left neighbour when
none is to the right. Closing the last tab closes the panel. Expand and Collapse
reload that view once, so unsaved state can be lost. Panel width and iframe-internal
state are not saved across page reloads.

Open tabs, their order and active selection are saved in sessionStorage for each
agent and concrete chat session, separately in each browser tab. After history
loads on a wide layout, saved tabs reopen in order; an explicitly linked dashboard
stays active alongside them. Views absent from the loaded history are skipped: only
the last 100 messages load initially, so older views are not restored and loading
earlier messages does not reopen them later. Dashboard-link frame tabs need no
history entry. Narrow layouts (viewport <=768 px or chat row <726 px) skip restore
to keep the chat visible. Unavailable or invalid storage never blocks the chat.

Use Left/Right arrows to switch tabs, or Home/End for the first/last tab.
Ctrl+Shift+Left/Right moves the focused tab one place and keeps focus on it.
Drag a tab's title to reorder it; a marker shows the drop position. Reordering
moves only the tab buttons, keeping every view mounted in place without reload.
The tab bar scrolls horizontally when needed, including in the narrow overlay.

HTML, Markdown and PDF files sent during a live turn automatically open the
panel when the viewport is wider than 768 px and the chat row has at least
726 px for the split. A later document opens a new tab; a re-send of the same
filename updates and activates its existing tab. Live dashboards follow the same
rule. History replay and reconnect do not auto-open new tabs; reload restores
only saved tabs on wide layouts. Images, text, data and external MCP Apps stay
inline unless explicitly expanded or restored. The compact
file/dashboard card says "shown in the side panel" for the active view, or
"open in a side panel tab" for an inactive one. Clicking it activates its tab
and focuses the panel. Older update links show a disabled "Displayed in side
panel" for the active tab, or "Show in side panel" to activate an inactive tab;
with no tab they retain "Click to see it" and scroll to the inline view.

Views initialize with their saved arguments and raw result, including returned
error results. Reloading, reopening a session or restarting the gateway replays
the saved data without running the tool again. Within a session, calls sharing
the same server and resource URI reuse one live view (file views also match the
exact filename). The newest successful captured call hosts it; older calls
link to the inline view or its panel tab.
Successful captures deliver the newest input and raw result to the same iframe.
A later failed capture shows its text and "View unavailable" without replacing
the live view. Failed or hung updates keep each tab's last good version, including
inactive tabs. Reload replays the latest captured data in restored tabs or inline.

The panel host lives outside the transcript and stays loaded through turn
completion, reconnects, simple/full switches and history reloads. It retains its
last valid latest call in every tab while history is temporarily empty or stale.
Switching session, starting a new chat or leaving the page closes all tabs without
erasing their saved entries. Switching back within the same page mount does not
restore; leaving and returning to the chat page may restore on the new mount.
Closing the last tab yourself removes its saved entry. Restored tabs all mount
eagerly; lazy mounting inactive tabs is a possible follow-up for many dashboards.
Inline views may
reinitialize during those transcript transitions or when loading earlier history
moves the host row to an older call.

The host advertises `inline` and `fullscreen`; a view's own fullscreen request
opens the side panel. If the app declares display modes, only modes it declares
and the host supports are allowed. A view that disallows its initial mode shows
"View unavailable"; it does not automatically open the panel. Mode and size
changes send `ui/notifications/host-context-changed`. Inline dimensions include
width and an 800 px maximum height; panel dimensions include its actual width
and height, and the view fills that space. `pip` is unsupported.

Views may call their own server's app-visible tools and read its resources as the
signed-in viewer. HTTP(S) links open in a new tab; other schemes are refused.
Initialization has a 15-second deadline, including the view request. A relayed
request with no response within 32 seconds removes the view. Loading failures,
unavailable resources/origins and timeouts show the text result and "View
unavailable"; view work does not block Stop or sending another message. A normal
JSON-RPC error, such as a model-only tool refusal, stays inside the view. Fetching
new data for a reused view has a 32-second deadline: failure or timeout logs a
warning and keeps the last delivered data. Newer updates cancel older fetches,
and late responses cannot replace newer data.

Views can send text-only `ui/message` requests directly as normal user messages
of the signed-in viewer. Text blocks are joined with a blank line. Messages must
be nonempty after trimming, at most 4000 characters, and cannot start with `/`.
Each app view may reserve one send every 2 seconds and at most 10 in 10 minutes.
The limit survives expand/collapse and transcript remounts, resets on session
change, and is not shared across tabs or persisted across reloads. Refusals return
`-32000` with a short reason; malformed or non-text content returns `-32602`.
Hosts without a message callback omit the capability and return `-32601`.

A view message queues while the agent streams in queue mode; other busy modes
refuse it without interrupting the run. History loading, uploads, impersonation,
or another send preparing also refuse it. The host checks again after restoring
an archived chat or compacting context, including whether the session changed.
Success means local send handoff; a later transport failure uses the chat's usual
error display. Audit logs record outcome and length, never message text.

`ui/update-model-context` replaces the latest context of that session's app view.
Text blocks and optional structured JSON are supported; other valid content
blocks are ignored. Empty context clears the selection. Each update is limited
to 16 KiB of UTF-8 text and JSON; an invalid or oversized replacement keeps the
previous value. The gateway keeps at most 8 views per session and 1000 entries
overall, evicting the least recently updated. Context is memory-only and lost on
gateway restart or session deletion. Audit logs record size and outcome only.

The next newly started Pi or container run receives one marked context block per
view as model input, outside the transcript and canonical stored user message.
It is consumed only after the initial run succeeds without an abort; failures
keep it for a later run. Updates arriving during that run survive consumption.
Messages joining an active run do not inject or consume context. Thinking-level
retries reuse the same snapshot, and reviewer rewrites do not receive a new
context nudge. Model SDK session files
may retain the injected prompt, and the agent may quote it: consuming context
does not make the model forget it.

No device permissions are granted. The apps origin must have a different hostname from the
chat; a different port alone is insufficient. All servers' views share one apps
origin and its storage, separate from chat storage/cookies. CSP uses approved
origin lists and drops wildcards; see [configuration](configuration.md#mcp-apps).

The bootstrap uses a private ticket variant: the host sends
`ui/notifications/sandbox-resource-ready` with empty HTML and the bootstrap loads
the saved resource through its ticket. That bootstrap message is not literal MCP
Apps specification conformance. Two further deliberate extensions of the stable
spec are that `fullscreen` uses a side panel instead of the full window, and
reuse repeats `tool-input`/`tool-result` during one view lifetime (the stable spec
sends `tool-input` once; see [ext-apps #430](https://github.com/modelcontextprotocol/ext-apps/issues/430)).
Payload shapes follow SDK 1.7.5. Apps must handle repeated input and result events
to support reuse; the host currently has no per-server opt-out.

## Remote access on the computer

**Settings › Remote access** saves the host name, shows the QR code of a one-time link and signs out all devices. **No answer yet** shows when the gateway cannot reach its own address. See [Remote access](self-hosting.md#remote-access-single-user).

## Remote access on a multi-user gateway

A normal user sees one button, **Show QR code**, and the count of their devices. A superadmin sees the three setup steps with the host name. The link signs the device in as the user who made it. `/sign-in` sends the secret and then loads the app again. On the device, **Sign out this device** signs out the account and opens `/login`. **Sign out all devices** also sends an open app on the device to `/login`. See [Remote access (multi-user)](self-hosting.md#remote-access-multi-user).

## Remote access on a device

A device is a browser on the configured host name of [Remote access](self-hosting.md#remote-access-single-user). `GET /api/capabilities` answers `remoteAccess: "device"` to it once it is signed in.

- `/sign-in#<secret>` — signs the device in with no button, removes the secret from the address bar and opens the app. A used link and an expired or replaced link each say so, and a new link opened in the same tab signs in. On the computer and on a multi-user gateway the page goes home and leaves the link unused.
- **This device isn’t signed in** — replaces the whole app after `401 device_sign_in_required` or `403 forbidden_host`, also while the app is open. `/login` does not show on a device.
- `/settings/remote-access` — on a device only, **Sign out this device** ends this session and leaves the other devices signed in.
- Local dashboards use `https://<host name>` for their content policy, edit address and list links. A `http://localhost:<port>/d/<id>` link in a chat or a room opens on the present address.
- Agents of linked gateways work on a device as on the computer: the list, chats, rooms, files, dashboards, extension pages and device-tool approvals. Only the computer links a gateway, so `/settings/linked-gateways` (and `/remote-gateways`) leads to `/settings/remote-access`.
- Interactive MCP Apps are not available on a device. Connecting an account with OAuth usually needs the computer.

## Old bookmarks

Old Board, Projects, and Slice bookmarks show a removal notice with a link home. Chat Projects open at `/p/:id`.

Old extension, `/config`, MCP server and Webhooks addresses (`/agents/:agentId/extensions/...`, `/agents/:agentId/mcp-servers/...`) redirect to the chat with the matching panel open.

## Optional routes

Optional route bundles register under `apps/web/src/extensions/*/routes.tsx`. New extension UI should declare capability routes and remain buildable when package is absent.

## Remote web development

Vite can proxy UI on one machine to gateway on another. See [Development](development.md). For end-user remote access, use secure self-hosting path instead of dev proxy; see [Self-hosting](self-hosting.md).

Vite preview and packaged desktop serve the web shell with the same Content-Security-Policy and `Referrer-Policy: no-referrer`. Preserve both headers in any reverse proxy in front of preview. Use an uploaded avatar rather than a custom external avatar URL on these surfaces; Google profile photos on `*.googleusercontent.com` still load.

Web Markdown views that support inline images load same-origin images and show external image references as alt text or filenames. User messages, shared transcripts, and room Markdown file previews show image references as text.

MCP Markdown file previews keep inline equations, self-contained SVG diagrams, and embedded data images. External Markdown images appear as alt text or filenames. `DashboardKit.md` is separate: the dashboard content security policy blocks remote images, but the renderer does not substitute filename text.

## Open loops in the Memory panel

The **Open loops** group of the Memory panel has the loops of your private memory. After them, it has the loops of this agent from rooms and team runs that you can see, each with the word **room** or **team run**. The count includes them. An open row shows the note and **Open room** or **Open runs**. The circle closes the loop after the same confirm step, for all people who see it. The panel reads these loops when it opens and when it refreshes. When this read fails, one line says so, with **Try again**.

## Context tab in the Memory panel

The Memory panel has the tabs **Memory** and **Context** when you have access to context details. Without access, and for an older linked gateway, the panel has no tabs. The Context tab shows the open chat, Main or a thread, from the last memory refresh to now: what fills the context up to the refresh limit, the cache hit rate and the cost at API list prices. It reads again after each finished reply. A CLI runtime agent shows replies, one plain bar and no cost. An unknown cost or cache rate shows **Unknown**. In a thread, the gauge of the **Memory** tab says **Main chat**.

A superadmin chooses who sees the tab in **Admin → Agent management → Permissions → Who can see context and cost**: **Off**, **Superadmins** (default), **Admins** or **Anyone**. `contextDetails.multiUser` in `mage.json` locks the setting. The row also works for a linked gateway, and an older one shows no row.

## Job alerts in Open loops

The **More** menu of a job in the Jobs panel has **Alerts in my Open loops**. It adds or removes your own
delivery target and keeps the other targets. It shows only with Natural conversations on, and not for an agent of a linked gateway.
