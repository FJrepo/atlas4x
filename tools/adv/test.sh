#!/usr/bin/env bash
# Local regressions for paid request admission and voice provenance. All HTTP calls are stubbed.
set -euo pipefail

# shellcheck source=tools/adv/voices.sh
source "$(dirname "${BASH_SOURCE[0]}")/voices.sh"

scratch="$(mktemp -d)"
trap 'rm -rf -- "$scratch"' EXIT
ADV_DATA="$scratch/adv"
ADV_COSTS="$ADV_DATA/costs.tsv"
test_work="$ADV_DATA/work"
mkdir -p "$test_work"
ADV_BUDGET_USD=5.00

test_budget() {
  local worker pid blocked=0 workers=()
  printf 'time\tkind\tmodel\titem\tcost_usd\tgeneration_id\nold\timage\told\told\t4.90\tid\n' >"$ADV_COSTS"

  adv_curl() {
    printf 'HTTP\n' >>"$scratch/requests"
    sleep 0.2
  }

  worker() {
    local reservation
    reservation="$(adv_reserve image model "$1" 0.08)" || return
    adv_curl
    adv_settle "$reservation" "" ""  # the provider never returned a cost
  }

  for worker in {1..6}; do
    worker "$worker" >"$scratch/worker-$worker.log" 2>&1 &
    workers+=("$!")
  done
  for pid in "${workers[@]}"; do
    wait "$pid" || blocked=$((blocked + 1))
  done
  [[ "$blocked" == 5 && "$(wc -l <"$scratch/requests")" == 1 && "$(adv_spent)" == 4.980000 ]]
  [[ "$(awk -F'\t' 'END { print $7 }' "$ADV_COSTS")" == estimate ]]

  # A known charge replaces the reservation. It frees the difference for the next call.
  adv_settle 3 0.05 gen-known
  [[ "$(adv_spent)" == 4.950000 ]]
  local row
  row="$(adv_reserve tts model next 0.05)"
  adv_settle "$row" 0 gen-rejected
  [[ "$(adv_spent)" == 4.950000 ]]
}

test_voice_provenance() {
  local out="$scratch/pack" old new unknown item
  printf -v old '%064d' 1
  printf -v new '%064d' 2
  printf -v unknown '%064d' 3
  mkdir -p "$out/clips" "$out/.provenance"
  ffmpeg -nostdin -loglevel error -f lavfi -i anullsrc -t 0.1 -y "$scratch/audio.wav"
  ffmpeg -nostdin -loglevel error -i "$scratch/audio.wav" -c:a libopus -y "$out/clips/$old.opus"
  cp "$out/clips/$old.opus" "$out/clips/$unknown.opus"
  jq -n --arg old "$old" '{
    model: "old-model", date: "2026-01-01", provider: "OpenRouter", codec: "opus 16k mono",
    voices: {climate: {voice: "OldVoice", instructions: {de: "old instructions"}}},
    clips: {($old): {advisor: "climate", language: "de"}}
  }' >"$out/index.json"
  jq -n --arg old "$old" --arg new "$new" --arg unknown "$unknown" '{
    releaseId: "test",
    items: ([$old, $new, $unknown] | map({key: ., language: "de", advisor: "climate",
                                        scope: "AT", metric: "climate.sunshine", text: "A test sentence."}))
  }' >"$scratch/texts.json"
  cat >"$ADV_DATA/personas.json" <<'JSON'
{"voiceModel":"new-model","personas":[{"id":"climate","voice":"NewVoice","instructions":{"de":"new instructions"}}]}
JSON
  ADV_PERSONAS="$ADV_DATA/personas.json"

  adv_curl() {
    printf 'HTTP/2 200\r\nContent-Type: audio/wav\r\n' >"$test_work/tts-$new.headers"
    cp "$scratch/audio.wav" "$test_work/tts-$new.wav"
  }

  while IFS= read -r item; do
    synth "$item" "$out" "$test_work"
  done < <(jq -c '.items[]' "$scratch/texts.json")
  write_index "$scratch/texts.json" "$out" reindex "$test_work"
  write_index "$scratch/texts.json" "$out" reindex "$test_work"  # verify the carry-forward path as well
  jq -e --arg old "$old" '
    .clips[$old].provenance | .model == "old-model" and .date == "2026-01-01" and
    .voice == "OldVoice" and .instructions == "old instructions" and .codec == "opus 16k mono"
  ' "$out/index.json" >/dev/null
  jq -e --arg new "$new" --arg unknown "$unknown" --arg today "$(date -u +%Y-%m-%d)" '
    (.clips[$new].provenance | .model == "new-model" and .date == $today and
      .voice == "NewVoice" and .instructions == "new instructions") and
    (.clips[$unknown] | has("provenance") | not)
  ' "$out/index.json" >/dev/null
  [[ "$(adv_spent)" == 4.960000 ]]
}

test_budget
test_voice_provenance
printf 'PASS advisor budget reservations and retained voice provenance\n'
