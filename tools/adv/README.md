# Advisor portraits and voices

The browser displays nine fictional advisors. The tools generate their portraits and optional
German and English recordings for Austria and the Länder. [Personas](personas.json) defines
the names, titles, visual descriptions and voice directions. [Picks](picks.json) selects
the images exported to the app.

## Requirements

Install the web dependencies, Node, jq, curl, flock and FFmpeg with libwebp and libopus.
Provide `OPENROUTER_API_KEY` for generation. Set `ADV_BUDGET_USD` to limit generation
charges. Generating the text, making a pick sheet and reindexing installed clips run locally.

## Portraits

Generation needs a PNG style reference of the landmark sprites. Set `ADV_REF_SHEET` to an existing
reference PNG, or run the [landmark build](../landmarks/README.md#usage) to make contact sheets in
`data/lm-art/`. The default reference is `data/adv/samples/style-ref.png` in the main worktree,
a local input absent from the source snapshot. When changing the reference, remove the cached
`data/adv/work/ref-sheet.png` before generating new candidates.

```bash
export ADV_REF_SHEET=data/lm-art/sheet-160-night.png
tools/adv/portraits.sh generate                 # 3 candidates per advisor -> data/adv/candidates/<id>-<k>.png (+ prompt)
tools/adv/portraits.sh generate --ids work --count 2   # more candidates for one advisor (existing files are kept)
tools/adv/portraits.sh page                     # data/adv/pick.html: all candidates with prompts, picks marked
# edit tools/adv/picks.json
tools/adv/portraits.sh export                   # web/src/assets/advisors/<id>-{256,512}.webp + advisors.json
```

Generation starts with candidate 1 for each advisor. The original climate pick, `climate-0.png`,
was seeded from a local sample. To re-export the original picks, restore the original candidate
PNGs and their `.prompt.txt` sidecars in `data/adv/candidates/`. If you generate new candidates,
review the pick page and update [picks.json](picks.json) before exporting.

Inspect candidate images at both display sizes. Export writes 256 and 512 px WebPs
and an asset manifest. Each portrait has a focal point for circular crops and bilingual
alternative text. The original source PNG and provenance sidecar stay under the ignored
`data/adv/provenance/` directory. The portraits are dedicated under
[CC0 1.0](../../LICENSES/CC0-1.0.txt) where rights exist.

## Voice pack

```bash
tools/adv/voices.sh texts at > /tmp/texts.json  # the final texts (de + en, Austria + nine Länder), no API calls
tools/adv/voices.sh build at                    # synthesise missing clips -> data/voice-packs/<release-id>/
tools/adv/voices.sh reindex at                  # refresh the index from existing clips, no API calls
```

The texts come from the web app itself: `node/advice-texts.ts` loads the release through `ReleaseLoader` (with `fetch`
answered from `data/releases/`), ranks with `advisorBrief` and words with `adviceText`, exactly as the Advisors panel
does. Each clip is keyed by SHA-256 of `language + "\n" + advisor id + "\n" + text` (`web/src/app/advisors/voice.ts`),
so a clip can never read numbers that are no longer on screen: after any change of release, data or wording the key
no longer matches and the app shows no ▶ for that statement until the pack is rebuilt. `build` keeps clips whose key
still occurs, synthesises the missing ones and deletes stale ones. Retained clips carry their recorded
provenance forward. A clip with no generation record or legacy index entry has no provenance field.

Playback reads an edition-specific `index.json` and Opus files from
`data/voice-packs/<release-id>/`. The app requests audio when the visitor activates
playback. The public site builder accepts `--voices` to include the installed pack.
