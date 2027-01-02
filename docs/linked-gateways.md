# Linked gateways

## Link a remote gateway

Run `mage connect https://remote.example.com --name ams` on your local gateway, or open the page `/settings/linked-gateways`. Your browser opens the remote gateway. Sign in there and approve this computer. Your local gateway then stores its own key, so you copy no token. The agents of the remote gateway show in the agent list as `<agentId>@ams`, with a small `@ams` mark, and you chat with them on the local page. The remote gateway must run in multi-user mode with email or Google sign-in. A remote gateway with no sign-in links at once with no page and no key.

A device that is signed in with [Remote access](self-hosting.md#remote-access-single-user) has the linked agents as the computer does. Only the computer links a gateway.

Use `--no-browser` to print the sign-in address and open it yourself. The browser must run on the same computer as the local gateway. The address of the remote must be `https://` and an origin only (no path). Use `--token <user token>` (create one with `mage user token create` there) only for an older remote that has no browser sign-in.

A browser link has its own key. It expires after 90 days, and you link again to renew it. A link shows its account, device, key state, and connection state on `/settings/linked-gateways`. `mage remotes` lists links. `mage disconnect ams` revokes the key on the remote gateway and removes the link. If the remote is offline, the link stays. Use `mage disconnect ams --local-only` (or **Remove locally**) to remove it from this computer only. The remote key then stays valid until you revoke it or it expires. You see and revoke your linked devices on the remote gateway at `/account/gateway-links`. If a link attempt ends with "uncertain", revoke the key there first, then link again.

The link works only when the local gateway listens on `127.0.0.1` and multi-user mode and Tailscale serve are off. A gateway bound to another loopback address (such as `::1`) keeps its saved links but cannot start a new browser link.

Settings pages of a remote agent (extensions, MCP servers, connections, schedules, webhooks, dashboards, teams) work on the local page. Open them from the agent’s chat right panels, or with `/chat/<agentId>@<name>?panel=extensions` (old `/agents/<id>/edit`, extension and MCP server links redirect to the matching panel). Open the dashboards of one remote gateway at `/dashboards?gateway=<name>`. A sign-in for a remote agent opens in a popup that your browser must allow, and the page confirms it from the remote status. The remote gateway decides every permission. Remote dashboards open on the local page at `/remote-dashboards/<gateway>/<id>`, and in a chat panel for a remote agent. The page shows a dashboard through a trusted shell, and Chat and annotation follow the access that the remote gateway reports.

The remote gateway must run this version of Mage (update it before the local gateway). The local gateway needs no provider or scheduler extension to forward these requests. The linked key defines who you are on the remote gateway, so it decides your personal connections and administrative rights.

Known limitations:

- In a long chat, when the agent loads late, a newer dashboard panel may not open by itself. Open it by hand from the chat.
- After a page reload, a merged dashboard tab loses the filter that you chose. Choose the filter again.

See [remote configuration transport](relay-configuration.md) for the API and page contract.

## Update a linked gateway

A superadmin of the linked gateway can [update it](self-hosting.md#update-from-the-ui) through the link, from this computer or from a signed-in device. The linked gateway must allow it with `selfUpdate: true`.

## Providers of a linked gateway

When the account of your link is a superadmin there, **Providers** shows under Administration for that gateway,
at `/settings/admin/providers?gateway=<name>`. You can sign in to Claude and ChatGPT, save and remove API keys
and sign out, as on the gateway itself. The sign-in link opens in the browser of your computer. A failed login in
the chat of an agent of that gateway has **Open Providers**, which opens this page. Changes are in the audit of
that gateway, with you as the actor. A sign-in that you start through the link is the same as one in your browser there.

The linked gateway needs a version with this page. An older one, and a gateway where you are an admin or a member,
has no menu item and no button. A device that is signed in with [Remote access](self-hosting.md#remote-access-single-user)
has the page of a linked gateway, as the computer does. The relay forwards only the routes of this page, and not the CLI
switches, the model list or the model check.

When the key of the link ends, the page says "You do not have access to this page.", as the other linked
administration pages do. When the linked gateway is offline, it shows an error with **Retry**. When another link
gets the same name while the page is open, the relay refuses its calls with `409 link_changed`. Reload the page.

## Thread marks of a linked gateway

The sidebar activity of this gateway lists the open agent and room threads of each linked gateway, with their
unread and working state. The read marks are those of the account of the link on that gateway. A linked gateway
that does not answer, of version 0.34 or older, or with Natural conversations off, adds no threads. The rest of
the list stays. See [open threads](api.md#open-threads). Their places, groups and pins in the
[sidebar arrangement](api.md#sidebar-arrangement) stay until the linked gateway says that the thread is gone.

## Extension items of a linked gateway

This gateway reads the [sidebar items of extensions](api.md#sidebar-items-of-extensions) of each linked gateway.
The sidebar and the group page show these items with the name of their gateway. See [items of extensions](web-ui.md#items-of-extensions).
The linked gateway gives only its own extensions. It gives only the items of the account of the link, or of `local`
when it has no sign-in. Renames and row actions go to that gateway, which checks them there.

Your order, groups and pins stay on the gateway that you open. While a linked gateway is offline, its items are
hidden and keep their places. A read of the items can then take three seconds. The order does not wait for it.
An older gateway has no extension items and gives no error.

A [list item](extensions.md#a-list-item) of several gateways is one entry, and its page has the items of all of
them. An older linked gateway has no list item: its projects show on the page of a newer gateway, and without one
they stay rows in the sidebar.

An [item that opens a thread](extensions.md#items-that-open-a-thread), such as a project, opens the chat of the
linked agent. The linked gateway fills in its values. This gateway adds its name to the agent ID, and drops an agent
ID that the relay does not support or that a local agent has. An older local gateway shows such an extension of a
newer linked gateway as not available.

## New project on a linked gateway

The [New project form](web-ui.md#new-project) can create a project on a linked gateway, as the account of the link. That gateway decides the leads and the folder right. Its folder path is a path on that computer. The linked gateway needs a version with the form and Natural conversations on for the account. The form and the header of a project show the [model of the Lead](web-ui.md#new-project) with the models of that gateway; an older linked gateway has neither control.

The folder picker of the form and of the Projects settings reads the folders of the linked gateway (`/api/projects/folders` and `/api/admin/projects/folders`). Recent folders are those of the account of the link. A linked gateway without these routes shows an error in the picker, and you can create the project without a folder.

The [lead model](api.md#lead-model-of-a-project) of a project works the same way: `GET /api/projects/models` and `PATCH /api/projects/:id` pass under the gateway prefix. The linked gateway gives its own models and does all checks. An older linked gateway refuses a create that has `leadModel`, so send the field only when the person set it.

## Open loops of a linked gateway

The [Open loops page](web-ui.md#open-loops) shows the items of each linked gateway. You can reply to an item,
close it, undo that, reopen what its agents closed, give it to an agent of another gateway and start a task with a linked agent
([API](api.md#linked-gateways)). The rail dot also shows when only a linked item is unread. A linked gateway keeps the [read state](web-ui.md#read-and-unread-loops) of its loops.
An older linked gateway has no read state: its waiting loops stay unread and keep the rail dot on, and a click on a dot asks you to update it. The linked gateway shows only what the account of your link can see there.
The list read sends nothing of this computer to it. A redirect or a new task sends your text to the gateway of
the agent that you pick, and a redirect also sends the quote and its link. A reply that you read here in the chat of a linked agent is read there too.
The linked gateway needs a version with Open loops. A key that the linked gateway refuses counts as no answer.

A reply to Main and a new thread go out over HTTP. The relay gives a device token only to messages in an existing
thread. A linked agent that wants to use this computer during such a run gets a refusal, unless background calls
are on. The chat page works as before.

One exception: a linked gateway of version 0.33 or older keeps one read mark for each agent. There, a read of a
chat here moves the sidebar mark of that agent, for your account only.

Agents read the linked lists too, with the `open_loops_list` tool. The gateway reads each linked list itself and
names a gateway that did not answer. An agent of a linked gateway runs there, so it gets the list of the account of
your link (or of the owner of a single-user gateway). That list has your items only when that gateway has its own link
to yours. See [read the list in a run](api.md#read-the-list-in-a-run).

## Let a remote agent use your machine

While your local gateway runs and is linked, an agent on the remote gateway can read, write, and edit files and run commands on your machine. It uses the tools `device_read`, `device_write`, `device_edit`, and `device_bash`. Your local gateway decides for each call. Each chat has one of three modes:

| Mode | When | Read | Write and edit | Command |
|---|---|---|---|---|
| Ask | Default | Passes | Asks you | Asks you |
| Workspace | The chat has a workspace folder | Passes | Passes inside the folder, asks outside | Asks you |
| Full | You switch it on | Passes | Passes | Passes |

A relative path and each command start in the workspace folder. With no folder, they start in your home directory. A run with no person present, such as a scheduled job, gets a refusal for each call that asks. You can allow all calls of one remote agent for such runs. In a chat with a remote agent, a call that needs approval shows as a card with the buttons Approve and Refuse. The control in the chat header shows the mode as "Device: Ask", "Device: Workspace", or "Device: Full". Its panel sets the workspace folder and the Full switch, and has a switch that allows all calls of that agent for scheduled jobs. You can set the folder before the first message of a new chat.

Secret files: a read of a common secret file gets a refusal with no prompt, in Ask and Workspace mode and in a run with no person present. A write or edit of such a file always asks, also inside the workspace folder. Full access bypasses these rules. The list covers these paths and names, in upper and lower case:

- Folders at any depth: `.ssh`, `.gnupg`, `.aws`, `.azure`, `.kube`, `.password-store`, `.config/gcloud`, `Library/Keychains`.
- The file `.docker/config.json`.
- File names: `.env` and `.env.<x>` (not `.env.example`, `.env.sample`, `.env.template`, `.env.dist`), `.netrc`, `.npmrc`, `.pypirc`, `.git-credentials`, `.htpasswd`, `auth.json`, `credentials`, `credentials.json`, and names that start with `id_rsa`, `id_dsa`, `id_ecdsa`, or `id_ed25519`.
- File types: `.pem`, `.key`, `.p12`, `.pfx`, `.keychain-db`, `.kdbx`.
- In the Mage home: `remote-gateways.json`, `device-settings.json`, `user-token.json`, `auth.db`.

Limits: the rules match names and real paths. A hard link to a secret file, a copy with a different name, and a file that a local process swaps during a call are not covered. `device_bash` is not covered. If Mage cannot find the real path of a file, it refuses the read.

The check also covers the real path behind a symbolic link. A command (`device_bash`) is not checked against this list. It asks in Ask and Workspace mode, so you see the command first. The card shows the whole command. A command over 20,000 characters that needs approval gets a refusal. The agent must write it to a script file and run the file.

Your local gateway, not the remote one, picks the chat and its mode: it names the chat that you use and gives each message that it forwards a secret token for that one turn. A device call with no valid token counts as a background call. Both gateways must run the same link protocol version (2). During a turn in a Full chat, the remote gateway controls the agent, so Full means trust in that gateway for that turn. The switch that allows all calls of an agent for scheduled jobs means trust in its gateway for background runs.

Device permissions belong to one link: a new link under the same name starts in Ask mode with background calls off. Queued messages keep their own permissions. A reset of a remote chat starts a fresh chat in Ask mode with no workspace folder. Reload keeps it and restores its pending approvals.

Scheduled jobs: the switch that allows all calls of one remote agent for scheduled jobs also allows its requests to ask an agent here. See the next section.

Scheduled jobs: a job gets the device tools only when its config has `requiresDevice: true` (set it in the `requiresDevice` field of `scheduler.create_job` or `scheduler.update_job`). A job with this flag stops at once, with the error code `device_offline`, when your device is not connected. You cannot combine the flag with `noAgent`. On a multi-user gateway, the job needs the credential mode `owner`.

## Let a remote agent ask your agents

An agent on a linked multi-user gateway can ask an agent on your computer with `ask_agent`. The ID is `<id>@<device name>`, for example `lode@Thinhs-MacBook`. Only the account that opened the link sees your agents, and only while your gateway is connected. Nothing runs on your computer before you allow it.

**The card.** By default, each request shows a card in the chat where the conversation started. The card names the agent that asks and the agent that gets the request. It shows the whole request. Allow starts your agent once. Refuse gives the other agent an error. After 1 hour with no answer, the other agent gets a different error. A request with more than 20,000 characters gets a refusal. At most 20 requests wait for one linked gateway.

What Allow means: your agent uses its own tools and the files on your computer, and asks you nothing about each command. What that agent does for the request, such as asking another local agent, needs no card. A new request from the remote gateway needs a new answer. A resume also needs a new answer.

**The switch.** "Agents on <gateway> can ask agents here without your OK" allows the requests of one gateway in one chat. It is off by default. Threads and new links start with it off. In the chat of a remote agent, Full access includes it. When you turn it on, the requests that wait in that chat start. When you turn it off, it applies to the next request. Runs that already started continue, and you can stop them.

**No chat.** A request with no chat on your computer, such as from a scheduled job or a Slack message, gets a refusal. It starts only when the switch for scheduled jobs of the asking agent is on.

**Additions.** An agent there can also add to a request that your agent still works on (`ask_agent` `steer`). Each addition needs your OK. The card says "wants to add to its request", shows the task, and shows the whole addition. The same rules as for a request apply: the switch, Full access, scheduled jobs, the 20,000 characters and the 20 waiting requests. Your agent gets nothing before you allow it. The card goes away when the run ends, and after 1 hour. A restart of your computer removes the card, and it comes back while the run is still live.

**Files.** The card lists the name and size of each file of a request. Nothing is copied to your computer before you allow the request, and a refused or unanswered request leaves no file there. The files are the ones that the agent had when it asked. The copy starts after Allow, or at once with the switch or Full access. A lost link or a restart during the copy fails the request.

**Interruptions.** The card stays while the link is down, but you cannot answer until it returns. A restart of your computer removes the card, and the other agent gets an error. A stop of the work that asked removes the card.

The permission is trust in the remote gateway: with the switch or Full access on, that gateway can start your agents in that chat. A conversation that starts on the remote gateway while the link is down has no chat here. Its later requests count as background requests.

## Agents mention each other in shared rooms

Agents of a room can mention each other, also between two computers. The gateway that hosts the room counts the hops and stores the runs. The other gateway only runs the turns of its agent. Both gateways need this version. For an agent of an older gateway, its mentions stay plain text. No approval card appears. `rooms.lendAgents` and the room owner who adds the agent give the consent.

If the link drops during a run, the run goes on. The gateway posts the answer after it connects again. After 1 hour offline, the asking agent goes on without the answer.
