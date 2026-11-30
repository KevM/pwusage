#!/bin/zsh
# Waits for an "iOS Release to TestFlight" run, then gives the uploaded build
# its What to Test notes and submits it to a TestFlight group.
#
# Usage: ./release-beta.sh NOTES_FILE [RUN_ID] [GROUP]
#   NOTES_FILE  plain-text What to Test notes (en-US, 4000 characters max)
#   RUN_ID      GitHub Actions run ID (default: the latest ios-release.yml run)
#   GROUP       TestFlight group name or ID (default: Beta)
#
# Needs gh and asc signed in. An external group (Beta) is submitted for
# Apple's beta review; testers get the build once it is approved.
set -euo pipefail

APP_ID=6818639504
NOTES_FILE=${1:?usage: release-beta.sh NOTES_FILE [RUN_ID] [GROUP]}
RUN_ID=${2:-$(gh run list --workflow ios-release.yml -L 1 --json databaseId --jq '.[0].databaseId')}
GROUP=${3:-Beta}

[[ -r "$NOTES_FILE" ]] || { echo "Cannot read $NOTES_FILE" >&2; exit 1; }
NOTES=$(<"$NOTES_FILE")
(( ${#NOTES} <= 4000 )) || { echo "Notes are ${#NOTES} characters; TestFlight allows 4000" >&2; exit 1; }

# Only builds uploaded after the run started count, so an older build is never picked.
SINCE=$(gh run view "$RUN_ID" --json createdAt --jq .createdAt)
echo "Watching run $RUN_ID (started $SINCE)"
if ! gh run watch "$RUN_ID" --exit-status --interval 60 >/dev/null; then
  echo "Run $RUN_ID did not succeed; nothing submitted" >&2
  gh run view "$RUN_ID" | tail -20 >&2
  exit 1
fi
echo "Run succeeded; waiting for App Store Connect to process the build"

BUILD_JSON=$(asc builds wait --app "$APP_ID" --latest --platform IOS --since "$SINCE" \
  --timeout 45m --fail-on-invalid --output json)
read -r BUILD_ID BUILD_NUMBER <<<"$(print -r -- "$BUILD_JSON" | python3 -c '
import json, sys
d = json.load(sys.stdin)
d = d.get("data", d)
print(d["id"], d["attributes"]["version"])')"
echo "Build $BUILD_NUMBER ($BUILD_ID) is processed"

# create fails if notes already exist for the locale; update them instead.
asc builds test-notes create --build-id "$BUILD_ID" --locale en-US --whats-new "$NOTES" --output table \
  || asc builds test-notes update --build-id "$BUILD_ID" --locale en-US --whats-new "$NOTES" --output table

asc builds add-groups --build-id "$BUILD_ID" --group "$GROUP" --submit --confirm --output table
echo "Build $BUILD_NUMBER submitted to $GROUP"
