# Slophouse

This repository is the official implementation of **"Slophouse: WebサイトにおけるAIらしさの監査ツール" (Slophouse: An Auditing Tool for AI-ness of Websites)**, presented at [WISS 2026](https://www.wiss.org/WISS2026/) (the 34th Workshop on Interactive Systems and Software).

[[Paper (PDF, Japanese)](https://www.wiss.org/WISS2026Proceedings/data/paper/022.pdf)] [[Proceedings](https://www.wiss.org/WISS2026Proceedings/)]

**Authors**: Yudai Yamamoto, Ryota Matsui, Kazuhiro Arai, Rei Shibamiya, Kenji Miyama (NTT DOCOMO BUSINESS, Inc.)

## Overview

Slophouse is an auditing tool that detects and visualizes visual traits typical of AI-generated websites ("slop features"), helping developers notice AI-ness cues before publishing a page and decide — against their design intent — whether each one should be fixed. It uses a two-layer detection architecture: deterministic rule-based checks over the rendered DOM/CSS (Method A), and appearance judgments by a vision-language model (Method B). The feature catalog consolidates slop traits enumerated by existing OSS linters; in our evaluation, Slophouse outperformed existing OSS on the 8 slop features shared with the comparison targets, and fixing the areas it flagged significantly lowered "AI-ness" ratings among raters experienced with coding agents. See the paper for details.

Like Lighthouse, Slophouse renders a web page, runs its detectors, and produces a self-contained HTML report that points at the offending elements. There are two ways to use it:

- **Chrome extension** — audit the page you are viewing and show results in the side panel (Method A only, no API key required)
- **CLI (local)** — audit an HTML file or URL and write a report; can also fix detected fingerprints (`fix`)

Detection uses two methods, following Table 1 of the paper:

- **Method A (rules)**: deterministic rules over the rendered DOM/CSS (14 fingerprints)
- **Method B (VLM)**: enumerate candidate elements from the DOM, then let Claude judge a crop of each candidate (3 fingerprints: repeated numbered section labels, primitive-shape iconography, decorative badges). CLI only

The catalog has 18 fingerprints in total; one of them ("uniform card grid") is cataloged but excluded from detection, as in the paper (§4.2).

**Beyond the paper**: the tool described in the paper performs detection and visualization only — by design it does not auto-fix (§4.1), leaving the decision to repair to the user. The `fix` / `scaffold` / `apply-patch` commands (LLM-assisted repair) and the Chrome extension are optional extensions added after the paper.

> **Note on API usage**: Method B and `fix` call the Anthropic API (or your logged-in `claude` CLI), which may incur usage costs. Everything else — the Chrome extension and Method A — runs fully locally with no API key.

## Setup

Requires Node.js 22+ and pnpm.

```bash
pnpm install
pnpm --filter @slophouse/renderer exec playwright install chromium   # only needed for the CLI
```

## Using the Chrome extension

### Install

```bash
pnpm build   # → packages/extension/dist
```

1. Open `chrome://extensions` in Chrome and turn on "Developer mode" (top right)
2. Click "Load unpacked" and select `packages/extension/dist`
3. Pin Slophouse from the puzzle icon in the toolbar for easy access

### Run an audit

1. Open the page you want to audit and click the Slophouse toolbar icon → the side panel opens
2. Click "Create audit report"
3. The panel shows the attention level and the list of detected fingerprints, and the matching elements are highlighted on the page

Use "Show highlights" at the bottom of the panel to toggle highlights, and "Clear results" to reset.

- **If injection fails**: click "Allow access on all sites and run audit" shown in the panel. Once allowed, switching tabs no longer requires re-granting.
- **After switching tabs or reloading**: click the icon again, then "Create audit report" (permission is granted per click).
- **After updating the extension**: run `pnpm build`, then press "Reload" for Slophouse in `chrome://extensions`.

### Differences from the CLI

- Method B (VLM) is not used, so the extension detects only the 14 Method A fingerprints
- No auto-scrolling, so lazy-loaded content below the fold may differ from CLI results
- The 3 viewport-dependent rules (aurora background, cream background, blue-purple hero) use the real window size (the CLI uses a fixed 1280x800)
- Content inside iframes is not audited

## Using the CLI

```bash
# Audit an HTML file or URL → self-contained HTML report
pnpm slop examples/sloppy.html

# Specify output path and format
pnpm slop https://example.com -o report --format both

# Fix detected fingerprints with an LLM (Claude) and write the fixed HTML
node --import tsx bin/slophouse.mjs fix examples/sloppy.html
```

`pnpm slop <target>` is shorthand for `node --import tsx bin/slophouse.mjs analyze <target>`. If no output path is given, the report is written to `slophouse-reports/<timestamp>/report.html`.

### Commands

| Command | Description |
| --- | --- |
| `analyze <target>` | Audit an HTML file or URL and write a report |
| `fix <target>` | Fix detected fingerprints with an LLM and write the fixed HTML (default: `slophouse-reports/intervene/<id>/index.html`; `--in-place` overwrites the input) |
| `scaffold <target>` | Generate a draft patch (`patch.draft.mjs`) and locator images for manual fixing |
| `apply-patch <target> --patch <file>` | Apply an edited draft and write the fixed HTML |

### Main options for `analyze`

| Option | Description |
| --- | --- |
| `-o, --output <path>` | Output path (extension adjusted to `.html`/`.json` based on format) |
| `-f, --format <fmt>` | `html` \| `json` \| `both` |
| `-c, --config <path>` | Config file (default: looks for `slophouse.config.ts`) |
| `--no-vlm` | Disable Method B (VLM) |
| `--viewport <WxH>` | Viewport size (default 1280x800) |

**Exit codes**: `0` = completed (regardless of whether fingerprints were found) / `2` = engine error.

### Claude usage (Method B / fix)

Method B and `fix` call Claude. If `ANTHROPIC_API_KEY` is set, the SDK is used; otherwise the locally logged-in `claude` CLI is used automatically. To avoid Method B, pass `--no-vlm` or set `vlm.enabled: false` in the config.

### Config file

`slophouse.config.ts` (an example lives at the repository root):

```ts
import { defineConfig } from '@slophouse/cli/config';

export default defineConfig({
  categories: { visual: true, typography: true, layout: true, copy: true },
  rules: { 'emoji-as-icon': 'off' },          // detectorId -> 'on' | 'off'
  vlm: { enabled: true, backend: 'auto' },     // backend: 'auto' | 'sdk' | 'cli'; model can also be set
  output: { format: 'html' },
});
```

## Architecture

```
input → [renderer]  render + screenshot + DOM capture   → GatherArtifact
      → [detectors] Method A rules / Method B VLM       → Finding[]
      → [scorer]    dedupe & aggregate per fingerprint  → AnalysisResult
      → [reporter]  self-contained HTML + JSON
```

The Chrome extension skips the renderer: it runs the Method A rules from `detectors` directly on the live page and aggregates with `scorer`.

Packages:

- `packages/core` — zod data contracts (`GatherArtifact` / `Finding` / `AnalysisResult`) + fingerprint catalog (`features.ts`)
- `packages/renderer` — Playwright wrapper (determinization, full-page screenshots, DOM capture, cropping)
- `packages/detectors` — detector registry + Method A rules (one file per rule) + Method B (VLM judging)
- `packages/scorer` — dedupe and aggregate findings, decide the attention level
- `packages/reporter` — self-contained HTML report
- `packages/fixer` — generate and apply fix patches for detected fingerprints
- `packages/cli` — `analyze` / `fix` / `scaffold` / `apply-patch` commands + config
- `packages/extension` — Chrome extension (Manifest V3)

## Development

```bash
pnpm typecheck   # tsc --noEmit (includes the extension)
pnpm test        # vitest
pnpm build       # build the Chrome extension
pnpm --filter @slophouse/extension dev   # watch build for the extension
```

## Citation

If you use Slophouse in your research, please cite:

```bibtex
@inproceedings{yamamoto2026slophouse,
  author    = {山本 雄大 and 松井 遼太 and 新井 一博 and 柴宮 怜 and 深山 健司},
  title     = {Slophouse: Webサイトにおける{AI}らしさの監査ツール},
  booktitle = {第34回インタラクティブシステムとソフトウェアに関するワークショップ論文集 (WISS 2026)},
  year      = {2026},
  url       = {https://www.wiss.org/WISS2026Proceedings/data/paper/022.pdf}
}
```

## License

[MIT](LICENSE)
