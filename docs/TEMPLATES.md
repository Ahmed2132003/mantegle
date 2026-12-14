# Templates, styles and packs

## What a template is

A template is a job skeleton plus a **manifest**: the list of fields it really has, with their types and scopes. The manifest is
what the app builds its forms from, and it is why a feature can say "this template has no field for that" instead of writing a
value somewhere plausible.

The built-in registry (`mt.engine.api.list_templates`) holds the shipped looks. Their manifests live in `manifests/`:

| id | template | manifest |
|----|----------|----------|
| 1 | T1 (top title) | `manifests/t1.json` |
| 2 | T2 (accent block) | `manifests/t2.json` |
| 3 | T3 (accent + name) | `manifests/t3.json` |
| 4 | Custom | none - it is the app's own empty entry, and anything that needs a manifest says so (`MANIFEST_UNKNOWN_TEMPLATE`) |
| 5 | T4 (nameplate) | `manifests/t4.json` |

## Styles

A saved style is a `templates/*.json` file: a name, a template id and a `cfg` of the values you changed. It appears in the
gallery next to the built-ins. `save_template` writes one; `get_saved_template` reads one back with its derived manifest.

## Brand kits

A brand kit is one small JSON file (`format: "mtbrand"`, version 1): name, role, tagline, colours (`accent`, `background`,
`text`), fonts (`heading`, `body`) and a logo file name. Applying it puts each value through the template's manifest, matching by
alias - `accent`/`highlight`/`primary`, `background`/`bg`/`backdrop`, `text`/`fg`/`foreground`, `heading`/`title`/`name`,
`body`/`text`/`caption` - and reports the rest as skipped. Nothing is guessed.

## Packs

A pack is a zip with `pack.json` (format, version, name, version, **licence**, styles, fonts, images, notes) and `styles/`,
`fonts/`, `images/`. Installing one validates everything first: format version, a licence being present, every member under those
three folders, and every promised file being there. Only a pack that passes all of it is written, all at once.

Exporting needs a licence (it can say "all rights reserved") and at least one style.
