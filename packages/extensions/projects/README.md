# Projects Extension

A person asks any agent in a chat for a project. The project gets a lead agent in its own hidden thread. The lead knows the goal, the folder and the standing rules, and starts subagents in that folder.

## Turn it on

```json
{ "extensions": { "projects": { "enabled": true } } }
```

Only an explicit `true` loads the extension. A config reload applies it. An agent opts out with `extensions.projects.enabled: false`. The person needs Natural conversations on. Workers need the `subagents` extension (on a multi-user gateway, set `extensions.subagents`).

## Who can use it

The owner of a project comes from the verified run context only. The tools and the project text are available in Main and private threads only: not in rooms, shared channels, jobs or agent runs, and not in subagents that inherit tools. On a multi-user gateway only admins and superadmins can use them, and each sees only their own projects.

The project's thread follows the same rule. A person who loses the right cannot continue the project:

- A running lead stops: no new model request and no new tool call.
- A new message gets "You cannot use Projects now. Ask an admin for access."
- Late reports of workers and asked agents do not reach the thread or Main.
- The thread stays readable, and Stop works.

The project works again when the right comes back. No restart is necessary.

A thread without a project record, or with an unreadable registry, is refused. When you turn the `projects` extension off, its threads are read-only until it is on again. The opt-out of one agent does not make a thread read-only.

## Tools

| Tool | Input | Result |
| --- | --- | --- |
| `project_create` | `title`, `folder?`, `lead?`, `goal?`, `machine?` | the project and its chat link |
| `project_list` | `includeArchived?` | your projects, active by default |
| `project_get` | `project` | the record, rules, notes and link |
| `project_archive` | `project`, `archived?` | the project; files and thread stay |
| `project_memory` (project thread only) | `action` (`add_rule`, `remove_rule`, `set_notes`), `text` | rules and notes |

In the project's thread, `project` is optional. A rule is one line of at most 500 characters, and notes have at most 8,000 characters. `machine` is `local`.

`project_create` does not wake the lead. Give the goal, or say "start", in the project's thread (`/chat/<lead>?thread=<id>`).

A sandboxed agent cannot be the lead yet.

## Sidebar

Each active project is one row in the sidebar, with the type "Project". A click opens the chat of the project. The row shows the last message, the unread state and the work, also while only workers run. Rename it (1 to 120 characters) or archive it from the row. An archive keeps the files and the thread. To bring a project back, ask an agent (`project_archive` with `archived: false`). The owner rules above also apply here. A project has no row when you cannot use its lead agent, but `project_list` still shows it.

## Project Lead

The default lead is the agent `project-lead`, created when Projects is on with the model of an existing agent. It is a normal agent: change its model and connections in its settings. It has no row in the sidebar, because its file has `hiddenFromSidebar: true`. On a multi-user gateway it is Private and needs a superadmin; other admins get access through a team. A deleted Project Lead is not created again: restore it, or choose another lead.

## Files

```text
$MAGE_HOME/extensions/projects/
  registry.json
  <project-id>/preferences.md   # standing rules, one line each
  <project-id>/notes.md         # goal, state, decisions, open questions
```

A project folder or one of these files that is a symlink is refused, and a registry record whose ID is not a slug is ignored. The Durable backup does not include this folder. Mage writes no file into the project folder.
