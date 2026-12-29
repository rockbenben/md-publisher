# AGENTS.md

Working notes for AI agents (and humans) changing this repository. It records the
things that are **not** obvious from reading the code — the invariants that will
silently break if you get them wrong.

## What this is

A local desktop/CLI tool that fills Markdown articles into the editors of Chinese
content platforms (少数派 / 知乎 / 公众号 / 什么值得买 / 掘金 / X). It never clicks
"publish" — it fills the form and leaves the final click to the user.

## Commands

```bash
npm run lint        # ESLint over src/ electron/ test/ e2e/ tools/ .github/scripts/
npm run lint:fix    # same, auto-fixing what is mechanically fixable
npm test            # node --test (unit)
npm run check       # lint + unit tests — run this before claiming done
npm run gui         # GUI server on 127.0.0.1:9870
npm run web:build   # tsc --noEmit + vite build into src/public/
npm run test:e2e    # launches real Electron (needs a desktop session)
npm run dist        # package the current OS
```

`web/` has its own `package.json`; install it separately (`npm run web:install`,
or `npm run web:ci` for the lockfile-pinned variant the CI uses).

## Invariants that will bite you

**`src/public/` is a committed build artifact.** `npm run web:build` overwrites it
and the result is meant to be committed. If you change anything under `web/`, you
must rebuild and commit `src/public/` too — otherwise the packaged app ships stale
UI while the source looks correct.

**The GUI server binds loopback by default; Electron always binds it.**
API middleware requires the actual request host and exact origin (including
port), denies cross-origin Fetch Metadata, and requires a per-instance session
token for every mutation. The renderer obtains it via same-origin
`/api/session`; trusted Electron main requests carry the separate handshake
token. Do not allow arbitrary localhost origins or omit the mutation token.
Standalone HOST=0.0.0.0 still exposes the service to LAN clients and is an
explicit warned opt-in, not authentication against other local processes.

**Electron identifies its own server by token.** `electron/main.cjs` generates a
per-boot `MDPUB_TOKEN`, passes it to the `src/gui.js` child, and only opens the
window after `/api/handshake` answers 200 with that token (or the child's
`listening` message echoes it). This is what stops a port collision from loading a
foreign page into a window that carries the app preload. Don't "simplify" the
fallback back to a plain `GET /`.

**Publishing is serialised and user-initiated.** Never add an auto-publish step,
and never click a platform's final publish button — 掘金's 发布 only opens the
publish drawer, the 确定并发布 confirmation inside it is the user's. The whole
product promise is that the last click is the user's.

**Platform modules must never throw on cover/formatting failures.** Each platform
catches its own cover path and returns a boolean; a failed cover still counts as a
successful publish. Only infrastructure failures (login, navigation, editor not
found) should reject.

## Desktop shell and theme (the non-obvious bits)

- **The main window is created `show: false` and shown on `ready-to-show`.** That
  is what keeps startup from flashing a blank white window. Its first-run size is
  clamped to `screen.getPrimaryDisplay().workAreaSize` (minus 24 DIP) and the
  minimum is 900×540 so the window still fits a 1080p display at 150–175%
  scaling. Any code path that brings the window back must go through
  `showMainWindow()` — `win.show()` alone does not restore a minimized window on
  Windows.
- **Native chrome follows the page theme.** `main.tsx` sends the chosen mode
  (`system` / `light` / `dark`) over the `theme:set` IPC channel; `main.cjs`
  assigns it to `nativeTheme.themeSource`. Without this, picking 深色 inside the
  app leaves a light Windows title bar. Plain-browser runs have no preload and
  skip the call.
- **Theme tokens are split by role.** `--cinnabar` is for fills/borders,
  `--cinnabar-text` for accent-coloured text, `--accent-ink` for text on a
  cinnabar fill, `--cinnabar-fill-hover/active` for hover fills (darker than the
  base in *both* themes — in dark mode `--cinnabar-deep` is the light text
  accent). `--rule` is decoration only; anything interactive (inputs, buttons,
  checkbox ticks, switch tracks) uses `--rule-control`, which holds ≥ 3:1 on
  paper/raised. Don't fold these back into one token.
- **First paint uses a cached theme.** `web/public/theme-init.js` is a same-origin
  sync script (the server's CSP is `script-src 'self'`, so no inline script) that
  reads `localStorage['mdpub.resolvedTheme']` and sets `data-theme` /
  `color-scheme` before React loads. `main.tsx` writes that key and keeps the
  first-paint logic in sync; `settings.json` stays the source of truth once
  `/api/settings` answers.
- **Reduced motion needs `MotionConfig`.** `global.css` only zeroes CSS
  transitions; motion/react animates through WAAPI. `main.tsx` wraps the app in
  `<MotionConfig reducedMotion="user">` — keep it when adding animated
  components.
- **`settings.json` is written atomically and a broken file is backed up.** 
  `saveSettings()` writes `settings.json.tmp` then renames it over the target;
  `loadSettings()` renames an unreadable / malformed file to
  `settings.json.corrupt-<timestamp>` before falling back to defaults. Do not go
  back to a direct `writeFile` or overwrite a corrupt file in place — the next
  autosave (theme switch, debounced platform save) would destroy the only copy.
- **`electron/context-menu.cjs` is pure on purpose.** Electron shows no context
  menu by default; `main.cjs` builds it from `buildContextMenuTemplate(params)`.
  Keep the template logic free of `require('electron')` so
  `test/context-menu.test.js` can run it under `node --test`.

## Frontmatter

`src/parser.js` has its own frontmatter splitter. It replaced `gray-matter`,
which is unmaintained and pinned an EOL `js-yaml@3` whose CLI chain
(argparse → sprintf-js) carried an unfixed DoS advisory. It reads the `---` block
with `js-yaml` directly.

Deliberate behaviours to preserve:
- Malformed YAML **throws** (so the file is reported and skipped) rather than
  silently publishing an article with dropped metadata.
- An empty `---`/`---` block is valid frontmatter meaning "no keys". `loadYaml('')`
  throws, so the body must not be handed an empty string.
- The closing fence regex needs the `m` flag — without it `^` anchors to the start
  of the string and a non-empty block is never found.
- A `---` in the body is not a fence: only a `---` at the very start opens
  frontmatter, and the first matching line after it closes the block; later `---`
  lines stay body text.
- No title anywhere → `meta.title` falls back to the file name (without extension).
  The GUI list and CLI summary already showed that fallback; the publish path has
  to get the same value or it fills an empty platform title (`test/parser.test.js`
  pins this).

## Cover selection

The cover source is frontmatter `cover` if set, otherwise the first **standalone**
image line in the body (`![alt](src)` on its own line, outside fenced code).
`firstContentImageSrc()` and `stripFirstImage()` in `src/parser.js` must keep
sharing that definition: the image removed by 「正文去除首图」 is the image used as
the cover, so widening one regex without the other deletes a different image than
the one shown as cover. Inline (mid-sentence) images are deliberately not cover
candidates and are never stripped. X's `parseSegments()` also only recognises
standalone images, and `selectCoverImage()` gives the frontmatter field the same
priority as every other platform.

## The X platform is the fragile one

`src/platforms/x.js` drives DraftJS through React internals
(`__reactFiber`, `memoizedProps.editorState`). Things that are easy to break:

- **Marker-number pairing.** Each image marker carries its index in the article,
  and `replaceMarkers` maps that index to the k-th successfully uploaded media
  block (upload order). A phantom "image inserted" therefore shifts later images
  onto the wrong markers and drops the last one. That is why `insertImage`
  verifies the image count actually grew and throws otherwise — do not remove
  that check.
- **The rotation invariant.** DraftJS leaves the *first* uploaded image last and
  the rest in upload order, so a single `unshift(pop())` restores order for any N.
  This is pinned by the n=3 cases in `test/x-platform.test.js`; if you
  change the rotation, those tests are the thing that will tell you.
- **`replaceMarkers` takes the selector that actually matched** in Phase 1. It
  must not hardcode `[data-testid="composer"]`.
- If positioning fails, the article is reported as **not** successful — the raw
  `___IMG_n___` markers are still in the document.

`test/x-platform.test.js` runs the production `replaceMarkers` callback with a
minimal DraftJS fixture. Extend the fixture when needed and assert the block
order delivered to `onChange`. Keep the rearrangement logic in production only.

## Platform selectors

Login status is runtime evidence, not a saved account flag. A timeout, missing
selector, denied response or unexpected page is unknown, not logged out.
Only a specific account indicator or an explicit guest/login signal counts.
Probe public account routes rather than creating editor drafts; do not
automatically solve access verification. Verify an existing CDP browser's
profile path before using it.

Selectors for remote sites live in `src/config.js` (login checks) and inside each
platform module (editor/upload flows). They go stale silently. The failure mode
to watch for is **false success**, not a crash — which is why the newer code paths
verify an outcome (image count, preview rendered, dialog closed) rather than
assuming. Prefer verifying over trusting.

## Conventions

- Backend is ESM (`"type": "module"`); Electron shell is CommonJS (`.cjs`).
- Comments explain **why**, especially when behaviour was chosen to work around a
  platform quirk. If you change such behaviour, update the comment and, where it
  is an assumption about a third party, say that it was not re-verified.
- User-facing strings are Chinese; the established word for an article is 「稿件」.
- Do not commit `settings.json`, `user-data/`, `.uploads/`, or `release/`.
- Commit messages: Conventional Commits, English, no AI attribution lines.

## Brand assets are rendered by the html-shot skill, not by a local script

`brand/` is a self-contained source folder (its own `fonts/` and `icons/`), and the
committed PNGs are produced by the **html-shot** skill. There is deliberately no
`brand/render.mjs` — it used to be a hand-rolled copy of the skill's own engine,
including its own `png-to-ico` / `png2icons` dependencies. To regenerate:

```bash
SKILL=<html-shot skill dir>          # reports its own path when loaded
node $SKILL/render.mjs brand/social-card.html brand/social-card.png
mkdir -p build
node $SKILL/icons.mjs brand/logo.svg build --preset electron \
     --small brand/logo-mark-small.svg
```

`--preset electron` writes `build/icon.ico` · `build/icon.icns` · `build/icon.png`(1024)
— exactly the three files electron-builder consumes. `--small` gives the 16/32px
`.ico` entries a simpler drawing, which is what keeps them legible.

**The mark's geometry lives in five places and must be changed together:**

| Where | Which |
| --- | --- |
| `brand/logo.svg` | the main mark — source of truth |
| `brand/logo-mark-small.svg` | simplified variant for 16/32px |
| `brand/social-card.html` | inlined into the card |
| `web/index.html` | favicon, as a `data:` URI (cannot be generated from the SVG) |
| `web/src/components/BrandMark.tsx` | `BrandMark`, rendered in the app header |

There is no build step that keeps them in sync. Changing one and not the others
is exactly how this repo ended up showing three different marks across the
README, the favicon and the app header — if you redesign the mark, update all
five in the same commit.

**Read the PNG back after rendering.** The renderer reports missing assets on
stderr and exits non-zero, but only the image shows a font that silently fell
back or a mark clipped off the canvas. `brand/` being self-contained is what makes
this work: html-shot serves only the HTML's own directory (plus `--base`), so a
`../` reference to `web/node_modules` is refused rather than silently substituted.

## README hero image

`docs/images/hero.png` is the first-screen screenshot of the GUI. The capture tool is:

```bash
node tools/capture-hero.mjs <一个装了几篇 .md 的目录> docs/images/hero.png [publish|settings]
```

The optional third argument picks the top-level tab to show — the settings view
is only reachable by switching to it, so a shot without it can never verify
changes made there.

It launches the real app against a throwaway userData dir, so it never touches
your real settings or browser profile. Keep the aspect ratio wide: the README
renders the image at the full column width, so a tall shot pushes the first body
paragraph off the first screen. **Do not widen the viewport to chase a wider
ratio** — the shell has a max content width, so a wider window only adds
whitespace and cuts the shot.

`brand/social-card.png` is a *different* asset for a *different* job — the
social card, uploaded by hand in Settings → Social preview. Redrawing it does
**not** change what GitHub shows until it is re-uploaded there (`gh` cannot set
it).

## Before you finish

Run `npm run check` and `npm run web:build`. If you touched `electron/` or
packaging, `npm run test:e2e` needs a real desktop session and is worth running.
