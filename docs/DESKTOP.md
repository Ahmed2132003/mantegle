# Mantegle Desktop (Electron + Vite + React + TypeScript)

Minimal desktop scaffold. It opens an empty window; there is no editor UI, i18n or sidecar yet.

## Prerequisites
- Node.js 20+ (tested with Node 22) and npm 10+.

## Layout
```
desktop/
  package.json            scripts, pinned dependencies, Prettier config
  tsconfig.json           strict TypeScript for all sources
  electron.vite.config.ts electron-vite build (main, preload, renderer)
  eslint.config.mjs       ESLint 9 flat config (ignores out/, dist/, node_modules/)
  src/main/               Electron main process (window + lifecycle)
  src/preload/            preload script (contextBridge, isolated)
  src/renderer/           React renderer (index.html, src/main.tsx, tests)
  src/engine-ts/          TypeScript engine boundary (animation port: anim.ts)
  out/                    build output (ignored by git)
```

Security: `contextIsolation` is on, `nodeIntegration` is off, the renderer is sandboxed.

## Scripts (run inside `desktop/`)
| script | what it does |
|---|---|
| `npm run dev` | starts Electron with the Vite dev server (hot reload) |
| `npm run build` | type-check (`tsc --noEmit`) + production build into `out/` |
| `npm test` | Vitest (jsdom), no Electron needed |
| `npm run lint` | ESLint over the project |
| `npm run format` | Prettier write |

## How to run
```
cd desktop
npm install
npm run dev
```
For a production build: `npm run build`, then `npx electron .` loads `out/renderer/index.html`.
If the dev renderer URL cannot be loaded, an error dialog is shown and the app quits.

## Animation preview parity
`src/engine-ts/anim.ts` ports `mt.anim.anim_state`, its easing helpers and `Item.progress`.
Python is the reference; the tolerance is 1e-6.

Supported presets: `fade`, `slide_up`, `slide_down`, `slide_left`, `slide_right`, `zoom_in`,
`pop`, `spin_in`, `reveal`, `drop`, `none` (or missing), `t4_pop`, `tile_up`, `card_r`, `card_l`.

Unsupported presets: `animState` returns the still state (same as Python) and `previewSource`
returns `engine-still`, so the preview must use a still rendered by the Python engine.

`npm test` runs `tools/mt_export_anim_vectors.py` itself, so it needs `python` (or `python3`) with
the engine's requirements installed. No vector file is committed. To inspect the vectors, run
`python tools/mt_export_anim_vectors.py --out <file>` from the repository root.

## Preview compositor
`src/renderer/preview/compositor.ts` draws one frame of an `export_timeline` result in the order of
`mt.render.render_still`: background, video frame (or grey placeholder), foreground, items.
`parity.test.ts` compares it with the goldens in `test-fixtures/p18a/`; its tolerance constants are
at the top of the file. Regenerate the fixture from the repository root with
`python tools/mt_make_p18a_fixture.py` (needs `arabic-reshaper` and `python-bidi`), and only when
engine output changes on purpose.

## Live preview
Off by default. Enable it in DevTools with `localStorage.setItem('mantegle.livePreview', '1')`, then
reload. `src/renderer/preview/PreviewPanel.tsx` plays the proxy video and draws the compositor over it.
Shortcuts: Space/K play or pause, Left/Right one frame, Shift+Left/Right one second, Home/End,
I/O loop in/out, L clear loop, F accurate frame (`render_still`).
Media is loaded through `file:` URLs when the page itself is on `file:` (the built app). The Vite
dev server serves the page over http, where Chromium refuses `file:` subresources, so media goes
through the `mantlegle-media:` protocol there: `src/main/mediaProtocol.ts` registers the scheme and
serves one file per request with Range support, `src/shared/mediaUrl.ts` builds the URL and
`mediaUrl()` in `previewSupport.ts` picks it by page origin, and the CSP in `index.html` allows the
scheme for images, media and fetch. `npm run dev` therefore loads the preview, the media-bin
thumbnails and the captions `.srt` files.
