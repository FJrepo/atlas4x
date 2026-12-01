#!/usr/bin/env bash
# Advisor portraits: generate candidates, write the pick page, export the picks.
#
#   tools/adv/portraits.sh generate [--ids a,b] [--count 3]   # candidates -> data/adv/candidates/<id>-<k>.png
#   tools/adv/portraits.sh page                               # data/adv/pick.html (all candidates, picks marked)
#   tools/adv/portraits.sh export                             # picks -> web/src/assets/advisors/*.webp + advisors.json
#
# Personas and prompts: tools/adv/personas.json. Picks: tools/adv/picks.json ({id: candidate file name}).
# Costs of every call are appended to data/adv/costs.tsv; the run stops before the $5 cap (ADV_BUDGET_USD).
set -euo pipefail

# shellcheck source=tools/adv/lib.sh
source "$(dirname "${BASH_SOURCE[0]}")/lib.sh"

CANDIDATES="$ADV_DATA/candidates"
WORK="$ADV_DATA/work"
PICKS="$ADV_TOOLS/picks.json"
ASSETS="$ADV_ROOT/web/src/assets/advisors"
# Local landmark style sheet and optional climate seed. See tools/adv/README.md#portraits.
MAIN_DATA="${ADV_MAIN_DATA:-$(git -C "$ADV_ROOT" worktree list --porcelain | sed -n '1s/^worktree //p')/data}"
REF_SHEET="${ADV_REF_SHEET:-$MAIN_DATA/adv/samples/style-ref.png}"
# The approved climate sample seeds candidate climate-0 (it is not a generation reference any more).
REF_PORTRAIT="${ADV_REF_PORTRAIT:-$MAIN_DATA/adv/samples/climate-gpt-image-2.6-sunburst.png}"
COST_PER_IMAGE="0.08" # budget guard estimate per high-quality 1024 px image (observed ~$0.06)

usage() {
  sed -n '2,10p' "${BASH_SOURCE[0]}" | sed 's/^# \{0,1\}//'
  exit "${1:-0}"
}

prompt_for() {
  local id="$1"
  jq -r --arg id "$id" '
    def role: {climate:"CLIMATE", economy:"ECONOMY", work:"WORK AND JOBS", people:"POPULATION",
               education:"EDUCATION", environment:"PROTECTED LANDSCAPES", heritage:"HERITAGE",
               terrain:"TERRAIN AND SETTLEMENT", tourism:"TOURISM"}[$id];
    .personas[] | select(.id == $id) |
    "Create one square character portrait for a strategy-map app about Austria: the \(role) ADVISOR.\n\n" +
    "Character (fictional, must not resemble any real person, politician, presenter or celebrity): \(.portrait) " +
    "An affectionate Austrian profession archetype, not a caricature.\n\n" +
    "Give this character a face of their own: do not reuse the face, head shape or smile of any other portrait in the set.\n\n" +
    "Style: match the attached reference sheet of our map landmarks exactly: stylised low-poly 3D diorama look, flat matte " +
    "materials, soft studio light from the upper left (north-west), gentle ambient occlusion, a faint light rim, clean " +
    "silhouettes, warm natural palette. Head-and-shoulders bust, three-quarter view, centred, the small scenery element " +
    "behind the right shoulder, plain deep navy background (#0b1424) with a subtle vignette, no frame, no text, no letters " +
    "or numbers, no logos, no flags, no watermark. Natural hands with five fingers."
  ' "$ADV_PERSONAS"
}

# Only the landmark sheet is a reference. An approved portrait as a second reference made the model reuse its face for
# the other women in the set (2026-11-28), so faces are now described per persona instead.
prepare_refs() {
  mkdir -p "$WORK"
  [[ -r "$REF_SHEET" ]] || adv_die "missing style reference $REF_SHEET. See tools/adv/README.md#portraits for ADV_REF_SHEET."
  if [[ ! -s "$WORK/ref-sheet.png" ]]; then
    ffmpeg -nostdin -loglevel error -y -i "$REF_SHEET" -vf "scale='min(1400,iw)':-2" "$WORK/ref-sheet.png"
  fi
}

# generate_one ID K: one candidate; skips existing files.
generate_one() {
  local id="$1" k="$2" out="$CANDIDATES/$1-$2.png" body response cost gen model reservation
  [[ -s "$out" ]] && return 0
  model="$(jq -r .imageModel "$ADV_PERSONAS")"
  body="$(mktemp "$WORK/body.XXXXXX.json")"
  response="$(mktemp "$WORK/resp.XXXXXX.json")"
  prompt_for "$id" >"$CANDIDATES/$id-$k.prompt.txt"
  jq -n --rawfile prompt "$CANDIDATES/$id-$k.prompt.txt" \
    --rawfile sheet <(base64 -w0 "$WORK/ref-sheet.png") \
    --arg model "$model" '
    {model: $model, prompt: $prompt, quality: "high", aspect_ratio: "1:1", output_format: "png", n: 1,
     input_references: [
       {type: "image_url", image_url: {url: ("data:image/png;base64," + $sheet)}}
     ]}' >"$body"
  adv_info "generate $id-$k ..."
  if ! reservation="$(adv_reserve image "$model" "$id-$k" "$COST_PER_IMAGE")"; then
    rm -f "$body" "$response"
    return 1
  fi
  if ! adv_curl --max-time 180 -H 'Content-Type: application/json' --data-binary "@$body" \
    "$ADV_API/images" -o "$response"; then
    rm -f "$body" "$response"
    adv_info "  $id-$k: request failed"
    return 1
  fi
  rm -f "$body"
  cost="$(jq -r '.usage.cost // empty' "$response" 2>/dev/null || true)"
  gen="$(jq -r '.id // empty' "$response" 2>/dev/null || true)"
  if [[ -z "$cost" && -n "$gen" ]]; then cost="$(adv_generation_cost "$gen")"; fi
  adv_settle "$reservation" "$cost" "$gen"
  if ! jq -e '.data[0].b64_json' "$response" >/dev/null 2>&1; then
    adv_info "  $id-$k: no image: $(jq -c '.error // .' "$response" 2>/dev/null | head -c 300)"
    mv "$response" "$WORK/error-$id-$k.json"
    return 1
  fi
  jq -r '.data[0].b64_json' "$response" | base64 -d >"$out"
  rm -f "$response"
  adv_info "  $id-$k: ok (\$${cost:-?})"
}

cmd_generate() {
  local ids="" count=3 id k
  while (($#)); do
    case "$1" in
      --ids) ids="$2"; shift 2 ;;
      --count) count="$2"; shift 2 ;;
      *) usage 2 ;;
    esac
  done
  adv_require jq curl base64 ffmpeg flock
  mkdir -p "$CANDIDATES"
  prepare_refs
  # The approved climate sample counts as candidate 0.
  if [[ ! -s "$CANDIDATES/climate-0.png" && -r "$REF_PORTRAIT" ]]; then
    cp "$REF_PORTRAIT" "$CANDIDATES/climate-0.png"
    cp "$(dirname "$REF_PORTRAIT")/climate-prompt.txt" "$CANDIDATES/climate-0.prompt.txt" 2>/dev/null || true
  fi
  [[ -n "$ids" ]] || ids="$(adv_persona_ids | paste -sd,)"
  local pids=() failed=0
  for id in ${ids//,/ }; do
    for ((k = 1; k <= count; k++)); do
      generate_one "$id" "$k" &
      pids+=("$!")
      # Allow a few requests in flight. Each one reserves its charge before dispatch.
      if ((${#pids[@]} >= 6)); then
        for pid in "${pids[@]}"; do wait "$pid" || failed=$((failed + 1)); done
        pids=()
      fi
    done
  done
  for pid in "${pids[@]}"; do wait "$pid" || failed=$((failed + 1)); done
  adv_info "spent so far: \$$(adv_spent) of \$$ADV_BUDGET_USD; failed: $failed"
  ((failed == 0))
}

html_escape() {
  sed -e 's/&/\&amp;/g' -e 's/</\&lt;/g' -e 's/>/\&gt;/g' -e 's/"/\&quot;/g'
}

cmd_page() {
  adv_require jq
  local page="$ADV_DATA/pick.html" id file name title pick
  [[ -d "$CANDIDATES" ]] || adv_die "no candidates yet (run generate)"
  {
    cat <<'HTML'
<!doctype html><html lang="de"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>Ratgeber-Porträts · Auswahl</title>
<style>
:root{color-scheme:dark}body{background:#0b1424;color:#e6ecf5;font:15px/1.5 system-ui,sans-serif;margin:0 auto;max-width:1500px;padding:24px 16px}
h1{font-size:1.4rem;margin:0 0 4px}h2{font-size:1.15rem;margin:0}p.lead{color:#a9b6cc;margin:0 0 20px}
section{background:#111d33;border-radius:12px;padding:16px;margin:0 0 20px}
.head{display:flex;gap:12px;align-items:baseline;flex-wrap:wrap;margin-bottom:10px}.head small{color:#93a3bd}
.row{display:grid;grid-template-columns:repeat(auto-fill,minmax(280px,1fr));gap:14px}
figure{margin:0;background:#0b1424;border:2px solid #22314f;border-radius:10px;padding:8px}
figure.pick{border-color:#e8b64c;box-shadow:0 0 0 2px #e8b64c55}
figure img{width:100%;height:auto;display:block;border-radius:6px}
figcaption{display:flex;justify-content:space-between;gap:8px;margin-top:6px;font-weight:600}
.badge{background:#e8b64c;color:#1b1405;border-radius:6px;padding:0 8px;font-size:.85rem}
details{margin-top:6px;color:#a9b6cc;font-size:.82rem}details pre{white-space:pre-wrap;margin:6px 0 0}
</style>
<h1>Ratgeber-Porträts – Kandidaten</h1>
<p class="lead">Je Ratgeber drei Kandidaten (Klima: dazu das freigegebene Muster als #0). Goldener Rahmen = vorläufige Wahl.
Bitte die gewünschte Nummer je Ratgeber nennen (z.&nbsp;B. „economy 2, work 3“). Prompt unter „Prompt“.</p>
HTML
    while IFS= read -r id; do
      name="$(jq -r --arg id "$id" '.personas[] | select(.id == $id) | .name' "$ADV_PERSONAS" | html_escape)"
      title="$(jq -r --arg id "$id" '.personas[] | select(.id == $id) | "\(.title.de) · \(.title.en) · Stimme \(.voice)"' "$ADV_PERSONAS" | html_escape)"
      pick="$(jq -r --arg id "$id" '.[$id] // empty' "$PICKS" 2>/dev/null || true)"
      printf '<section id="%s"><div class="head"><h2>%s · %s</h2><small>%s</small></div><div class="row">\n' \
        "$id" "$id" "$name" "$title"
      for file in "$CANDIDATES/$id"-[0-9].png; do
        [[ -e "$file" ]] || continue
        local base k cls="" badge=""
        base="$(basename "$file")"
        k="${base%.png}"
        k="${k##*-}"
        if [[ "$base" == "$pick" ]]; then cls=' class="pick"'; badge='<span class="badge">vorläufige Wahl</span>'; fi
        printf '<figure%s><img loading="lazy" src="candidates/%s" alt="%s #%s"><figcaption><span>%s #%s</span>%s</figcaption>' \
          "$cls" "$base" "$id" "$k" "$id" "$k" "$badge"
        if [[ -r "${file%.png}.prompt.txt" ]]; then
          printf '<details><summary>Prompt</summary><pre>%s</pre></details>' "$(html_escape <"${file%.png}.prompt.txt")"
        fi
        printf '</figure>\n'
      done
      printf '</div></section>\n'
    done < <(adv_persona_ids)
    printf '</html>\n'
  } >"$page"
  adv_info "wrote $page"
}

cmd_export() {
  adv_require jq ffmpeg sha256sum
  [[ -r "$PICKS" ]] || adv_die "missing $PICKS"
  mkdir -p "$ASSETS"
  local id file source source_hash provenance size small_hash large_hash prompt_file framing entries=() date
  date="$(date -u +%Y-%m-%d)"
  while IFS= read -r id; do
    file="$(jq -r --arg id "$id" '.[$id] // empty' "$PICKS")"
    [[ -n "$file" && -r "$CANDIDATES/$file" ]] || adv_die "no readable pick for $id. See tools/adv/README.md#portraits."
    source="$CANDIDATES/$file"
    source_hash="$(sha256sum <"$source" | cut -d ' ' -f1)"
    provenance="$ADV_DATA/provenance/$id/$source_hash"
    mkdir -p "$provenance"
    # Keep the byte-identical candidate so its original C2PA signature remains verifiable.
    cp -- "$source" "$provenance/source.png"
    # Center-cropped square, area-downscaled, WebP. 512 for high-DPI cards, 256 for 1x and lists.
    for size in 512 256; do
      ffmpeg -nostdin -loglevel error -y -i "$source" \
        -vf "crop='min(iw,ih)':'min(iw,ih)',scale=${size}:${size}:flags=area" \
        -c:v libwebp -quality 78 -compression_level 6 -map_metadata -1 "$ASSETS/$id-$size.webp"
    done
    small_hash="$(sha256sum <"$ASSETS/$id-256.webp" | cut -d ' ' -f1)"
    large_hash="$(sha256sum <"$ASSETS/$id-512.webp" | cut -d ' ' -f1)"
    jq -n --arg id "$id" --arg candidate "$file" --arg sourceHash "$source_hash" \
      --arg smallHash "$small_hash" --arg largeHash "$large_hash" '{
      source: {file: "source.png", candidate: $candidate, sha256: $sourceHash},
      exports: {($id + "-256.webp"): $smallHash, ($id + "-512.webp"): $largeHash}
    }' >"$provenance/portraits.json"
    prompt_file="$CANDIDATES/${file%.png}.prompt.txt"
    framing='{}'
    if [[ -r "$ASSETS/advisors.json" ]]; then
      framing="$(jq -c --arg id "$id" --arg file "$file" '
        [.advisors[] | select(.id == $id and .image.candidate == $file) | .image
          | {focalPoint, alt} | with_entries(select(.value != null))][0] // {}' "$ASSETS/advisors.json")"
    fi
    entries+=("$(jq -n --arg id "$id" --arg file "$file" --rawfile prompt "$prompt_file" --arg date "$date" \
      --argjson framing "$framing" --slurpfile personas "$ADV_PERSONAS" '
      ($personas[0]) as $all | ($all.personas[] | select(.id == $id)) as $p |
      {id: $id, name: $p.name, title: $p.title, character: $p.character,
       voice: {model: $all.voiceModel, name: $p.voice, instructions: $p.instructions},
       image: ({files: {"256": ($id + "-256.webp"), "512": ($id + "-512.webp")}} + $framing +
               {model: $all.imageModel, provider: "OpenRouter", prompt: ($prompt | rtrimstr("\n")),
                candidate: $file, seed: null, date: $date})}')")
  done < <(adv_persona_ids)
  printf '%s\n' "${entries[@]}" | jq -s '{
    formatVersion: 1,
    note: "Fictional characters; any resemblance to real persons is unintended. Portraits are AI-generated (OpenAI GPT Image via OpenRouter), voices are AI-generated (Google Gemini TTS via OpenRouter); outputs used under the providers'\'' terms (output owned by the user, no likeness of real persons). Labelled as AI-generated in the app (EU AI Act Art. 50 transparency).",
    advisors: .}' >"$ASSETS/advisors.json"
  du -cb "$ASSETS"/*.webp | tail -1 | awk '{ printf "advisor WebP total: %d bytes\n", $1 }' >&2
}

main() {
  (($#)) || usage 2
  local cmd="$1"
  shift
  case "$cmd" in
    generate) cmd_generate "$@" ;;
    page) cmd_page "$@" ;;
    export) cmd_export "$@" ;;
    -h | --help) usage 0 ;;
    *) usage 2 ;;
  esac
}

main "$@"
