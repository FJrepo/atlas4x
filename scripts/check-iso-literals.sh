#!/usr/bin/env bash
# Keep country codes out of generic production Java, including SQL in Java text blocks.
set -euo pipefail

cd "$(git rev-parse --show-toplevel)"
export LC_ALL=C

# ISO 3166-1 alpha-2, from iso-codes' iso_3166-1.json. Match complete quoted codes and quoted admin-ID prefixes.
iso='AD|AE|AF|AG|AI|AL|AM|AO|AQ|AR|AS|AT|AU|AW|AX|AZ'
iso+='|BA|BB|BD|BE|BF|BG|BH|BI|BJ|BL|BM|BN|BO|BQ|BR|BS'
iso+='|BT|BV|BW|BY|BZ|CA|CC|CD|CF|CG|CH|CI|CK|CL|CM|CN'
iso+='|CO|CR|CU|CV|CW|CX|CY|CZ|DE|DJ|DK|DM|DO|DZ|EC|EE'
iso+='|EG|EH|ER|ES|ET|FI|FJ|FK|FM|FO|FR|GA|GB|GD|GE|GF'
iso+='|GG|GH|GI|GL|GM|GN|GP|GQ|GR|GS|GT|GU|GW|GY|HK|HM'
iso+='|HN|HR|HT|HU|ID|IE|IL|IM|IN|IO|IQ|IR|IS|IT|JE|JM'
iso+='|JO|JP|KE|KG|KH|KI|KM|KN|KP|KR|KW|KY|KZ|LA|LB|LC'
iso+='|LI|LK|LR|LS|LT|LU|LV|LY|MA|MC|MD|ME|MF|MG|MH|MK'
iso+='|ML|MM|MN|MO|MP|MQ|MR|MS|MT|MU|MV|MW|MX|MY|MZ|NA'
iso+='|NC|NE|NF|NG|NI|NL|NO|NP|NR|NU|NZ|OM|PA|PE|PF|PG'
iso+='|PH|PK|PL|PM|PN|PR|PS|PT|PW|PY|QA|RE|RO|RS|RU|RW'
iso+='|SA|SB|SC|SD|SE|SG|SH|SI|SJ|SK|SL|SM|SN|SO|SR|SS'
iso+='|ST|SV|SX|SY|SZ|TC|TD|TF|TG|TH|TJ|TK|TL|TM|TN|TO'
iso+='|TR|TT|TV|TW|TZ|UA|UG|UM|US|UY|UZ|VA|VC|VE|VG|VI'
iso+='|VN|VU|WF|WS|YE|YT|ZA|ZM|ZW'
pattern="[\"']($iso)([\"']|\\\\\"|:[a-z])"

# Exact file/token exceptions for established output spellings with a non-country meaning.
allowed() {
  local path="$1" literal="$2" base='atlas-cli/src/main/java/dev/atlas4x/cli'
  [[ "$literal" != *:* ]] || return 1
  case "$path:${literal:1:2}" in
    "$base/common/Files2.java:GB"|\
    "$base/grid/GridVectors.java:NE"|"$base/grid/GridVectors.java:SE"|\
    "$base/publish/DerivedData.java:NE"|"$base/publish/Publisher.java:NE"|\
    "$base/render/CorridorEdges.java:NE"|"$base/rules/Deriver.java:NE"|"$base/verify/Verifier.java:NE"|\
    "$base/rules/Deriver.java:ID"|"$base/sources/SourcesListCommand.java:ID")
      return 0 ;;
    *) return 1 ;;
  esac
}

paths=(':(glob)**/src/main/java/**/*.java' ':(exclude,glob)**/src/main/java/**/countries/**')
case "${1:-}" in
  "") options=(--cached --others --exclude-standard) ;;
  --staged) options=(--cached) ;;
  *) printf 'Usage: %s [--staged]\n' "$0" >&2; exit 2 ;;
esac

failed=0
files="$(mktemp)"
trap 'rm -f "$files"' EXIT
git ls-files -z "${options[@]}" -- "${paths[@]}" >"$files"
while IFS= read -r -d '' path; do
  if [[ "${1:-}" == --staged ]]; then
    matches="$(git show ":$path" | grep -noE "$pattern" || test "${PIPESTATUS[*]}" = '0 1')"
  else
    [[ -f "$path" ]] || continue
    matches="$(grep -noE "$pattern" -- "$path" || test "$?" -eq 1)"
  fi
  [[ -n "$matches" ]] || continue
  while IFS=: read -r line literal; do
    if ! allowed "$path" "$literal"; then
      printf '%s:%s: country literal %s belongs in a country module or world data\n' "$path" "$line" "$literal" >&2
      failed=1
    fi
  done <<<"$matches"
done <"$files"

((failed == 0)) || exit 1
printf 'PASS ISO literal guard: generic production Java\n'
