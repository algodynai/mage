# Desktop packaging

On Apple Silicon, `pnpm --filter @mage/desktop dist` builds an ad-hoc-signed `Mage.app` and DMG in `apps/desktop/release`. It does not use a Developer ID certificate or the notary service.

## Upgrade from Yoplai.app

Quit Yoplai.app before launching Mage.app. On first launch, Mage moves `~/Library/Application Support/Yoplai/home` to `~/Library/Application Support/Mage/home` if the old home has a config and the Mage home is empty or absent. A symlink at the old location preserves absolute paths saved in agents and chats. A running Yoplai process or a non-empty Mage home without a config blocks the move and shows an error with both paths.

`MAGE_HOME` and its deprecated alias `YOPLAI_HOME` bypass the move. Sign in again and select your theme in Mage.app.

## Set up a release Mac

1. In Keychain Access, create a certificate signing request (CSR) with Certificate Assistant.
2. Use the CSR to request a Developer ID Application certificate in the Apple Developer portal.
3. Install the certificate and the Developer ID G2 CA intermediate certificate in Keychain Access.
4. Create an app-specific password in your Apple Account.
5. Store a notarytool profile with the command below. Enter the app-specific password at the prompt.

```sh
xcrun notarytool store-credentials mage-notary --apple-id '<Apple Account>' --team-id '<Team ID>'
```

## Build a release

Get the SHA-1 fingerprint of the Developer ID Application certificate with `security find-identity -v -p codesigning`.
Set `MAGE_MAC_IDENTITY` to that fingerprint.
Set `APPLE_KEYCHAIN_PROFILE` to the profile name.
If `apps/desktop/electron-builder.env` exists, move it before you build a release.

```sh
pnpm --filter @mage/desktop dist:release
```

Find `Mage.app`, the disk image (DMG), the Apple Silicon ZIP, and `latest-mac.yml` in `apps/desktop/release/signed`.
The release build sets the desktop app version from `apps/gateway/package.json` so the app, artifact names, notarization step, and update feed stay in sync. It writes the GitHub releases update feed config (`algodynai/mage`, latest non-prerelease) into the app bundle and lists the ZIP (not the stapled DMG) in `latest-mac.yml`. Ad-hoc `dist` builds set `publish: null`, write no update feed config, and show no update UI.
The release command signs the app and DMG, submits them to Apple, and staples their tickets. It also runs `scripts/packaged-check.mjs` on the signed app: SQLite, offline OCR, text extraction, canvas assets and catalog install through the UI port.

To run the check by hand, use `node apps/desktop/scripts/packaged-check.mjs <app> [reference-app]`. Add a reference app only to compare startup timings.

## Test the updater from source

Source runs have updates turned off by default. To test the update card, download, wait-for-agents, and relaunch flow without an Apple signing certificate, serve a local `latest-mac.yml` and ZIP over HTTP and set `MAGE_DESKTOP_UPDATE_FEED`:

```sh
MAGE_HOME='~/some/dir' MAGE_DESKTOP_UPDATE_FEED=http://127.0.0.1:4567 pnpm desktop
```

Use a persistent `MAGE_HOME` rather than `--fresh`: `--fresh` creates a new `userData` folder on every start and the relaunch keeps `--fresh`, which discards the saved page, unsent drafts, window bounds, and install result.

Local feed mode verifies SHA-512, skips the macOS signature check, and relaunches the source app instead of swapping bundles. Because the old version still runs on the next start, Mage shows the "didn't install" card with the previous page and unsent drafts restored. Packaged builds ignore `MAGE_DESKTOP_UPDATE_FEED`.

## Run the desktop app from source

`pnpm desktop` uses `~/.mage` by default and opens an existing `~/.yoplai` home in place if only that home has a config. To use a different home, set `MAGE_HOME` on the same line:

```sh
MAGE_HOME='~/some/dir' pnpm desktop
```

The desktop app expands a leading `~`. The gateway keeps your `HOME` so the CLI runtime extensions can find their CLIs' own settings. Mage does not read CLI logins or the Keychain.

Use `pnpm desktop --fresh` or `MAGE_DESKTOP_FRESH=1 pnpm desktop` for a new temporary home. Set `MAGE_DESKTOP_DEV_PARENT` to select its parent folder. Fresh mode uses a temporary `HOME`. Each home has separate Electron storage.

**CAUTION:** Do not run a second gateway on the same home. Both gateways can write to the same state files.

In persistent mode, the desktop seed leaves existing config, agent, and session files alone. It creates a config if neither `mage.json` nor `yoplai.json` exists, and adds `OAUTH_ENCRYPTION_KEY` to `.env` only if neither the shell nor the file defines it. It warns about missing agent discovery rules or an unusable `oauth.encryptionKey` without rewriting the config.
