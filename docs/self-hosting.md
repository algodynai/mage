# Self-hosting

Start with foreground loopback setup in root [README](../README.md). Expose or daemonize Mage only after health, agent discovery, and one model response work locally.

## Build and run

```bash
pnpm install
pnpm build
pnpm build:web
pnpm mage gateway
```

Default endpoints are UI `http://127.0.0.1:3000`, API/WS `http://127.0.0.1:4000`, and health `/health`.

## macOS background service

Mage can install a launchd user agent that starts on login and restarts after crashes:

```bash
pnpm mage gateway install
pnpm mage gateway status
pnpm mage gateway stop
pnpm mage gateway start
pnpm mage gateway uninstall
```

- plist: `~/Library/LaunchAgents/com.mage.gateway.plist`
- logs: `$MAGE_HOME/logs/gateway.out.log` and `gateway.err.log`
- install is idempotent
- Linux/systemd service management is not built in

Service install captures current config directory. Export intended `MAGE_HOME` before installation.

## Network exposure

`gateway.bind` and `ui.bind` support:

- `loopback`: local machine only; safest default
- `lan`: all interfaces; secure with firewall/reverse proxy/auth
- `tailnet`: detected Tailscale address

Do not expose unauthenticated single-user mode directly to public internet. Prefer Tailscale, authenticated reverse proxy, or Mage multi-user extension. See [configuration](configuration.md) and [multi-user extension](../packages/extensions/multi-user/README.md).

### Turn on multi-user

On a new server, open Mage in a browser and use **Set up** under **Settings → Features → Access**. See [multi-user setup](../packages/extensions/multi-user/README.md#set-up-from-settings). The setup works at `localhost`, at an `https` address, and at an `http` IP address. A host name over plain `http` is not trusted before the setup. A single-user gateway on loopback refuses another address (see [Remote access](#remote-access-single-user)). Behind a proxy, set `server.baseUrl` to the address first, or run the setup on the computer.

The setup saves the web address as `server.baseUrl`. A web address with a new host name can need a restart of the web UI, because it reads its allowed host names at start.

### Remote access (single user)

A single-user gateway on loopback answers only the computer itself. To use it from another device, set one host name and sign the device in with a one-time link. It applies with `gateway.bind` and `ui.bind` as `loopback`, without `ui.tailscale.mode: "serve"` and without multi-user.

With the desktop app, or a browser on the computer, open **Settings › Remote access**:

1. Run `tailscale serve --bg http://127.0.0.1:<UI port>` on the computer. The UI port is 3000 unless you changed it. You can use a different HTTPS proxy.
2. Add the host name, for example `mage.your-tailnet.ts.net`.
3. Select **Show QR code**, then scan the code with the other device.

The page shows **No answer yet** when the gateway cannot reach its own address. Make sure that the proxy runs and sends requests to the UI port. **Sign out all devices** ends each device session.

The link in the QR code works once, for 10 minutes. A device session stays until you sign it out.

In the desktop app, a saved host name fixes the UI port. The app does not start if a different program uses that port.

A signed-in device has the agents of [linked gateways](linked-gateways.md) as the computer does, with the same power over them. It can also give a linked agent full access to the computer. The gateway tokens stay on the computer, and only the computer links a gateway. **Sign out all devices** ends the linked chats and open views of the devices at once.

A signed-in device cannot make a skill import token, because the token works for 24 hours without a sign-in. Make it on the computer.

A signed-in device cannot manage webhooks on the Webhooks panel or through the settings API. It can read the call history. But a device can chat with an agent, and the agent's `webhooks.*` tools can show a webhook URL in the chat. A URL in an old chat also stays readable. **Sign out all devices** does not change webhook URLs. After you lose a phone or another device, sign out all devices and rotate each webhook URL on the computer. See [webhooks](webhooks.md#rotate-url-secret).

The proxy must end HTTPS and add `X-Forwarded-For`. Do not forward the raw TCP port: then a forged `Host: localhost` looks like the computer, and no sign-in applies. The same is true for a proxy that replaces `Host` with a loopback name and adds no `X-Forwarded-For`.

A gateway that was open at `server.baseUrl` or `web.baseUrl` through your own proxy stays open at that address, without sign-in, until you set the first host name.

### Remote access (multi-user)

A multi-user gateway can sign a device in with a one-time link. The device signs in as the user who made the link, with a session of its own. Each user opens **Settings › Remote access** and clicks **Show QR code**. A superadmin also sets the host name there, and **Change** replaces a name that comes from the config. A user has no such menu item when the gateway has no public address. The page uses the API below `/api/remote-access`.

A device that signed in with a link can use the app, but it cannot keep a way in after **Sign out all devices**. It gets `403 computer_only` for the account routes below `/api/auth` (API keys, gateway links, sessions, linked accounts, password, email, account deletion), for Slack, Threadit and Mattermost account pairing, for webhook management and for impersonation. It also cannot approve accounts, change roles, remove API keys or make skill import tokens. An admin on the device can still change other admin settings, such as teams and agent access. An agent that you ask on the device can still do these things. A normal sign-in on the same device has no such limit.

The link opens the public address:

1. `https://<host name>`, when a superadmin saved a host name.
2. Else `server.baseUrl`, else `web.baseUrl`, when its host is not loopback. The link keeps its scheme, port and path. Set the path to the one where the web app is served.

To save a host name, send `PUT /api/remote-access/host` with `{"hostName":"mage.your-tailnet.ts.net"}` as a superadmin. Point an HTTPS proxy for that name at the UI port. The proxy must keep `Host`, or add `X-Forwarded-Host`. The gateway and `vite preview` need no restart. The Vite dev server (`pnpm dev`) needs one. Google sign-in works only at the base URL.

Each user can then do this:

| Request | Result |
| --- | --- |
| `GET /api/remote-access` | The number of signed-in devices and the state of the newest link. |
| `POST /api/remote-access/link` | A link that works once, for 10 minutes. It replaces your old link only. |
| `POST /api/remote-access/sign-out-all` | All your link devices are signed out. Your normal sign-ins stay. |

A link device has your rights, but it cannot make a link. It also ends with a normal sign-out, and after 7 days like each sign-in. A change or removal of the host name signs out the link devices of all users.

### Tailscale Serve

Set `ui.tailscale.mode: "serve"` with gateway/UI bind left as loopback. Tailscale must be installed and logged in. Remote clients use tailnet HTTPS URL; local clients can still use loopback ports.

## Server deployment

For remote host:

1. Install Node 24 LTS (22.19+ still supported), pnpm 11, Git, and optional Docker.
2. Clone, install, build, and configure under dedicated OS user.
3. Keep `$MAGE_HOME` outside repository.
4. Restrict permissions on `.env`, `auth.json`, OAuth data, and bot tokens.
5. Verify foreground startup before creating service definition.
6. Put public access behind TLS and authentication.
7. Persist and back up `$MAGE_HOME` plus project roots.

## Upgrades

```bash
git pull --ff-only
pnpm install
pnpm build
pnpm build:web
```

Then restart gateway. Review `CHANGELOG.md` before upgrade and back up data/config first. Run documented migration commands only when release notes require them.

Model context-window metadata (used by the web UI) is a build-time snapshot, not fetched at runtime. To refresh it on a prod install, run `pnpm update-models` before the build steps above (see `docs/models-and-skills.md`).

### Update from the UI

A superadmin of a multi-user gateway can start the update through [the API](api.md#gateway-update), also through a [linked gateway](linked-gateways.md). Allow it in `mage.json`:

```json
{ "selfUpdate": true }
```

Without this key the host manages the updates. The gateway reads it on each request.

The update does these steps:

1. It gets the release tag from the public repository and builds it in `$MAGE_HOME/run/update-build`. The gateway stays online.
2. It waits for all running work, with no time limit. You can cancel until the restart starts.
3. It shuts down, moves the checkout to the release, installs offline and puts the new build in place.
4. It replaces its own process. The PID stays the same, so launchd, systemd or a terminal needs no change.

Limits:

- The gateway must run the compiled CLI from a Git checkout. The desktop app and `pnpm dev` cannot update themselves.
- Tracked files must have no local changes, and the checkout must have no local commits.
- `git` and `pnpm` must be on the `PATH` of the gateway. Your service definition sets that `PATH`.
- Linux and macOS only.
- A failed install, build or swap leaves the old version in service. If the new version starts and then fails, Mage does not go back. Read the gateway log on the server.
- Read the release notes first. Make a [Durable backup](durable-operations.md#back-up-durable) when they ask for one.

For tests, the server environment variable `MAGE_UPDATE_SOURCE` names another release source. It is a URL or a file with `tag_name`, `html_url` and `repository`.

## Backups

Back up:

- `$MAGE_HOME/mage.json`, `.env`, agent workspaces, auth/OAuth stores
- canonical `history/` and session maps
- scheduler outputs and board content roots
- `uploads/`, the attachment copies of sandboxed agents with external workspaces
- `auth.db` when multi-user mode is enabled
- `$MAGE_HOME/extensions/projects/` when Projects is on: the Durable backup does not include it

Agent data is in `<workspace>/data`. A backup of `$MAGE_HOME` alone does not include the data of an external agent, so back up its workspace too. The Durable backup did not include `data` before, and does not include it now. A sandboxed agent can read and write `<workspace>/data`, also when the workspace is read-only. On the first start after the upgrade, Mage moves the old data and upload folders of sandboxed external agents. See [Data and upload folders](data-layout.md#data-and-upload-folders).

The agent stores are in the agent workspaces (`<workspace>/durable/`), and a plain file copy of a live store is not a safe backup. Use [Durable backup and restore](durable-operations.md#back-up-durable) for the agent stores, room log, media, conversation files and chat projects. Protect backups as secrets. Stop the gateway or use storage-aware snapshots for the additional data listed above.

## Container isolation

Docker is optional. Use it for untrusted tools, multi-tenant filesystem boundaries, or controlled egress. See [Container isolation](container-isolation.md).

## Operational checks

```bash
curl -fsS http://127.0.0.1:4000/health
curl -fsS http://127.0.0.1:4000/api/agents
pnpm mage auth status
pnpm mage gateway status # macOS service only
```

Gateway stderr and service logs are first troubleshooting source. Confirm configured ports, `MAGE_HOME`, agent folder/id match, credentials, and extension prerequisites.
