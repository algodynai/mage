<div align="center">

<img src="docs/assets/readme/icon.png" alt="" width="88">

<h1>Mage</h1>

**AI coworkers that work with your whole team.**

Give every job its own agent, with a name, a memory and the right tools.<br>Chat with them alone or in shared rooms, on your own Mac or server.

<a href="https://github.com/algodynai/mage/releases/latest"><img src="docs/assets/readme/download-mac.png" alt="Download for Mac" height="44"></a>

[Run from source](#run-from-source) &nbsp;·&nbsp; [Docs](docs/README.md) &nbsp;·&nbsp; [uxmage.com](https://uxmage.com)

<br>

</div>

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/assets/readme/hero-dark.png">
  <img src="docs/assets/readme/hero-light.png" alt="The Mage app. In the Sales &amp; renewals room, Mira and Nora ask two agents, Milo and Juno, about this month's renewals. Milo shares a file and sends one quote after Mira approves it.">
</picture>

## What you can do

<table>
  <tr>
    <td width="50%" valign="top">
      <picture>
        <source media="(prefers-color-scheme: dark)" srcset="docs/assets/readme/schedule-dark.png">
        <img src="docs/assets/readme/schedule-light.png" alt="An agent schedules a daily ticket digest for 07:00 and posts it the next morning.">
      </picture>
      <br><b>Wake up to finished work</b><br>
      Run agents on a <a href="docs/scheduling.md">schedule</a>, or start them from a <a href="docs/webhooks.md">webhook</a>.
    </td>
    <td width="50%" valign="top">
      <picture>
        <source media="(prefers-color-scheme: dark)" srcset="docs/assets/readme/delegate-dark.png">
        <img src="docs/assets/readme/delegate-light.png" alt="An agent opens a ticket and splits the work between three subagents.">
      </picture>
      <br><b>Split big jobs</b><br>
      One agent hands parts to <a href="packages/extensions/subagents/README.md">subagents</a> and reports back.
    </td>
  </tr>
  <tr>
    <td width="50%" valign="top">
      <picture>
        <source media="(prefers-color-scheme: dark)" srcset="docs/assets/readme/approve-dark.png">
        <img src="docs/assets/readme/approve-light.png" alt="An agent asks to move four invoice PDFs, with Allow and Refuse buttons.">
      </picture>
      <br><b>Decide what touches your computer</b><br>
      Remote agents <a href="docs/linked-gateways.md#let-a-remote-agent-use-your-machine">ask before they change files</a> or run commands.
    </td>
    <td width="50%" valign="top">
      <picture>
        <source media="(prefers-color-scheme: dark)" srcset="docs/assets/readme/dashboard-dark.png">
        <img src="docs/assets/readme/dashboard-light.png" alt="A hiring pipeline dashboard built by an agent.">
      </picture>
      <br><b>Ask for a dashboard</b><br>
      Agents build <a href="docs/web-ui.md">live pages</a> you can share with your team.
    </td>
  </tr>
</table>

## Works with what you have

- **Models:** Claude or ChatGPT subscription, or an API key from [other providers](docs/models-and-skills.md)
- **Coding CLIs:** Claude Code, Codex, OpenCode and Pi, as [extensions](docs/extensions.md)
- **Chat apps:** [Slack](packages/extensions/slack/README.md), [Mattermost](packages/extensions/mattermost/README.md), [Discord](docs/discord.md), [Telegram](packages/extensions/telegram/README.md), [IRC](packages/extensions/irc/README.md)
- **Tools:** MCP servers, [skills](docs/models-and-skills.md) and [extensions](docs/extensions.md)

## Install

### Mac app

1. [Download the latest DMG](https://github.com/algodynai/mage/releases/latest). You need an Apple silicon Mac with macOS 13 or later.
2. Open Mage. Setup helps you connect a model and create your first agent.

The app is signed and updates itself.

### Run from source

For Linux, servers and development. You need Git, Node.js 22.19 or later, and [pnpm](https://pnpm.io/installation).

**1. Build Mage**

```bash
git clone https://github.com/algodynai/mage.git
cd mage
pnpm install && pnpm build && pnpm build:web
```

**2. Create your first agent**

Skip this step if you already have a `~/.mage` folder: it would replace your settings.

```bash
mkdir -p ~/.mage/agents/juno

cat > ~/.mage/mage.json <<'JSON'
{ "version": 3 }
JSON

cat > ~/.mage/agents/juno/agent.yaml <<'YAML'
id: juno
name: Juno
model:
  provider: anthropic
  model: claude-sonnet-5-5
YAML
```

**3. Sign in and start**

```bash
pnpm mage auth login anthropic
pnpm mage gateway
```

Open <http://127.0.0.1:3000> and say hello to Juno.

Using another provider? See [models](docs/models-and-skills.md). Something wrong? See [troubleshooting](docs/troubleshooting.md).

## Where your data lives

Mage keeps your settings, conversations and files in `~/.mage`, on the machine that runs it. Your messages go to the model provider you choose, and to any chat app or tool you connect.

Mage listens only on your machine by default. Before you open it to others, read [self-hosting](docs/self-hosting.md). To isolate what agents can run, use [container sandboxes](docs/container-isolation.md).

## Docs

| I want to… | Read |
|---|---|
| Run Mage on a server | [Self-hosting](docs/self-hosting.md) |
| Set up accounts and teams | [Multi-user](packages/extensions/multi-user/README.md) |
| Connect my Mac to a team gateway | [Linked gateways](docs/linked-gateways.md) |
| Set project rules and notes | [Project board](docs/web-ui.md#project-board) |
| Change settings, agents or models | [Configuration](docs/configuration.md) |
| Use the command line or the API | [CLI](docs/cli.md) · [API](docs/api.md) |
| Work on Mage itself | [Development](docs/development.md) |

See [all docs](docs/README.md) and the [changelog](CHANGELOG.md). Found a bug? [Open an issue](https://github.com/algodynai/mage/issues).

## License

Mage is open source under the [GNU AGPL 3.0](LICENSE). You can use it, change it and host it. If you change Mage and let others use it over a network, you must offer them your source code.

The extension SDK in [`packages/shared`](packages/shared) uses the [MIT license](packages/shared/LICENSE).
