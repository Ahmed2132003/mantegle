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
  src/engine-ts/          placeholder for the TypeScript engine boundary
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
