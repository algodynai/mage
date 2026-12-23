default:
    @just --list

# Show commits since the last release tag
unreleased:
    #!/usr/bin/env sh
    last=$(git describe --tags --abbrev=0 2>/dev/null)
    if [ -z "$last" ]; then echo "No tags yet."; exit 0; fi
    n=$(git rev-list --count "$last"..HEAD)
    if [ "$n" -eq 0 ]; then
        echo "Up to date — HEAD is $last, nothing unreleased."
    else
        echo "$n commit(s) since $last:"
        git log --oneline "$last"..HEAD
        echo
        echo "Tag a release? -> just release X.Y.Z \"Title\""
    fi

# Cut a release: check changelog, build signed desktop app, verify artifacts, tag and push, publish GitHub Release
release version title="":
    #!/usr/bin/env sh
    set -e
    raw="{{version}}"
    num="${raw#v}"
    v="v$num"
    t="{{title}}"; [ -n "$t" ] || t="$v"
    # 1. Check the changelog section
    notes=$(awk -v ver="$v" '$0 ~ "^## "ver"([^0-9.]|$)"{flag=1; next} /^## /{flag=0} flag' CHANGELOG.md | awk 'NF{p=1} p')
    if [ -z "$notes" ]; then
        echo "No CHANGELOG.md section for $v — cut the changelog first." >&2
        exit 1
    fi
    # 2. Build and sign the desktop app
    pnpm --filter @mage/desktop dist:release
    # 3. Verify the update files exist and match the release version
    release_dir="apps/desktop/release/signed"
    zip="$release_dir/Mage-${num}-arm64-mac.zip"
    dmg="$release_dir/Mage-${num}-arm64.dmg"
    yml="$release_dir/latest-mac.yml"
    for f in "$zip" "$dmg" "$yml"; do
        if [ ! -s "$f" ]; then
            echo "Missing release file: $f" >&2
            exit 1
        fi
    done
    if ! awk -v num="$num" '$1 == "version:" { v=$2; gsub(/^["'\'']|["'\'']$/, "", v); if (v == num) ok=1 } END { exit ok ? 0 : 1 }' "$yml"; then
        echo "$yml does not declare version $num (check apps/gateway/package.json)." >&2
        exit 1
    fi
    # 4. Create and push the tag (reuse it when retrying after a failed upload on the same commit)
    if git rev-parse -q --verify "refs/tags/$v" >/dev/null; then
        if [ "$(git rev-parse "refs/tags/$v^{commit}")" != "$(git rev-parse HEAD)" ]; then
            echo "Tag $v already exists on a different commit than HEAD." >&2
            exit 1
        fi
    else
        git tag -a "$v" -m "$t"
    fi
    git push origin "$v"
    # 5. Publish the GitHub release with all three files attached before it becomes latest
    printf '%s\n' "$notes" | gh release create "$v" "$zip" "$dmg" "$yml" --title "$v — $t" --notes-file - --latest
    echo "Released $v"

# Deploy to prod: pull latest on ams and restart the gateway
deploy:
    @just unreleased
    @echo
    @echo "Deploying to ams..."
    ssh ams 'cd ~/code/algodyn/mage/platform && git pull origin main && pnpm install && pnpm build && pnpm build:web && mage gateway restart'
