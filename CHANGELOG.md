# Mage Release Notes

All notable changes to Mage are documented here. The format is based on
[Keep a Changelog](https://keepachangelog.com/en/1.1.0/), and this project
adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html) (pre-1.0:
the minor slot carries breaking changes, the patch slot carries compatible ones).

Breaking changes are marked **⚠ BREAKING**.

## [Unreleased]

**Upgrade (Projects):** `extensions.projects` belonged to a removed feature and was ignored. A leftover block with `enabled: true` now turns the new Projects feature on. Remove the block if you do not want it.

### Added

- The gateway gives the context, cache and cost of Main or a private thread, since the last memory refresh (`GET /api/agents/:id/context`). On a multi-user gateway, superadmins can read it by default. `contextDetails.multiUser` changes who can. See [Context details](docs/api.md#context-details).
