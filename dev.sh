#!/usr/bin/env bash
# Serve a PR (or folder) from the local sandbox to your devices.
#
#   ./dev.sh 574             # the web app, from the folder that has PR #574's branch
#   ./dev.sh                 # this checkout
#   ./dev.sh 574 --install   # also build the iOS app, install it on your iPhone and open it
#   ./dev.sh 574 --xcode     # also open it in Xcode, set to run on your iPhone (for logs)
#   ./dev.sh 574 --restore   # first go back to before a migration that has since been edited
#
# Setup and settings: cmd/next-app/README.md, "Testing on a device".
set -euo pipefail

home="${SANDBOX_HOME:-$HOME/.pwusage-sandbox}"
settings="$home/env"
container=supabase_db_pwusage-sandbox
repo="$(cd "$(dirname "$0")" && pwd)"
target=""
restore=""
install=""
xcode=""
port=5173

die() { echo "dev.sh: $*" >&2; exit 1; }
say() { echo "==> $*"; }

while [ $# -gt 0 ]; do
    case "$1" in
        --restore) restore=yes ;;
        --install) install=yes ;;
        --xcode) xcode=yes ;;
        --repo) repo="$2"; shift ;;
        -h|--help) sed -n '2,10p' "$0"; exit 0 ;;
        -*) die "unknown option: $1" ;;
        *) target="$1" ;;
    esac
    shift
done

# --- Which folder ----------------------------------------------------------------
if [[ "$target" =~ ^[0-9]+$ ]]; then
    branch="$(cd "$repo" && gh pr view "$target" --json headRefName -q .headRefName)" || die "cannot read PR #$target"
    folder="$(git -C "$repo" worktree list --porcelain |
        awk -v ref="branch refs/heads/$branch" '/^worktree /{dir=substr($0, 10)} $0 == ref {print dir}')"
    if [ -z "$folder" ]; then
        # Nobody has the branch checked out: keep a copy of our own, at the pushed commit.
        folder="$home/pr-$target"
        git -C "$repo" fetch -q origin "$branch"
        # FETCH_HEAD belongs to the checkout that fetched, so name the commit for the copy.
        commit="$(git -C "$repo" rev-parse FETCH_HEAD)"
        if [ -d "$folder" ]; then git -C "$folder" checkout -q --detach "$commit"
        else git -C "$repo" worktree add -q --detach "$folder" "$commit"; fi
    fi
else
    folder="$(git -C "${target:-$repo}" rev-parse --show-toplevel)" || die "not a checkout: $target"
fi
next="$folder/cmd/next-app"
ios="$folder/cmd/ios-app"
say "Using $folder"

grep -q DEV_PUBLIC_ORIGIN "$next/next.config.ts" 2>/dev/null ||
    die "$folder cannot be served to a device yet: merge main into its branch first."

# --- Settings --------------------------------------------------------------------
[ -f "$settings" ] || die "put the sandbox settings in $settings (see the README)."
# Exported rather than passed to node as --env-file, which Next refuses to hand to its workers.
# The file wins over anything exported in this shell and over the folder's own .env files.
unset DATABASE_URL DEV_PUBLIC_ORIGIN NEXT_PUBLIC_APP_URL
while IFS= read -r -d '' pair; do export "$pair"; done < <(node -e '
    const text = require("fs").readFileSync(process.argv[1], "utf8");
    for (const [key, value] of Object.entries(require("util").parseEnv(text))) process.stdout.write(`${key}=${value}\0`);
' "$settings")
[[ "${DATABASE_URL:-}" =~ @(127\.0\.0\.1|localhost)[:/] ]] || die "DATABASE_URL in $settings must be the local sandbox database."
origin="${DEV_PUBLIC_ORIGIN:-}"
origin="${origin%/}"
[ -n "$origin" ] || die "set DEV_PUBLIC_ORIGIN in $settings."

if listener="$(lsof -nP -tiTCP:$port -sTCP:LISTEN)"; then
    die "port $port is in use by process $listener. Stop that server first."
fi

# The phone is an extra: whatever goes wrong with it, the web app is still served.
phone_problem=""
no_phone() { phone_problem="$*"; install=""; }
# SANDBOX_DEVICE (a name or UDID), or else the only iPhone. Worth a word only if it was wanted.
device=""
if [ -n "$install$xcode" ]; then
    quiet=""
    [ -n "$install${SANDBOX_DEVICE:-}" ] || quiet=yes
    list="$(mktemp)"
    xcrun devicectl list devices -q --json-output "$list" >/dev/null 2>&1 || true
    device="$(node -e '
        const [file, wanted, quiet] = process.argv.slice(1);
        let real = [];
        try {
            real = JSON.parse(require("fs").readFileSync(file, "utf8")).result.devices
                .filter((d) => d.hardwareProperties.reality === "physical");
        } catch {}
        const found = real.filter((d) => wanted
            ? [d.deviceProperties.name, d.hardwareProperties.udid].includes(wanted)
            : d.hardwareProperties.deviceType === "iPhone");
        if (found.length === 1) process.stdout.write(found[0].hardwareProperties.udid);
        else if (!quiet) console.error(`devices: ${real.map((d) => d.deviceProperties.name).join(", ") || "none"}`);
    ' "$list" "${SANDBOX_DEVICE:-}" "$quiet")" || device=""
    rm -f "$list"
    if [ -n "$install" ] && [ -z "$device" ]; then
        no_phone "cannot tell which phone to install on. Set SANDBOX_DEVICE in $settings to its name."
    fi
fi

# --- Database --------------------------------------------------------------------
if ! docker info >/dev/null 2>&1; then
    say "Starting Docker Desktop"
    open -a Docker || die "start Docker Desktop first."
    for _ in $(seq 1 90); do docker info >/dev/null 2>&1 && break; sleep 2; done
fi
running="$(docker ps -q -f "name=^${container}\$")" || die "Docker did not start. Open Docker Desktop and try again."
[ -n "$running" ] || (cd "$home" && supabase db start)

applied_versions() {
    docker exec "$container" psql -U postgres -At -c 'SELECT version FROM supabase_migrations.schema_migrations'
}
wait_for_database() {
    for _ in $(seq 1 60); do docker exec "$container" pg_isready -q -U postgres && return; sleep 1; done
    die "the database did not come back."
}
# A copy of the database's files, taken or put back while it is stopped.
volume_tar() {
    local image
    image="$(docker inspect -f '{{.Config.Image}}' "$container")"
    docker stop "$container" >/dev/null
    docker run --rm --entrypoint sh -v "$container:/data" -v "$home/snapshots:/snapshots" "$image" -c "$1"
    docker start "$container" >/dev/null
    wait_for_database
}

staged="$(mktemp -d)"
trap 'rm -rf "$staged"' EXIT
cp "$next"/db-migrations/*.sql "$staged/"
# Scheduled jobs must reach nothing from the sandbox.
for file in "$staged"/*.sql; do
    sed -i.bak 's#{{BATTERY_RESTORE_CRON_TARGET_URL}}#http://127.0.0.1:9/api/cron/restore-reserve#g; s#{{CRON_SECRET}}#sandbox-local-only#g' "$file"
    rm "$file.bak"
done
mkdir -p "$home/supabase/migrations" "$home/snapshots"

# Supabase records only that a migration ran, so an edit to one would be skipped.
first_edited() {
    local applied name file
    applied="$(applied_versions)"
    for file in "$staged"/*.sql; do
        name="$(basename "$file")"
        grep -qx "${name%%_*}" <<<"$applied" || continue
        [ -f "$home/supabase/migrations/$name" ] || continue
        cmp -s "$file" "$home/supabase/migrations/$name" || { echo "$name"; return; }
    done
}

edited="$(first_edited)"
if [ -n "$edited" ]; then
    snapshot=""
    for file in "$home"/snapshots/before-*.tar; do
        [ -f "$file" ] || continue
        version="${file##*/before-}"
        [[ ! "${version%.tar}" > "${edited%%_*}" ]] && snapshot="${file##*/}"
    done
    [ -n "$snapshot" ] || die "$edited was edited after it ran here, and there is no snapshot from before it."
    [ -n "$restore" ] || die "$edited was edited after it ran here. Add --restore to go back to $snapshot; changes made since are lost and you may need to sign in again."
    say "Restoring $snapshot"
    volume_tar "find /data -mindepth 1 -delete && tar -C /data -xf /snapshots/$snapshot"
    applied="$(applied_versions)"
    for file in "$home"/supabase/migrations/*.sql; do
        name="$(basename "$file")"
        grep -qx "${name%%_*}" <<<"$applied" || rm "$file"
    done
fi

applied="$(applied_versions)"
new=()
for file in "$staged"/*.sql; do
    name="$(basename "$file")"
    grep -qx "${name%%_*}" <<<"$applied" || new+=("$file")
done
if [ ${#new[@]} -gt 0 ]; then
    first="$(basename "${new[0]}")"
    say "Applying ${#new[@]} new migration(s), after a snapshot"
    volume_tar "tar -C /data -cf /snapshots/before-${first%%_*}.tar ."
    cp "${new[@]}" "$home/supabase/migrations/"
    (cd "$home" && supabase migration up --include-all)
fi

# --- Web -------------------------------------------------------------------------
if [ ! -f "$next/node_modules/.package-lock.json" ] || [ "$next/package-lock.json" -nt "$next/node_modules/.package-lock.json" ]; then
    say "Installing dependencies"
    (cd "$next" && npm ci --no-audit --no-fund)
fi
wasm="$next/wasm/pwusage-core.wasm"
if [ ! -f "$wasm" ] || [ -n "$(find "$ios/Packages/PWUsageCore/Sources" "$next/wasm" -name '*.swift' -newer "$wasm" 2>/dev/null | head -1)" ]; then
    say "Building the shared core for the web"
    bash "$next/scripts/build-pwusage-core-wasm.sh"
fi

tailscale_cli="$(command -v tailscale || echo /Applications/Tailscale.app/Contents/MacOS/Tailscale)"
"$tailscale_cli" serve --bg --yes $port >/dev/null

# --- iOS -------------------------------------------------------------------------
if [ -n "$install$xcode" ]; then
    say "Preparing the iOS app, signing in to $origin"
    "$ios/generate.sh" >/dev/null
    # The generated project is ignored by git, so this leaves the branch untouched.
    project="$ios/PWUsage.xcodeproj/project.pbxproj"
    sed -i.bak -E "s#(PWUSAGE_DEBUG_API_ORIGIN = )\"[^\"]*\";#\\1\"$origin\";#" "$project"
    rm "$project.bak"
    grep -qF "$origin" "$project" || die "could not point the Xcode project at $origin."
fi

# Xcode starts a new checkout on a simulator. Every checkout's window has the same name, so
# this finds ours by path and addresses it by position.
choose_in_xcode() {
    osascript - "$1" "$2" <<'APPLESCRIPT'
on run argv
    set {projectPath, wantedId} to {item 1 of argv, item 2 of argv}
    tell application "Xcode"
        repeat 90 times
            repeat with i from 1 to (count of workspace documents)
                set chosen to missing value
                try
                    if path of workspace document i is projectPath and loaded of workspace document i then
                        repeat with candidate in (get run destinations of workspace document i)
                            try
                                if device identifier of device of candidate is wantedId then set chosen to contents of candidate
                            end try
                        end repeat
                    end if
                end try
                if chosen is not missing value then
                    set active run destination of workspace document i to chosen
                    return
                end if
            end repeat
            delay 1
        end repeat
    end tell
    error "Xcode did not offer the phone"
end run
APPLESCRIPT
}
if [ -n "$xcode" ]; then
    say "Opening Xcode"
    open "$ios/PWUsage.xcodeproj"
    # In the background: Xcode takes a while to load, and the server need not wait for it.
    if [ -n "$device" ]; then
        (choose_in_xcode "$ios/PWUsage.xcodeproj" "$device" >/dev/null 2>&1 ||
            echo "dev.sh: could not select your phone in Xcode. Is your terminal allowed to control it? (System Settings, Privacy & Security, Automation)" >&2) &
    fi
fi

# Debug only: a Release build talks to production.
if [ -n "$install" ]; then
    say "Building for your iPhone (a few minutes the first time)"
    derived="$ios/build/dev-sh"
    mkdir -p "$derived"
    if ! xcodebuild -project "$ios/PWUsage.xcodeproj" -scheme PWUsage -configuration Debug -destination "id=$device" \
        -derivedDataPath "$derived" -allowProvisioningUpdates build >"$derived/build.log" 2>&1; then
        grep 'error:' "$derived/build.log" | head -20 >&2 || true
        no_phone "the iOS build failed. Full log: $derived/build.log"
    else
        say "Installing"
        xcrun devicectl device install app --device "$device" "$derived/Build/Products/Debug-iphoneos/PWUsage.app" >/dev/null ||
            no_phone "could not install. Is the phone nearby and unlocked?"
    fi
fi

# --- Serve -----------------------------------------------------------------------
say "Serving $origin (Ctrl-C to stop)"
# Said last, so that it is still on screen under the server's output.
[ -z "$phone_problem" ] || echo "dev.sh: not installed on your iPhone: $phone_problem" >&2
cd "$next"
rm -rf "$staged"
# Opened once the server is listening, so the app's first requests find it.
if [ -n "$install" ]; then
    (
        for _ in $(seq 1 60); do
            if lsof -nP -tiTCP:$port -sTCP:LISTEN >/dev/null; then
                xcrun devicectl device process launch --device "$device" --terminate-existing fm.rodeo.pwusage >/dev/null 2>&1 ||
                    say "Installed. Unlock your phone and open PWUsage."
                break
            fi
            sleep 1
        done
    ) &
fi
# Timestamp HTTP request lines while keeping the server in the foreground.
exec node node_modules/next/dist/bin/next dev -p "$port" \
    > >(perl -pe 'BEGIN { $| = 1 } print scalar(localtime), " " if /^\s*(?:GET|POST|PUT|PATCH|DELETE|HEAD|OPTIONS)\s+\//') \
    2> >(perl -pe 'BEGIN { $| = 1 } print scalar(localtime), " " if /^\s*(?:GET|POST|PUT|PATCH|DELETE|HEAD|OPTIONS)\s+\//' >&2)
