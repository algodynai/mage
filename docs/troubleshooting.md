# Troubleshooting

## `mage.json` not found

Confirm `MAGE_HOME` is exported in the terminal running gateway and that `$MAGE_HOME/mage.json` exists.

## Agent missing or invalid

Confirm `$MAGE_HOME/agents/my-agent/agent.yaml` exists and its `id` matches folder name. Check gateway terminal for validation errors.

## Authentication or provider error

Run `pnpm mage auth status`. Re-run `pnpm mage auth login anthropic` if needed, then restart gateway.

## `dist` or CLI module not found

Run `pnpm build && pnpm build:web` before `pnpm mage ...`.

## Port already in use

Change `gateway.port` and `ui.port` in `mage.json`, then use those ports for health and browser checks.

## Docker error

Docker is needed only for agents with `sandbox.enabled: true`. Remove that setting for basic setup or follow [Container isolation](container-isolation.md).
