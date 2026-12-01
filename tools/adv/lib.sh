#!/usr/bin/env bash
# Shared helpers for tools/adv/*.sh (sourced, not executed).
# OpenRouter credentials come from the environment or a local file. Curl receives the header on stdin.

ADV_ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
ADV_TOOLS="$ADV_ROOT/tools/adv"
ADV_DATA="$ADV_ROOT/data/adv"
ADV_PERSONAS="$ADV_TOOLS/personas.json"
ADV_COSTS="$ADV_DATA/costs.tsv"
ADV_KEY_FILE="${XDG_CONFIG_HOME:-$HOME/.config}/openrouter/api_key"
ADV_API="https://openrouter.ai/api/v1"
# Default spending cap across portrait and voice generation.
ADV_BUDGET_USD="${ADV_BUDGET_USD:-5.00}"

adv_die() {
  printf 'error: %s\n' "$*" >&2
  exit 1
}

adv_info() {
  printf '%s\n' "$*" >&2
}

adv_require() {
  local tool
  for tool in "$@"; do
    command -v "$tool" >/dev/null 2>&1 || adv_die "$tool is required"
  done
}

# curl with the bearer header supplied as a config on stdin. Remaining arguments go to curl.
adv_curl() {
  local key="${OPENROUTER_API_KEY:-}"
  if [[ -z "$key" ]]; then
    [[ -r "$ADV_KEY_FILE" ]] || adv_die "set OPENROUTER_API_KEY or provide $ADV_KEY_FILE"
    key="$(<"$ADV_KEY_FILE")"
  fi
  key="${key//[$'\r\n ']/}"
  [[ "$key" =~ ^[A-Za-z0-9_-]+$ ]] || adv_die "invalid OpenRouter API key"
  printf 'header = "Authorization: Bearer %s"\n' "$key" | env -u OPENROUTER_API_KEY curl -sS -K - "$@"
}

adv_costs_init() {
  if [[ ! -s "$ADV_COSTS" ]]; then
    printf 'time\tkind\tmodel\titem\tcost_usd\tgeneration_id\tcost_basis\n' >"$ADV_COSTS"
  elif [[ "$(head -n 1 "$ADV_COSTS")" == $'time\tkind\tmodel\titem\tcost_usd\tgeneration_id' ]]; then
    sed -i '1s/$/\tcost_basis/' "$ADV_COSTS"
  fi
}

# Read the same ledger for reporting and admission. Estimate blank costs from older runs too.
adv_total() {
  awk -F'\t' -v next_cost="${1:-}" -v budget="$ADV_BUDGET_USD" '
    NR > 1 { total += ($5 != "" ? $5 : ($2 == "tts" ? 0.01 : 0.08)) }
    END {
      printf "%.6f\n", total
      if (next_cost != "" && sprintf("%.12f", total + next_cost) + 0 > budget + 0) exit 1
    }
  ' "$ADV_COSTS"
}

adv_spent() {
  mkdir -p "$ADV_DATA" || return
  (
    flock -x 9 || return
    adv_costs_init && adv_total
  ) 9>>"$ADV_COSTS.lock"
}

# adv_reserve KIND MODEL ITEM EXPECTED — charge before dispatch and return the stable ledger row number.
adv_reserve() (
  local kind="$1" model="$2" item="$3" expected="$4" spent row
  flock -x 9 || return
  adv_costs_init || return
  if ! spent="$(adv_total "$expected")"; then
    adv_die "budget: committed \$$spent, next call ~\$$expected would exceed the cap of \$$ADV_BUDGET_USD"
  fi
  row="$(awk 'END { print NR + 1 }' "$ADV_COSTS")" || return
  printf '%s\t%s\t%s\t%s\t%s\t\testimate\n' \
    "$(date -u +%Y-%m-%dT%H:%M:%SZ)" "$kind" "$model" "$item" "$expected" >>"$ADV_COSTS" || return
  printf '%s\n' "$row"
) 9>>"$ADV_COSTS.lock"

# adv_settle ROW COST GENERATION_ID — replace the estimate only when the actual charge is known.
# The lock file stays in place across the atomic ledger replacement.
adv_settle() (
  local row="$1" cost="$2" generation="$3" tmp
  [[ "$cost" =~ ^[0-9]+([.][0-9]+)?([eE][+-]?[0-9]+)?$ ]] || cost=""
  [[ -n "$cost" || -n "$generation" ]] || return 0
  flock -x 9 || return
  tmp="$(mktemp "$ADV_COSTS.XXXXXX")" || return
  trap 'rm -f "$tmp"' EXIT
  awk -F'\t' -v OFS='\t' -v row="$row" -v cost="$cost" -v gen="$generation" '
    NR == row && $7 == "estimate" {
      $6 = gen
      if (cost != "") { $5 = cost; $7 = "actual" }
      found = 1
    }
    { print }
    END { if (!found) exit 1 }
  ' "$ADV_COSTS" >"$tmp" && mv -f "$tmp" "$ADV_COSTS"
) 9>>"$ADV_COSTS.lock"

# Cost of a generation by id (for endpoints that return raw bytes instead of a JSON usage block).
adv_generation_cost() {
  local id="$1" tries cost
  for tries in 1 2 3 4 5 6; do
    cost="$(adv_curl "$ADV_API/generation?id=$id" | jq -r '.data.total_cost // empty' 2>/dev/null || true)"
    if [[ -n "$cost" ]]; then
      printf '%s\n' "$cost"
      return 0
    fi
    sleep "$tries"
  done
  printf '\n'
}

adv_persona_ids() {
  jq -r '.personas[].id' "$ADV_PERSONAS"
}
