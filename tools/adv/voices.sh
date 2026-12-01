#!/usr/bin/env bash
# Advisor voice pack: spoken clips of the final advisor texts for Austria and the nine Bundesländer.
#
#   tools/adv/voices.sh texts [RELEASE]     # print the texts as JSON (no API calls)
#   tools/adv/voices.sh build [RELEASE]     # synthesise missing clips, write data/voice-packs/<release-id>/
#   tools/adv/voices.sh reindex [RELEASE]   # rebuild the index from existing clips (no API calls)
#
# RELEASE is a release id or alias under data/releases/ (default: at). The texts come from the web app's own code
# (tools/adv/node/advice-texts.ts, bundled with esbuild from web/node_modules), so a clip always speaks exactly the
# text the app shows. Each clip is keyed by SHA-256 of (language, advisor id, text); the web shows ▶ only for a
# matching key. Voices and instructions: tools/adv/personas.json. Costs: data/adv/costs.tsv ($5 cap, ADV_BUDGET_USD).
set -euo pipefail

# shellcheck source=tools/adv/lib.sh
source "$(dirname "${BASH_SOURCE[0]}")/lib.sh"

RELEASES="$ADV_ROOT/data/releases"
PACKS="$ADV_ROOT/data/voice-packs"
BITRATE="${ADV_OPUS_BITRATE:-24k}"
COST_PER_CLIP="0.01" # budget guard estimate (observed ~$0.003 per 10 s clip)
JOBS="${ADV_TTS_JOBS:-2}" # more parallel requests run into OpenRouter's in-flight credit reservation (HTTP 402)

usage() {
  sed -n '2,10p' "${BASH_SOURCE[0]}" | sed 's/^# \{0,1\}//'
  exit "${1:-0}"
}

texts() {
  local release="$1" work="${2:-$ADV_DATA/work}" esbuild="${ADV_ESBUILD:-$ADV_ROOT/web/node_modules/.bin/esbuild}"
  [[ -x "$esbuild" ]] || adv_die "run 'npm --prefix web ci' first (esbuild comes with the Angular build)"
  mkdir -p "$work"
  "$esbuild" "$ADV_TOOLS/node/advice-texts.ts" --bundle --platform=node --format=esm --target=node22 \
    --tsconfig="$ADV_ROOT/web/tsconfig.json" \
    --alias:@angular/core="$ADV_TOOLS/node/angular-stub.mjs" \
    --alias:@angular/common="$ADV_TOOLS/node/angular-stub.mjs" \
    --log-level=warning --outfile="$work/advice-texts.mjs"
  node "$work/advice-texts.mjs" "$RELEASES" "$release"
}

# synth ITEM_JSON OUT_DIR: one clip (skips existing).
synth() {
  local item="$1" out="$2" work="$3" key language advisor text voice instructions body headers wav gen cost model reservation date
  key="$(jq -r .key <<<"$item")"
  [[ -s "$out/clips/$key.opus" ]] && return 0
  language="$(jq -r .language <<<"$item")"
  advisor="$(jq -r .advisor <<<"$item")"
  text="$(jq -r .text <<<"$item")"
  voice="$(jq -r --arg id "$advisor" --arg l "$language" '.personas[] | select(.id == $id) | (.voiceByLanguage[$l] // .voice)' "$ADV_PERSONAS")"
  instructions="$(jq -r --arg id "$advisor" --arg l "$language" '.personas[] | select(.id == $id) | .instructions[$l]' "$ADV_PERSONAS")"
  [[ -n "$voice" && -n "$instructions" ]] || adv_die "no voice for advisor $advisor"
  body="$work/tts-$key.json"
  headers="$work/tts-$key.headers"
  wav="$work/tts-$key.wav"
  model="$(jq -r .voiceModel "$ADV_PERSONAS")"
  jq -n --arg model "$model" --arg input "$text" --arg voice "$voice" \
    --arg instructions "$instructions" \
    '{model: $model, input: $input, voice: $voice, instructions: $instructions, response_format: "wav"}' >"$body"
  local attempt
  for attempt in 1 2 3 4 5 6; do
    reservation="$(adv_reserve tts "$model" "$language/$advisor/${key:0:12}" "$COST_PER_CLIP")" || return
    date="$(date -u +%Y-%m-%d)"
    if ! adv_curl --max-time 120 -H 'Content-Type: application/json' --data-binary "@$body" -D "$headers" \
      -o "$wav" "$ADV_API/audio/speech"; then
      adv_info "  $language/$advisor ${key:0:12}: request failed"
      rm -f "$body" "$headers" "$wav"
      return 1
    fi
    # OpenRouter reserves credit per in-flight request and answers 402 while too many are open: wait, retry.
    if grep -qE '^HTTP/[^ ]+ 402([[:space:]]|$)' "$headers" &&
      grep -q 'in_flight_budget' "$wav" 2>/dev/null; then
      adv_settle "$reservation" 0 "" || return
      if ((attempt == 6)); then
        adv_info "  $language/$advisor ${key:0:12}: in-flight credit limit after $attempt attempts"
        return 1
      fi
      sleep $((attempt * 5))
      continue
    fi
    break
  done
  gen="$(sed -n 's/^x-generation-id: *//Ip' "$headers" | tr -d '\r')"
  cost=""
  if [[ -n "$gen" ]]; then cost="$(adv_generation_cost "$gen")"; fi
  adv_settle "$reservation" "$cost" "$gen" || return
  if ! grep -qi '^content-type: audio/' "$headers"; then
    adv_info "  $language/$advisor ${key:0:12}: no audio: $(head -c 300 "$wav")"
    rm -f "$body" "$headers" "$wav"
    return 1
  fi
  ffmpeg -nostdin -loglevel error -y -i "$wav" -c:a libopus -b:a "$BITRATE" -ac 1 -application voip -map_metadata -1 \
    "$work/$key.ogg" || return
  jq --arg date "$date" --arg codec "opus $BITRATE mono" \
    '{model, voice, instructions, date: $date, provider: "OpenRouter", codec: $codec}' "$body" >"$work/$key.json" || return
  mv "$work/$key.json" "$out/.provenance/$key.json" && mv "$work/$key.ogg" "$out/clips/$key.opus" || return
  rm -f "$body" "$headers" "$wav"
  adv_info "  $language/$advisor ${key:0:12}: ok (\$${cost:-?})"
}

cmd_build() (
  local mode="$1" release="${2:-at}" json release_id out failed=0 pids=() item pid work
  adv_require jq ffprobe node flock
  if [[ "$mode" == build ]]; then adv_require curl ffmpeg; fi
  mkdir -p "$ADV_DATA"
  work="$(mktemp -d "$ADV_DATA/voices.XXXXXX")"
  trap 'rm -rf -- "$work"' EXIT
  json="$work/texts.json"
  texts "$release" "$work" >"$json"
  release_id="$(jq -r .releaseId "$json")"
  out="$PACKS/$release_id"
  mkdir -p "$out/clips" "$out/.provenance"
  exec 9>"$out/.build.lock"
  flock -x 9
  adv_info "voice pack $release_id: $(jq '.items | length' "$json") texts"
  if [[ "$mode" == build ]]; then
    # Reuse clips of identical texts from earlier packs: hard links, no API call. The key only covers language, advisor and
    # text, so a clip is reused only when its recorded voice, model and instructions still match the persona.
    local key prior reused=0 language advisor want
    while IFS=$'\t' read -r key language advisor; do
      [[ -s "$out/clips/$key.opus" ]] && continue
      want="$(jq -c --arg id "$advisor" --arg l "$language" '.voiceModel as $m | .personas[] | select(.id == $id)
        | {model: $m, voice: (.voiceByLanguage[$l] // .voice), instructions: .instructions[$l]}' "$ADV_PERSONAS")"
      for prior in "$PACKS"/*/; do
        [[ "${prior%/}" == "$out" ]] && continue
        # Earlier packs keep provenance only inside index.json (the .provenance files are folded in and removed).
        if [[ -s "${prior}clips/$key.opus" && -s "${prior}index.json" ]] &&
          jq -e --arg k "$key" --argjson want "$want" '.clips[$k].provenance
            | select(.model == $want.model and .voice == $want.voice and .instructions == $want.instructions)' \
            "${prior}index.json" >"$work/prov-$key.json" 2>/dev/null; then
          ln -f "${prior}clips/$key.opus" "$out/clips/$key.opus"
          mv "$work/prov-$key.json" "$out/.provenance/$key.json"
          reused=$((reused + 1))
          break
        fi
      done
    done < <(jq -r '.items | unique_by(.key)[] | [.key, .language, .advisor] | @tsv' "$json")
    adv_info "reused $reused clips from earlier packs"
    while IFS= read -r item; do
      synth "$item" "$out" "$work" &
      pids+=("$!")
      if ((${#pids[@]} >= JOBS)); then
        for pid in "${pids[@]}"; do wait "$pid" || failed=$((failed + 1)); done
        pids=()
      fi
    done < <(jq -c '.items | unique_by(.key)[]' "$json")
    for pid in "${pids[@]}"; do wait "$pid" || failed=$((failed + 1)); done
    adv_info "spent so far: \$$(adv_spent) of \$$ADV_BUDGET_USD; failed: $failed"
  fi
  write_index "$json" "$out" "$mode" "$work"
  ((failed == 0))
)

# index.json: every clip of the current texts, with its provenance; clips of older texts are removed.
write_index() {
  local json="$1" out="$2" mode="$3" work="$4"
  local durations="$work/durations.tsv" pending="$work/provenance.jsonl"
  local previous="$out/index.json" key file seconds stale=()
  [[ -f "$previous" ]] || previous=/dev/null
  : >"$durations"
  : >"$pending"
  for file in "$out"/clips/*.opus; do
    [[ -e "$file" ]] || continue
    key="$(basename "$file" .opus)"
    if ! jq -e --arg k "$key" 'any(.items[]; .key == $k)' "$json" >/dev/null; then
      stale+=("$file")
      continue
    fi
    seconds="$(ffprobe -v error -show_entries format=duration -of csv=p=0 "$file")" || return
    printf '%s\t%s\t%s\n' "$key" "$seconds" \
      "$(stat -c %s "$file")" >>"$durations"
    if [[ -f "$out/.provenance/$key.json" ]]; then
      jq -c --arg key "$key" '{key: $key, value: .}' "$out/.provenance/$key.json" >>"$pending"
    fi
  done
  jq -n --slurpfile texts "$json" --slurpfile previous "$previous" --slurpfile pending "$pending" \
    --rawfile durations "$durations" '
    def legacy($pack; $key):
      $pack.clips[$key] as $clip | select($clip != null) |
      $pack.voices[$clip.advisor] as $voice |
      {model: $pack.model, date: $pack.date, voice: $voice.voice, instructions: $voice.instructions[$clip.language],
       provider: $pack.provider, codec: $pack.codec} | with_entries(select(.value != null)) | select(length > 0);
    ($durations | split("\n") | map(select(length > 0) | split("\t") | {key: .[0], value: {seconds: (.[1] | tonumber | . * 10 | round / 10), bytes: (.[2] | tonumber)}}) | from_entries) as $clips |
    ($previous[0] // {}) as $old |
    ($pending | from_entries) as $new |
    {formatVersion: 1, releaseId: $texts[0].releaseId,
     note: "Synthetic speech (AI-generated) of fictional advisor characters, generated from the exact text shown in the app. Label in the app: KI-Stimme / AI voice.",
     clips: ($texts[0].items | map(select($clips[.key]) | .key as $key |
       ($new[$key] // $old.clips[$key].provenance // [legacy($old; $key)][0]) as $provenance |
       {key: $key, value: ({file: ("clips/" + $key + ".opus"), language, advisor, scope, metric} + $clips[$key] +
         (if $provenance != null then {provenance: $provenance} else {} end))}) | from_entries)}
  ' >"$work/index.json" || return
  mkdir -p "$out/LICENSES"
  cp --remove-destination "$ADV_ROOT/LICENSE-ASSETS" "$out/"
  cp --remove-destination "$ADV_ROOT/LICENSES/"{CC0-1.0,CC-BY-4.0}.txt "$out/LICENSES/"
  mv "$work/index.json" "$out/index.json" || return
  if [[ "$mode" == build ]]; then
    for file in "${stale[@]}"; do
      key="$(basename "$file" .opus)"
      rm -f -- "$file" "$out/.provenance/$key.json"
    done
  fi
  while IFS=$'\t' read -r key _; do
    rm -f -- "$out/.provenance/$key.json"
  done <"$durations"
  adv_info "wrote $out/index.json: $(jq '.clips | length' "$out/index.json") clips, $(du -sh "$out" | cut -f1)"
}

main() {
  (($#)) || usage 2
  local cmd="$1"
  shift
  case "$cmd" in
    texts) texts "${1:-at}" ;;
    build | reindex) cmd_build "$cmd" "$@" ;;
    -h | --help) usage 0 ;;
    *) usage 2 ;;
  esac
}

if [[ "${BASH_SOURCE[0]}" == "$0" ]]; then main "$@"; fi
