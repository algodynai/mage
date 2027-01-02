# Projects Extension

A person asks any agent in a chat for a project. The project gets a lead agent in its own hidden thread. The lead knows the goal, the folder and the standing rules, and starts subagents in that folder.

## Turn it on

Use the **Projects** switch in **Settings → Features**. Superadmins use **Settings → Administration → Features** for their gateway or a linked gateway. The switch applies without a restart.

To set it by hand, add this to `mage.json`:

```json
{ "extensions": { "projects": { "enabled": true } } }
```

A config reload applies a hand edit. Only an explicit `true` loads the extension. An agent can opt out with `extensions.projects.enabled: false` in `agent.yaml`.

Turn on **Natural conversations** in **Settings → General** to use Projects. Workers need the **Subagents** switch on the Features page. Subagents is off by default on a multi-user gateway. If you turn Projects off, the projects and files stay. Their chats are read-only until you turn Projects on again.

## Who can use it

The owner of a project comes from the verified run context only. The tools and the project text are available in Main and private threads. Rooms get `project_send` only. Shared channels, jobs, agent runs and subagents that inherit tools get none. On a multi-user gateway a superadmin decides who can use them (see [Permissions](#permissions)). The default is admins and superadmins. Each person sees only their own projects.

The project's thread follows the same rule. A person who loses the right cannot continue the project:

- A running lead stops: no new model request and no new tool call.
- A new message gets "You cannot use Projects now. Ask an admin for access."
- Late reports of workers and asked agents do not reach the thread or Main.
- The thread stays readable, and Stop works.

The project works again when the right comes back. No restart is necessary.

A thread without a project record, or with an unreadable registry, is refused. When Projects is off, its chats show a read-only notice instead of the message box. Open chats update without a reload, even on a linked gateway. Mage keeps unsent drafts until Projects is on again. If you can change the switch, the notice links to the Features page of that gateway. The opt-out of one agent does not make a thread read-only.

| Place | `project_history` | `project_send` |
| --- | --- | --- |
| Main and normal private threads | yes | yes |
| The thread of a project | yes | only in a turn without automatic input |
| A room, also a room thread | no | when a person wrote the message that started the turn |
| Shared channels, jobs, agent runs, subagents | no | no |

Each agent of a person can read the messages of the person's projects and write to them. A room turn of the person can write to them.

- In a room, the owner is the member who started the turn. No text of a project's chat, notes or rules reaches a room: the result has the title, ID, a summary of the text that was just sent, and the link. The link opens the chat only for its owner.
- A turn with automatic input (an extension input, such as a message of `project_send`, or a subagent report) cannot send from a project's thread or a room. So two agents cannot write to each other without end. A room turn that a message of an agent or a channel started cannot send.

Known limits: in a shared room, the text of other members is in the context of the agent and can influence what it sends for the member who started the turn. In a private chat, a retry with other words, or after Stop, is a new message. In a room, a second instruction to the same project needs a new message of the person, after the turn.

## Folder picker

The gateway gives the folder picker its folder names, never files. It writes nothing, and a new folder is made only at the create of a project.

- `GET /api/projects/folders` is for a person who can choose any folder. `GET /api/admin/projects/folders` is for the superadmin, who chooses the Projects folder. Both refuse an admin who views Mage as another person.
- **Private:** recent folders, their names and the mark "a project works here" come only from the runs and projects of the person who asks. The folder names of the server are not private for a person who can choose any folder. This includes the folders of other people in the Projects folder.
- All reads run in a short child process (`folder-reader.ts`), which the gateway stops after 5 seconds. A read that hangs does not stop the gateway.
- On macOS, a search does not go into Desktop, Documents, Downloads, Movies, Music, Pictures, Public, Library or a drive, unless it starts inside one. A list looks for no `.git` on these folders.

See [API](../../../docs/api.md#folder-picker).

## Permissions

A superadmin of a multi-user gateway sets three keys on **Settings → Administration → Projects**, or with `/api/admin/projects`. A change applies at once, without a restart. A single-user gateway ignores them: everything is open.

```json
{ "extensions": { "projects": { "enabled": true, "use": "admin", "chooseFolder": "admin", "projectsFolder": "/srv/projects" } } }
```

- `use` and `chooseFolder` take `off`, `superadmin`, `admin` or `anyone`. The default is `admin`. A level includes the levels above it. `anyone` means each eligible account.
- A person can choose any folder only when both settings allow it.
- A person who cannot choose a folder gives only a title. Mage makes `<projectsFolder>/<user>/<project>`. It never takes a folder that exists, except the person's own `<user>` folder. Without a Projects folder, this person cannot create a project. The results of the project tools show this person no server path.
- That person needs a lead with a sandbox, because a lead without one can read the whole server. A run is refused when the lead has no sandbox, or when the project uses a folder that the person or an admin chose. The project, its files and its thread stay, and it works again when the permission comes back.

**To open Projects to members:** set `use` to `anyone` and set a Projects folder. Then give the members access to a lead with `sandbox.enabled: true` and `sandbox.durable: true`. Project Lead is Private and has no sandbox: turn it on and share it, or use another agent. Members also need Natural conversations on.

**Choose the Projects folder with care.**

- It must not be, be inside or contain the gateway data folder or the workspace of an agent. Mage refuses such a folder.
- Do not use the folder of an existing project, or a folder inside it. New projects would then be inside the folder of that older project. Mage does not check this.
- Do not put it in `/shared` or in a custom mount.

The separation covers the project tools and the sandboxed runs in a project's thread. Other chats do not change: a member who can use an agent without a sandbox can still read the server through it. Control this with the access of that agent. A person who can choose any folder can point two projects at one folder, or at a folder around other projects.

## Tools

| Tool | Input | Result |
| --- | --- | --- |
| `project_create` | `title`, `folder?` (only for a person who can choose a folder), `lead?`, `goal?`, `machine?` | the project and its chat link |
| `project_list` | `includeArchived?` | your projects, active by default |
| `project_get` | `project` | the record, rules, notes, tasks and link |
| `project_archive` | `project`, `archived?` | the project; files and thread stay |
| `project_history` | `project?`, `limit?` (1 to 50, default 20), `before?`, `includeToolDetails?` | the project and its messages, oldest first; `before` when older ones exist |
| `project_send` | `project`, `message` | `status: "sent"`, the project, a summary and the link; a retry gives `duplicate: true` |
| `project_task` (project thread only) | `action` (`add`, `update`, `remove`, `list`), `task?`, `title?`, `status?`, `note?`, `question?`, `runId?`, `prUrl?` | the task, or the list |
| `project_memory` (project thread only) | `action` (`add_rule`, `remove_rule`, `set_notes`), `text` | rules and notes |

In the project's thread, the Lead always has `project_task`, `project_memory` and, when Subagents is on, `subagent` in its first tool list, on Pi SDK and on CLI runtimes that use Mage's tool bridge. Its instructions tell it to start workers only with Mage's `subagent` and to report a failed or missing tool in the chat.

In the project's thread, `project` is optional. A rule is one line of at most 500 characters, and notes have at most 8,000 characters. `machine` is `local`.

`project_history` and `project_send` accept the ID or the exact title, without a difference between upper and lower case. An active project wins over an archived one. When more than one project has the title, the error asks for the ID.

`project_history` also reads an archived project. A text is cut at 8,000 characters and the result stays under 40 KB: it has the newest messages that fit, at least one, and `before` for the rest. With `includeToolDetails`, an answer has its tool names and states, with arguments and results cut at 300 characters. When one message alone is too big, its last tool calls are left out and `omittedToolCalls` gives their number.

`project_send` puts the message in the project's chat under the name of the sending agent and wakes the lead. The lead reads `[from AGENT for PERSON via web]` before the text. It does not wait and gets no reply. It refuses an archived project, and a closed or deleted thread is an error: nothing goes to Main. In a private chat, the same words to the same project in one turn give one message. In a room, one message of a person gives each agent at most one send to each project.

`project_create` does not wake the lead. Give the goal, or say "start", in the project's thread (`/chat/<lead>?thread=<id>`).

## Lead model

Each project can have its own model and thinking level for the Lead. Without a setting, the project follows the Lead agent. The `agent.yaml` of the Lead never changes.

- The setting is `leadModel` in the project record: `{ model?, thinking? }`. `model` is `{ provider, model, source?, runtime? }`, as agent settings save it. For a CLI, `provider` and `runtime` are the runtime ID. An empty object is no setting.
- Set it at the create (`project_create` or `POST /api/projects`), or later with `PATCH /api/projects/:id`. `null` removes it.
- A change applies from the next turn. A running turn keeps its setting, also after a gateway restart.
- The owner can pick each model that the gateway offers them and that the Lead agent can run. A sandboxed Lead gets gateway models only. A CLI needs the CLI runtime level.
- Main of the Lead, rooms, jobs, agent runs, the memory keeper and thread titles use the model of the agent. Workers use their own profile or model.
- A saved model that no longer works gives the same error as an agent with that setting. Mage does not switch to the model of the Lead.

## New project form

**New → New project**, **Add** on a group page and **New project** on the Projects page create the same project as `project_create`, without an agent. See [New project](../../../docs/web-ui.md#new-project). A lead must pass one check, in the form and in the tool: you can use the agent, it is active, Projects is not off for it, and a sandboxed agent has `sandbox.durable: true` and the Pi runtime.

## Task list

The Lead keeps one task list for its project. The instructions of the Lead tell it to list each piece of work before it starts.

- `add` needs `title` (1 to 120 characters). `update` and `remove` need `task`, the ID. An ID is not used again in the project.
- `status` is `todo` (the default), `in_progress`, `needs_you` or `done`. `note` has at most 500 characters. An empty `note`, `runId` or `prUrl` clears the field. `prUrl` is an http or https URL.
- `needs_you` needs a `question` of at most 240 characters. A question goes only with this status, and another status removes it.
- `runId` links a worker. The run must be a run of the same person and lead, started in the thread of the project. Mage checks this only at the call that links the run.
- `list` and `project_get` give all tasks that are not done, the 20 newest done tasks, and `doneCount`.

The `status` in a result is the shown state:

| Stored status | Condition | Shown state |
| --- | --- | --- |
| `todo` | | `todo` |
| `in_progress` | the worker failed | `not_running`, `reason: "failed"` |
| `in_progress` | the worker was stopped | `not_running`, `reason: "stopped"` |
| `in_progress` | each other case | `working` |
| `needs_you` | the question waits in Open loops | `needs_you` |
| `needs_you` | the person marked it as handled, or the post failed | `todo`, `questionClosed: true` |
| `done` | | `done` |

A task with a worker also has `worker`: `runId`, `label`, `status`, `startedAt`, `finishedAt`, `progress` and `error`. A run that no longer exists gives no `worker`. A person who cannot choose a folder gets no text of a task or a worker that names a server path, also not in Open loops.

### Pages

The Lead is told how to draw a decision page in the project chat (see [Drawn blocks](../../../docs/web-ui.md#drawn-blocks)). The text of `project_task` holds no block, so a project question in Open loops is text.

### Questions in Open loops

A task with `needs_you` puts one question in the Open loops of the person. A reply there goes to the thread of the project. A second update of the task changes the same item. A call with `needs_you` or a new `question` asks again, also after **Mark handled**. `remove`, another status and an archive take the question away, and no **Undo** brings it back. An archived project asks nothing. An unarchive does not ask again. A change of the title, note or PR link updates the context of a question that waits.

A question that the Lead asks only in the chat is in no list.

When the post fails, the task is saved and the tool returns an error with the task ID. The Lead then calls `update` with `needs_you`.

## A lead in a sandbox

A sandboxed agent can lead a project when it has `sandbox.durable: true`. In the project's thread, the lead and its workers get their own container:

- `/project` is the project folder. It is the working directory. A project without a folder works in `/workspace/files`.
- `/workspace/files` holds the conversation files of this thread only, including uploads and the files that asked agents send back.
- `/shared` and the operator's custom mounts are there, except a mount at or under `/workspace` or `/project`.

The container has no agent workspace, no `/workspace/data` and no `/users`. So the lead cannot open its own scripts and skill files there. Its instructions, memory and gateway tools work, because the gateway reads them on the host.

Only the thread that started a worker can steer or resume it. A deleted project thread gets no reply files. The subagent list, status and logs stay per person and agent.

Separation is lost when `/shared` or a custom mount contains project folders. Two projects on one folder, or a folder around another project, also share files.

Mage refuses a project folder that is, is inside or contains the gateway data folder or the workspace of an agent. It also refuses a path with a comma, quote or line break. It checks again before each new container. The folder must then exist and be at its saved path. Create a new project when you move the folder.

## Sidebar

Each active project is one row in the sidebar, with the type "Project". A click opens the chat of the project. The row shows the last message, the unread state and the work, also while only workers run. Rename it (1 to 120 characters) or archive it from the row. An archive keeps the files and the thread. To bring a project back, ask an agent (`project_archive` with `archived: false`).

A project with a question that waits keeps the dot until the question has its answer. The sidebar item also gives `question`, the first waiting question in the order of the list, and `tasks` (`done` and `total`). A broken task list takes away both. A failed read of the questions takes away `question` only. The owner rules above also apply here. A project has no row when you cannot use its lead agent, but `project_list` still shows it.

## Projects page

Each person who can use Projects has one sidebar entry, **Projects**, also without a project. It is the [list item](../../../docs/extensions.md#a-list-item) `/items/projects/list/all`: a page of Mage with all projects of all gateways. See [Page of a list](../../../docs/web-ui.md#page-of-a-list). Do not change the IDs `list` and `all`, because each saved sidebar order has them.

At the end of a row, a pill shows what wakes the project: the label of its oldest [trigger](#triggers) that is on, with the icon of its kind, and "+1" for each more one. Paused, off and waiting triggers are on the board only. The page changes without a reload after a change of a trigger, and after a one-time schedule is over. A broken `triggers.json` takes away only the pill of that project.

## Board

The project chat has a **Board** panel with two tabs: **Board** and **Files**. The sidebar item has a `question` field for the first question that waits. See [Project board](../../../docs/web-ui.md#project-board) for desktop and phone behavior.

| Group | Second line | Right side |
| --- | --- | --- |
| Needs you | the question, then the note | |
| Not running, failed | the first sentence of the error (at most 200 characters), then the note | "Failed", the time |
| Not running, stopped | the note, or "The worker was stopped." | "Stopped", the time |
| Working | the last progress text of the worker, or else the note | the time since the start |
| To do | the note | |
| Done | the PR link, then the note | |

A failed or stopped task shows its note only when the task changed after the worker ended. An older note is about the time before.

`GET /x/projects/board/<id>` serves the page. The page calls `POST /x/projects/board/<id>/data` every 5 seconds while visible. It sends its token instead of cookies.

- The token names the owner and project. It expires after 8 hours. The key stays in `board.key` (mode 0600) across gateway restarts.
- The page, data and save routes check Projects access, project ownership and access to the lead. Each refusal returns 404. A missing, invalid or expired token returns 401 on POST.
- `POST /x/projects/board/<id>/save` takes `token`, `file` (`rules` or `notes`), `start` and `text`. It compares `start` and saves in the same queue as `project_memory`.
- A conflict returns 409 and the current text with a notice in place of each hidden line. The save route refuses writes to archived projects or files with a hidden line.
- If Projects is off, the gateway does not serve these routes. An admin who views the app as another person gets no token and cannot save or read updates.
- A person who cannot choose a folder gets no folder path in the board data. The gateway also hides server paths in task text, questions, rules and notes.

## Triggers

`project_trigger` is offered in the project's own thread only. It wakes the Lead there, with the full history.

| Action | Input |
|---|---|
| `add` | `kind` (`schedule` or `webhook`), `label` (1 to 60), `instruction`; for a schedule `cron` and `tz` (optional `startAt`), or `runAt`, and optional `script` |
| `pause`, `resume`, `remove` | `trigger` |
| `list` | none |

- `list`, `add` and `project_get` give `id`, `kind`, `label`, `state` (`on`, `paused`, `waiting_for_approval`, `off`), the schedule or webhook name, and `lastRunAt`.
- A webhook is added only in a turn that a person started. It is off until a person turns it on at the Webhooks page. The signing secret goes there too.
- The webhook has a neutral name (`project-1a2b3c4d`). On a multi-user gateway the job and webhook are Mine, owned by the project's owner.
- Each tick or call is one message: the instruction, then the headers, body and script result in a marked block. The Lead treats the block as data.
- The chat of the project shows the message as one line, `<label> woke this project`. A filter script can add a short text to it: give `context` as a text, and its first line (at most 80 characters) shows. An object or a list gives none. See [What woke a project](../../../docs/web-ui.md#what-woke-a-project).
- Nothing is stored while the project is archived, the trigger is paused, Projects is off for the lead, the owner cannot use Projects or the lead, or the source is not Mine of the owner.
- The records are in `triggers.json` beside `tasks.json`. A job or webhook that was deleted elsewhere is not listed.
- A job or webhook that is not Mine of the owner any more has the state `off`.

### Triggers on the board

- On the desktop, a pill beside the tabs says `Listening:` and the label of the oldest trigger that is on, then `+1` and so on. Its tooltip has all labels.
- The groups **Listening** and **Not listening** are after **Done**. A phone always shows them. The desktop shows them with more than one trigger, or with one that is not on.
- A row that waits for approval has the button **Open Webhooks**.
- A one-time schedule that ran and the triggers of an archived project are not on the board. A broken `triggers.json` takes away only the triggers.

For Linear bugs, copy [linear-webhook.md](../../../docs/examples/webhooks/linear-webhook.md) and [linear-bug-filter.mjs](../../../docs/examples/webhooks/linear-bug-filter.mjs) to `webhooks/` in the Lead's workspace, and use `webhooks/linear-webhook.md` as the instruction. Keep the script executable.

## Project Lead

The default lead is the agent `project-lead`, created when Projects is on with the model of an existing agent. It is a normal agent: change its model and connections in its settings. It has no row in the sidebar, because its file has `hiddenFromSidebar: true`. On a multi-user gateway it is Private and needs a superadmin; other admins get access through a team. A deleted Project Lead is not created again: restore it, or choose another lead.

## Files

```text
$MAGE_HOME/extensions/projects/
  registry.json                 # also the newest rule of each project and its time
  board.key                     # signs the board tokens
  <project-id>/preferences.md   # standing rules, one line each
  <project-id>/notes.md         # goal, state, decisions, open questions
  <project-id>/tasks.json       # the task list
```

Mage saves the real path of a new project folder. One of these files that is a symlink is refused, and a registry record whose ID is not a slug is ignored. A broken `tasks.json` stops the tasks of that project only. The Durable backup does not include this folder. Mage writes no file into the project folder.
