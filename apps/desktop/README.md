# Desktop packaging

On Apple Silicon, `pnpm --filter @mage/desktop dist` builds an ad-hoc-signed `Mage.app` and DMG in `apps/desktop/release`. It does not use a Developer ID certificate or the notary service.

The build packs the gateway in `Contents/Resources/gateway.asar`. macOS copies, checks, and deletes each app file while the app is closed for an update, so one archive makes the restart much shorter than 33,000 loose files. Native files and the built-in skills stay on disk in `gateway.asar.unpacked`. The build stops if a native file is only in the archive. To list the archive, run `pnpm --filter @mage/desktop exec asar list <app>/Contents/Resources/gateway.asar`.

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
If the notarytool profile lives in a separate keychain (instead of your login keychain), set `APPLE_KEYCHAIN` to that keychain's path and unlock it first.
If `apps/desktop/electron-builder.env` exists, move it before you build a release.

```sh
pnpm --filter @mage/desktop dist:release
```

Find `Mage.app`, the disk image (DMG), the Apple Silicon ZIP (`Mage-X.Y.Z-arm64-mac.zip`), and `latest-mac.yml` in `apps/desktop/release/signed`.
The release build sets the desktop app version from `apps/gateway/package.json` so the app, artifact names, notarization step, and update feed stay in sync. It writes the GitHub releases update feed config (`algodynai/mage`, latest non-prerelease) into the app bundle and lists the ZIP (not the stapled DMG) in `latest-mac.yml`. Ad-hoc `dist` builds set `publish: null`, write no update feed config, and show no update UI.
The release command signs the app and DMG, submits them to Apple, and staples their tickets. It also runs `scripts/packaged-check.mjs` on the signed app: SQLite, built-in skills, image resize, offline OCR, text extraction, canvas assets and catalog install through the UI port.

To run the check by hand, use `node apps/desktop/scripts/packaged-check.mjs <app> [reference-app]`. Add a reference app only to compare startup timings. The reference app must also have `gateway.asar`.

## Publish a release

Every normal release requires a Mac with the Developer ID Application certificate, the `notarytool` profile, and a logged-in `gh` CLI. Bump `apps/gateway/package.json` and cut the `## vX.Y.Z` section in `CHANGELOG.md` first, then run:

```sh
MAGE_MAC_IDENTITY=<sha1> APPLE_KEYCHAIN_PROFILE=mage-notary just release X.Y.Z "Title"
```

`just release` runs five steps in order:

1. Checks that `CHANGELOG.md` has a non-empty `## vX.Y.Z` section.
2. Runs `pnpm --filter @mage/desktop dist:release`. A missing certificate or profile stops here before creating any tag.
3. Checks that `Mage-X.Y.Z-arm64-mac.zip`, `Mage-X.Y.Z-arm64.dmg`, and `latest-mac.yml` exist and that `latest-mac.yml` names `X.Y.Z`.
4. Creates and pushes the annotated tag `vX.Y.Z`. If the tag already exists on `HEAD`, it reuses it.
5. Runs `gh release create` with all three files and `--latest`. Because `gh` uploads files to a draft before publishing, the release only becomes `latest` once all three files are attached.

**Why all three files matter:** `electron-updater` reads `latest-mac.yml` from the GitHub release marked `latest`. After the first signed release, a `latest` release without `latest-mac.yml` and `Mage-X.Y.Z-arm64-mac.zip` breaks update checks for every installed app.

**Retry after a failed upload:** run the same `just release X.Y.Z "Title"` command again. It reuses the existing tag on `HEAD` and re-runs `gh release create`.

**Urgent release without a signed build:** create the GitHub release by hand with `--latest=false` so installed apps keep reading the previous release that has update files:

```sh
gh release create vX.Y.Z --title "vX.Y.Z — Title" --notes-file notes.md --latest=false
```

**First signed release:** users install the first signed release by hand one last time (older builds have no updater). The release after it is the first one that updates inside the app.

**Check after each release:** open the released `Mage.app`, open the gear menu, choose **Check for updates**, and expect **Mage is up to date**. For the first signed release, this is the first proof that the packaged app reads the live GitHub feed.

## Repeat the signed A to B update test

1. In a separate test worktree (never commit these changes), point the `publish` config in `apps/desktop/scripts/mac-release.mjs` to `provider: generic` and `url: http://127.0.0.1:<port>`.
2. Build version A (`apps/gateway/package.json` = `X.Y.Z`) and version B (`X.Y.(Z+1)`) with the same Developer ID certificate via `dist:release`. For a fast certificate-only loop before notarizing, temporarily set `-c.mac.notarize=false` and skip `stapleRelease`.
3. Serve B's `Mage-<B>-arm64-mac.zip` and `latest-mac.yml` on `http://127.0.0.1:<port>` (rate-limit for progress and network-cut checks).
4. Install A in `/Applications`, launch it with `env -u MAGE_HOME -u YOPLAI_HOME` (so A and B share `~/Library/Application Support/Mage/home`), and exercise: Move and restart from the mounted DMG, update A to B from the card, Restart now with an agent running (Natural conversations off and on), normal quit with a downloaded update, network cut, corrupt ZIP (same `latest-mac.yml`), ad-hoc re-signed B (updated size/SHA-512), and failed install (delete the prepared bundle in `~/Library/Caches/ai.mage.desktop.ShipIt/update.*` before restart).
5. On the notarized B ZIP, extract `Mage.app` and confirm `xcrun stapler validate Mage.app` passes. Remove the test app and test home afterward.

## Test the updater from source

Source runs have updates turned off by default. To test the update card, download, wait-for-agents, and relaunch flow without an Apple signing certificate, serve a local `latest-mac.yml` and ZIP over HTTP and set `MAGE_DESKTOP_UPDATE_FEED`:

```sh
MAGE_HOME='~/some/dir' MAGE_DESKTOP_UPDATE_FEED=http://127.0.0.1:4567 pnpm desktop
```

Use a persistent `MAGE_HOME` rather than `--fresh`: `--fresh` creates a new `userData` folder on every start and the relaunch keeps `--fresh`, which discards the saved page, unsent drafts, window bounds, and install result.

Local feed mode verifies SHA-512, skips the macOS signature check, and relaunches the source app instead of swapping bundles. Because the old version still runs on the next start, Mage shows the "didn't install" card with the previous page and unsent drafts restored. Packaged builds ignore `MAGE_DESKTOP_UPDATE_FEED`.

## Google sign-in and the gateway port

The app moves the gateway to a free port when port 4000 is in use. It does not do this when the home has Google sign-in (`extensions.multiUser.oauth.google`) and no `server.baseUrl` or `web.baseUrl`. The gateway then starts on `gateway.port`, else 4000, because Google Cloud has that port in the redirect URL. If the port is in use, the app shows the port number and starts no gateway. See [Google sign-in in the Mac app](../../packages/extensions/multi-user/README.md#google-sign-in-in-the-mac-app).

## Remote access and the UI port

The app moves the UI to a free port when port 3000 is in use. It does not do this when the home has `remoteAccess.hostName` and multi-user is off. The UI then starts on `remoteAccess.uiPort`, else 3000, because your HTTPS proxy sends requests to that port. If the port is in use, the app shows the port number and starts no gateway. The app reads the config at each start. See [Remote access](../../docs/self-hosting.md#remote-access-single-user).

## Renderer error log

The app writes renderer errors to `logs/renderer-errors.log` in its Electron `userData` folder (packaged app: `~/Library/Application Support/Mage/`). The dev app has its own `userData` folder. Nothing leaves the computer.

Each line is one JSON object with `time` and `version`, and these fields:

- `source`: `page`, `error`, `rejection` or `render-process-gone`.
- `name`, `stack` (code locations only, without function names) and `page` (first path segment only).
- No error message, because a message can quote content. The console shows the full error.
- `reason` and `exitCode`, only for `render-process-gone`.

A line is at most 8 KB. A file larger than 1 MB becomes `renderer-errors.1.log`, which replaces the older one.

## Run the desktop app from source

`pnpm desktop` uses `~/.mage` by default and opens an existing `~/.yoplai` home in place if only that home has a config. To use a different home, set `MAGE_HOME` on the same line:

```sh
MAGE_HOME='~/some/dir' pnpm desktop
```

The desktop app expands a leading `~`. The gateway keeps your `HOME` so the CLI runtime extensions can find their CLIs' own settings. Mage does not read CLI logins or the Keychain.

Use `pnpm desktop --fresh` or `MAGE_DESKTOP_FRESH=1 pnpm desktop` for a new temporary home. Set `MAGE_DESKTOP_DEV_PARENT` to select its parent folder. Fresh mode uses a temporary `HOME`. Each home has separate Electron storage.

**CAUTION:** Do not run a second gateway on the same home. Both gateways can write to the same state files.

In persistent mode, the desktop seed leaves existing config, agent, and session files alone. It creates a config if neither `mage.json` nor `yoplai.json` exists, and adds `OAUTH_ENCRYPTION_KEY` to `.env` only if neither the shell nor the file defines it. It warns about missing agent discovery rules or an unusable `oauth.encryptionKey` without rewriting the config.
