# Using Mage

## Features

- Web chat with streaming, tool calls, files, and session history. Compaction preserves the transcript and adds collapsed summaries in Simple and Full views; use **Load earlier messages** to reach older messages.
- Write Markdown in chat and Room messages, including quotes, lists, and code blocks with a copy button.
- Open **Memory** in Durable chat. On phones, the progress ring opens Memory. Use the circle beside an open loop to mark it done. The list also has the loops of rooms and team runs. Open loops shows only the loops that wait for you.
- Multiple configurable agents and native subagent delegation on hosts and in sandboxes
- Desktop setup and **Agents → New agent** show full-screen progress while Mage creates an agent.
- On single-user gateways, set what your agents call you in **Settings → General**. Add an email for Gravatar or upload a profile photo.
- Opt-in [session model routing](model-routing.md) for Pi chat, with durable model locks, subscription quota selection, shadow rollout and off-mode rollback.
- Optional Discord, Slack, Telegram, Mattermost, IRC, and webhook entry points
- Slack credential refusals offer [one personal connection link](slack-credential-connect.md) for pairing plus Google OAuth, extension tokens, or extension-owned OAuth, with a confirmation in the original thread.
- Slack `!pair` links an existing web account for personal credentials; [setup and email requirements](../packages/extensions/slack/README.md#account-pairing).
- Mattermost `!pair` links human accounts by matching email. [Mattermost account linking](../packages/extensions/mattermost/README.md#account-linking)
- Scheduled jobs, chat projects, Rooms, and tracker orchestration
- Durable Main keeps one-line results for closed threads, scheduled jobs, and webhooks. Owners can read the background run transcript.
- In a direct chat, ask your agent to close finished threads, or say "close this thread". The thread closes after the reply, and you can reopen it. A new message before the close keeps it open.
- Private-by-default Canvas dashboards with selected-user or platform-wide read/write sharing, independent of agent/team access. Created and updated dashboards appear in web chat and its side panel. **Chat** on a dashboard or its list row returns creators to the creating conversation, or starts a new chat for other users with agent access. Find owned/shared pages in **Dashboards**, where owners manage access even after leaving an agent. Readers see published HTML; writers see live drafts and publish through an accessible agent. Legacy dashboards remain live and agent-gated until claimed privately. SQLite data and workspace drafts remain shared.
- **Admin** in the gear menu remembers which gateway you manage. Its gateway picker shows your role on each link and opens the pages that role can use, including Users, Teams, and Agent management on linked multi-user gateways.
- **Skills**, below Agents in the rail, manages private, shared and legacy agent skills. Upload a folder or zip, create through chat, or import from another assistant with a revocable 24-hour token. Enable a skill for your next turn on any agent; other users' turns keep their own selection. Share with people (read/write) or everyone (read), inspect files before enabling, and restore one of ten saved versions. Superadmins inspect all skills, including the always-on system skills, in **Admin → Skills** and can disable/delete platform-wide skills.
- OAuth extension scopes follow root settings and agent overrides; a connection missing required permissions prompts reconnection with those scopes.
- File-based runtime data by default; SQLite only for optional features such as multi-user auth

## Customization

Choose a **main agent** on your first home visit: home then opens a fresh chat with that agent, ready for your first message. With only one available agent, this happens automatically. Change your choice from the star button in the chat header or the star at the end of an agent's row on the **Agents** page (with a confirmation; linked agents have none); the main agent is listed first with a filled star there, and the chat header's cog opens that agent's settings; all other agents remain available there. The preference is personal and survives logout, browser changes, and gateway restarts in both single-user and multi-user installs. Opening a blank chat creates no saved session until you send a message.

Manage skills from **Skills** below Agents: uploads and imports start private and off, while **Create skill** opens a new chat with your main agent (or an agent picker) and fills in the interview prompt for you to send; the agent saves with `skill_save`. Agents can update shared skills by name when you have write access. In multi-user mode, a superadmin can mark an agent workspace skill as **System** on **Admin → Skills**. This hides the skill from the **Skills** page. Agents still load it. Operators curate defaults in `$MAGE_HOME/skill-library/default/<name>/SKILL.md`, optionally adding `.mage.json` with `{ "agents": ["hr"] }`; user content, enable settings, sharing, import-token hashes and the last ten versions live under `skill-library/`. Existing agent workspace `skills/` folders keep loading unchanged and appear read-only; defaults and the `dashboard` and `skill-creator` built-ins are always on and appear only in **Admin → Skills**. See [Skill sources](models-and-skills.md#skill-sources) for all sources and their load order.

Use **Customize avatar** in the new agent form or **Agent settings** to choose a shape, mood, and color. Select **Use default** to restore the avatar for that agent ID. Mage keeps existing images and emoji unless you replace them.

Use **Agent settings** to select a main model and an optional fallback model in the same picker. Edit `$MAGE_HOME/agents/my-agent/agent.yaml` to change model or agent settings. Edit prompt files in the same folder to define identity and instructions.

Set an optional **Role** when creating or editing an agent. The sidebar, chat header, pickers, and catalog use the role under the agent name, with **Description** as the fallback. The description also seeds the initial instructions when you create the agent.

To let other people sign in, use **Set up** under **Access** on the same Features page. See [multi-user setup](../packages/extensions/multi-user/README.md#set-up-from-settings).

Turn scheduled jobs, Agent Conversations, Subagents, Projects, the orchestrator and Langfuse tracing on or off under **Settings → This computer → Features** (**This gateway** in a browser). A superadmin finds the page under **Settings → Administration → Features**, also for a linked gateway. A change applies without a restart. The orchestrator and Langfuse open a setup dialog the first time. A feature that is off has no menu item. While Agent Conversations is off, direct chats have no mention picker, and the chat panel goes away after the last run. Past conversations stay readable. People can still mention agents in rooms.

Projects needs **Natural conversations** in **Settings → General**. Workers need **Subagents**. As an alternative to the Projects switch, set `extensions.projects.enabled: true` in `mage.json`.

You can also enable optional features in root `extensions`:

```json
{
  "version": 3,
  "agents": ["agents/*"],
  "extensions": {
    "subagents": { "enabled": true }
  },
  "gateway": { "bind": "loopback", "port": 4000 },
  "ui": { "bind": "loopback", "port": 3000 }
}
```

The scheduler is on by default. `"scheduler": { "enabled": false }` turns it off.

Agent-specific tool extensions also require an entry in `agent.yaml`. See [Configuration](configuration.md) and [Extensions](extensions.md).

Use **Settings → This computer → Subagents** (**This gateway** in a browser) to edit named delegation profiles and built-in model suggestions. Under **Built-in models**, pick a fast and a strong model for each provider that you have access to. No model is picked by default. A change saves at once. A saved model that is gone shows as **Unavailable**. The table of an older linked gateway is read-only. On a multi-user gateway, superadmins find the same controls under **Settings → Administration → Agent management**. Saves apply to the next subagent run. The Device picker offers installed Codex, Claude Code, Pi, OpenCode, Antigravity, and Grok models.

**Settings → This computer → Agent Conversations** (**This gateway** in a browser) has the **Hop limit**. A superadmin finds it under **Settings → Administration → Agent Conversations**, also for a linked gateway. The hop limit sets how many times two agents can go back and forth in one conversation (1 to 10, default 3). A hop is one question and its reply. A change applies to the next call and cuts no run. The page does not depend on Subagents or Natural conversations. The Agent Conversations panel of a chat shows the limit, and a run detail marks the last hop.

In Settings, **Extensions** opens the Catalog and **MCP servers** manages shared servers. On a multi-user gateway, a superadmin can use each page's **Visibility** tab to feature or hide entries in agents’ Extensions panels. Use **Add server** on the MCP servers page to add a shared server.

In multi-user mode, add your own extension API token (and, if needed, your own email/subdomain or other settings) on the **Just me** tab of the extension configuration form. Admins of a linked team (and superadmins) can manage **Whole team** credentials; everyone with chat access can edit extensions without secrets or OAuth; existing team tokens remain the fallback. Personal tokens require `oauth.encryptionKey` and stay encrypted on the gateway. See [personal extension tokens](extensions.md#personal-extension-api-tokens).

Use an agent's **My connections** tab to inspect and disconnect your personal connections and see team availability. **Pairings** (page `/settings/pairings`) lets you remove Slack pairings and unlink Mattermost accounts or old Threadit accounts. The next Mattermost message from an unlinked account uses the unpaired flow. Disconnecting affects only your credentials and the next request uses team credentials when available.

Connecting an OAuth extension from settings takes you to the provider in the same tab and returns to the page with a connection result. Pending extension settings are saved before leaving. Chat's **Connect tools** prompt keeps its popup so the conversation stays open.

The desktop app opens each MCP and extension sign-in in your default browser, so your existing sessions work. Mage shows **Finish sign-in in your browser…** and then the connection. Go back to the app yourself. **Cancel** ends the wait but does not close the browser tab. Make sure that the browser is signed in with the account that you want.

## Rooms, projects and files

Enable `enableCronMonitoring` to see running jobs and elapsed time in the automatically refreshing Scheduled jobs tab, browse run history, follow live traces,
and open finished traces at the final output; see [scheduler run monitoring](../packages/extensions/scheduler/README.md#run-monitoring-experimental).

In a direct chat or your private thread, you can ask an agent to work with your rooms. It can find and read rooms, post a message, create a room and archive a room that you own. It has your access and no more. Its post shows the agent as author, and an `@` mention in it starts that room agent. You can stop or cancel that request. The agent cannot delete a room. See [Room tools](api.md#room-tools-for-direct-chats).

The [Rooms API](api.md#rooms) lets project owners share a conversation with other gateway users. Project files, notes, and instructions stay private to the owner.

In a room, an agent can ask another agent with `@` and its ID in its message. All members see the request and the answer. The member who started the work, or the room owner, can stop it. Two agents stop at the hop limit.

In a room on a multi-user gateway, dashboard tools use the access of the member who started the turn. That member can find, update and create their dashboards, but cannot delete one from a room.

Use the reply arrow on an agent’s message to address that agent in the current Room or thread. The composer highlights mentions that reach an agent in the room.

Personal chat projects support reusable instructions and files on the project page. Upload documents or images, view the file list, and delete files there; agents receive small extracted documents directly and can read larger originals from the project files directory (read-only `/project-files` in sandboxes). Uploads have a 25MB limit; extraction failures retain the original file and show a reason. PDFs with a text layer have no page-count limit; extraction remains capped at 250,000 characters. OCR reads the first 30 scanned pages, with a neutral partial-text note when more are skipped. Chat and project uploads accept JSON and PowerPoint (`.pptx`, `.ppt`), alongside Markdown, text, CSV, PDF, Word, Excel, images and video (`.mp4`, `.mov`, `.webm`, `.m4v`). In a room, drag files onto the Files section to upload them.

Files an agent sends in a project chat are saved to the project automatically, using the same upload limits and text extraction. Re-sending identical bytes with the same name deduplicates agent-added files across conversations; different content keeps a separate suffixed name. The tool reports whether the file was added, already present, or rejected by the project; chat delivery succeeds even when the project add fails.

Agents can download and edit files in a writable folder scoped to the conversation and requester (`/workspace/files` in sandboxes). Extensions receive its host and runtime paths through `context.conversationFiles`; `send_file` shares a finished regular file anywhere in that folder, including sub-folders, as a downloadable chat card named after the file's basename. With an apps origin, web chat also displays HTML reports, sanitized Markdown, images (SVG included), text, JSON and CSV in the built-in file viewer; `title` is optional (200 characters maximum). HTML reports allow CDN scripts/fonts but cannot make API connections. Markdown previews omit author-supplied CSS and keep inline equations and self-contained SVG diagrams. Other formats and files over 10 MB show a file card. Without a view, new PNG, JPEG, GIF and WebP outputs retain their inline previews and lightbox. Paths escaping the folder and symlinked directories or files are rejected. In multi-user mode these new output downloads are restricted to their requester. Local agents still run with the gateway's host filesystem permissions; use a sandbox for filesystem isolation.
