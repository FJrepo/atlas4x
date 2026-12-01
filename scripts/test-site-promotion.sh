#!/usr/bin/env bash
# Simulate a publisher alias change between selection and promotion.
set -euo pipefail
# shellcheck source=scripts/lib/common.sh
source "$(dirname "${BASH_SOURCE[0]}")/lib/common.sh"
# shellcheck source=scripts/lib/site-promotion.sh
source "$ATLAS_ROOT/scripts/lib/site-promotion.sh"
scratch="$(mktemp -d)"
trap 'rm -rf -- "$scratch"' EXIT
touch "$scratch/.publish.lock"
printf '{"at-public":"first"}\n' >"$scratch/aliases.json"
selected="$(jq -er '."at-public"' "$scratch/aliases.json")"
printf '{"at-public":"next"}\n' >"$scratch/aliases.json"
if (lock_site_edition "$scratch" "$selected"); then exit 1; fi
lock_site_edition "$scratch" next
# A POSIX record lock, the family Java FileChannel.lock uses, conflicts with the held lock.
python3 - "$scratch/.publish.lock" <<'PY'
import fcntl, sys
with open(sys.argv[1], 'r+') as lock:
    try:
        fcntl.lockf(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
    except BlockingIOError:
        pass
    else:
        sys.exit('Publisher could move the alias during promotion')
PY
echo 'PASS alias rollover and promotion lock'

id='at-2026.1+rules-0.1.0-public'
first=1111111111111111111111111111111111111111
next=2222222222222222222222222222222222222222
printf 'archive' >"$scratch/$id.zip"
digest="$(sha256sum <"$scratch/$id.zip" | cut -d ' ' -f 1)"
printf '{"edition":"%s","commit":"%s"}\n' "$id" "$first" >"$scratch/build.json"
[[ "$(edition_source_commit "$id" "$digest" "$next" "$scratch" '')" == "$first" ]]
jq -n --arg id "$id" --arg commit "$first" --arg hash "$digest" \
  '{edition:$id,sourceCommit:$commit,zipSha256:$hash}' >"$scratch/$id.build.json"
[[ "$(edition_source_commit "$id" "$digest" "$next" "$scratch" '')" == "$first" ]]
jq --arg commit "$next" '.sourceCommit=$commit' "$scratch/$id.build.json" >"$scratch/conflict"
if (edition_source_commit "$id" "$digest" "$next" "$scratch" "$scratch/conflict"); then exit 1; fi
echo 'PASS original ZIP provenance across legacy migration, retirement and conflicting records'
