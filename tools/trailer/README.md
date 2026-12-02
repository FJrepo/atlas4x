# Vienna trailer proof

Run from the repository root with its pinned Blender, the web workspace's Playwright installation, Chromium, FFmpeg with libx264, fontconfig, Python 3, Pillow and NumPy. The English landscape shot runs for eight seconds at 30 fps. It captures the assembled site at 1920 × 1080 with one SwiftShader browser and renders 120 Cycles frames on physical GPU 1. The render script checks the PCI address before rendering.

Start a local read-only file server for the assembled site in a separate terminal.

```bash
port="$(scripts/worktree-env.sh --e2e-port)"
echo "$port"
python3 -m http.server "$port" --bind 127.0.0.1 --directory data/site
```

Set `SITE_PORT` to the printed port. The scratch directory holds lossless plate captures, frame PNGs, a JSONL timing log and oracle measurements. The evidence directory holds the H.264 file, three PNG stills and the annotated grid comparison. Production observations belong in the accompanying evidence notes.

```bash
work="$(mktemp -d)"
out="$(dirname "$(realpath data/releases)")/evidence/trailer/poc"
node tools/trailer/capture.mjs "http://127.0.0.1:${SITE_PORT}" "$work"
CUDA_DEVICE_ORDER=PCI_BUS_ID CUDA_VISIBLE_DEVICES=1 scripts/blender.sh \
  -b --factory-startup --python-exit-code 1 -P tools/trailer/board.py -- \
  "$work" --frames 119,0-118 --samples 96
python3 tools/trailer/diagnostic.py "$work" "$out"
python3 tools/trailer/assemble.py "$work" "$out"
```

For angle auditions, pass a separate `--folder`, an `--azimuth` in degrees from south towards east, and `--frames 40 --scale 50 --samples 8` to the Blender script. The camera moves through perspective to north-up orthographic. All coloured tiles share the same linear population-height animation. The night palette and class breaks come from the app. The two landmark meshes are the repository's signature builders on their release-assigned tiles.

The grid comparison uses the untextured endpoint and the first real app plate in the dissolve, with optional layers off. A second measurement on the fully dressed canvas records the effect of overlays. The diagnostic estimates each boundary independently in the two rasters and compares the modal uniform app patches with the same render positions in CIE Lab (D65, ΔE76). It writes both measurements to `diagnostic.json`.
