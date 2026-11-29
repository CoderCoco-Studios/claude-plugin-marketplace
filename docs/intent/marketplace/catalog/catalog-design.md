---
parent: marketplace
prefix: MKT-CAT
---

# Catalog

## Context and Design Philosophy

The catalog is what the marketplace publishes. Claude Code reads one file, `.claude-plugin/marketplace.json`, to learn which plugins exist and where each one lives. The same repo is served as a GitHub Pages site whose single page, `index.html`, fetches that file in the browser and renders a card per plugin (README.md:3-5). `README.md` and `CLAUDE.md` tell users how to add the marketplace and install a plugin.

Guiding principles visible in the repo:

- **One file is the catalog.** The Pages site reads the same JSON Claude Code reads (index.html:74). There is no generated copy and no build step (CLAUDE.md:7).
- **Versions live in the plugin.** Catalog entries carry no `version`. Each plugin's `plugin.json` is the source of truth (CLAUDE.md:36, README.md:15-16, 72-73).
- **The page states its limits.** When the catalog cannot be read, the page explains why instead of rendering placeholder entries (comment at index.html:81-82).

The rules shared with CI (layout, manifest fields, catalog entry convention, version bump) are defined in [../marketplace-design.md](../marketplace-design.md). This document covers how the published artifacts realize them.

## Catalog file (.claude-plugin/marketplace.json)

Top level (marketplace.json:1-7): `name` `codercoco-custom-plugin-marketplace` (the suffix users type after `@` in `/plugin install`), `description`, `owner: { name: "CoderCoco" }`, and `plugins`. There is no `$schema` key (MKT-CAT-001).

Each entry (marketplace.json:8-61), in this key order (MKT-CAT-003, MKT-CAT-004):

| Key | Shape | Current values |
|-----|-------|----------------|
| `name` | string, equal to the plugin directory and `plugin.json` name | `pr-watch`, `model-skills`, `issue-template-gate` |
| `source` | `./plugins/<name>` (MKT-CAT-005) | marketplace.json:10, 28, 46 |
| `description` | same text as `plugin.json` `description` (MKT-CAT-006) | identical for all three entries at present |
| `author` | `{ name }` | `CoderCoco` |
| `license` | SPDX id | `MIT` |
| `repository` | URL | the repo URL, same for all entries |
| `keywords` | string array | five per entry |
| `category` | string | `development` (pr-watch), `productivity` (model-skills, issue-template-gate) |

There is one entry per plugin directory (MKT-CAT-002) and no `version` key (MKT-CAT-007). CI enforces the structural parts: that every directory is listed, unique names, and the `source` and name consistency (MKT-CI-019..022). Key order, the extra keys (`repository`, `keywords`, `category`), and description alignment hold today but are not yet checked. They are documented rules, so each is owed a CI check (MKT-CI-042, MKT-CI-043; see [../ci/ci-design.md](../ci/ci-design.md)).

The top-level `description` reads "A community marketplace of Claude Code plugins." (marketplace.json:3), while README.md:3 says "maintained by CoderCoco". This is a difference in wording only.

## Pages site (index.html, .nojekyll)

`index.html` is one static file with inline CSS (7-39) and an inline script (73-138), and it has no external assets.

```
┌──────────────────────────────────────────┐
│ 🧩 Claude Plugin Marketplace   GitHub ↗  │ ← header (43-46)
├──────────────────────────────────────────┤
│        Claude Plugin Marketplace         │ ← hero, links claude.ai/code (48-54)
├──────────────────────────────────────────┤
│ # 1. Add this marketplace…               │ ← static install box (57-62)
│ /plugin marketplace add CoderCoco/…      │
│ # 2. Install a plugin                    │
│ /plugin install pr-watch@codercoco-…     │
│                                          │
│ Available Plugins                        │
│ ┌──────────┐ ┌──────────┐ ┌──────────┐   │ ← #plugin-list grid (28, 65)
│ │ name     │ │ …        │ │ …        │   │
│ │ desc     │ │          │ │          │   │
│ │ /plugin… │ │          │ │          │   │
│ │ [MIT][kw]│ │          │ │          │   │
│ └──────────┘ └──────────┘ └──────────┘   │
├──────────────────────────────────────────┤
│ footer, GitHub link (68-71)              │
└──────────────────────────────────────────┘
```

### Load flow

1. `#plugin-list` starts with `Loading…` (65, MKT-CAT-010).
2. `fetch(".claude-plugin/marketplace.json")` resolves relative to the page (74, MKT-CAT-009). A non-2xx response throws `HTTP <status>` (76).
3. `render(data)` (119-137):
   - Missing or empty `plugins` shows `No plugins yet.` (121-123, MKT-CAT-013).
   - The marketplace name is `data.name`, or the hard-coded fallback `codercoco-custom-plugin-marketplace` (125, MKT-CAT-015).
   - Each card shows name (128), description (129), install command (130), license if present (132), and keyword tags (133) (MKT-CAT-014). The card shows no version (catalog entries carry none, MKT-CAT-007) and no category.
4. Any rejection, whether from the fetch, the JSON parse, or `render` itself, reaches one `.catch` (80-88). Under `file:` the page calls `showLocalNotice()` (90-99, MKT-CAT-012). Otherwise it calls `showError(err)` (101-108, MKT-CAT-011).

All inserted values go through `esc()` (110-117), including the error message (105) (MKT-CAT-018). Entry fields the page does not read: `source`, `author`, `repository`, `category`. Top-level fields it does not read: `description`, `owner`.

The install box is static HTML (57-62, MKT-CAT-019). Its example plugin and marketplace name are written into the markup, not taken from the catalog.

### .nojekyll

`.nojekyll` is an empty file at the repo root (MKT-CAT-008). [inferred] Jekyll skips paths beginning with `.`, so without this file GitHub Pages would not serve `.claude-plugin/marketplace.json` and the fetch at index.html:74 would fail. No Pages deploy workflow exists in the repo, so the publishing source is configured in the repo settings.

## Install documentation

- Install commands: README.md:18-32 and CLAUDE.md:55-60 (MKT-CAT-020). README lists one install line per plugin. CLAUDE.md uses the `<plugin-name>` placeholder.
- Plugin table with versions: README.md:9-16 (MKT-CAT-021). The versions currently match each `plugin.json` (0.2.1, 0.1.0, 0.3.1). The table is maintained by hand; CI does not yet compare it with `plugin.json` (MKT-CI-048).
- Runtime prerequisite: `bun` on `PATH` for `pr-watch` and `issue-template-gate` (README.md:34, MKT-CAT-022).
- Docs link: README.md:105 points to https://code.claude.com/docs. The page hero links https://claude.ai/code (index.html:51).

## Repo hygiene (.gitignore)

`.gitignore` (1-14) excludes `node_modules/`, local agent state (`.remember/`, `worktrees/`, `.claude/worktrees/`, `.claude/settings.local.json`), and misc files (`.DS_Store`, `*.log`, `.env*`, `*.pem`) (MKT-CAT-023).

## Decisions & Alternatives

| Decision | Chosen | Alternatives Considered | Rationale |
|----------|--------|------------------------|-----------|
| Site data source | Fetch the live catalog at runtime | Generate HTML from the catalog at build time; duplicate entries in HTML | [inferred] Nothing to regenerate. The page cannot drift from the catalog, and there is no build step (CLAUDE.md:7). |
| Local preview behaviour | Show a notice under `file:` | Render embedded fallback entries | Comment at index.html:81-82: say so plainly instead of rendering made-up entries. |
| Catalog version field | None; `plugin.json` only | Duplicate version per entry | CLAUDE.md:36. [inferred] One source of truth for versions. |
| Install box content | Static markup with a `pr-watch` example | Built from the first catalog entry | [inferred] Shows a working command before the fetch completes and when it fails. |
| Escaping | Hand-written `esc()` over `innerHTML` templates | DOM `textContent` construction; a template library | [inferred] Keeps the page a single dependency-free file. |
| Marketplace name fallback | Hard-coded name when `data.name` is missing | Omit install command | [inferred] Defensive. The catalog always has `name` today. |
| Pages config | `.nojekyll`; Pages settings outside the repo | Deploy workflow; `_config.yml` with `include:` | [inferred] Smallest setup that serves dot-directories. |

## Open Questions & Future Decisions

### Deferred

1. **Catalog rules not yet checked.** Key order (MKT-CAT-004), description alignment (MKT-CAT-006), and README version mirroring (MKT-CAT-021) are documented rules, so each is owed a CI check (MKT-CI-042, MKT-CI-043, MKT-CI-048). Until those land they hold only by care. Whether the extra keys `repository`/`keywords`/`category` (MKT-CAT-003) are required, or only ordered when present, is open: the docs state their order, not their presence (CLAUDE.md:34, README.md:66-68).
2. **Hard-coded names in the page.** The install box (57-62) and the fallback name (125) restate the marketplace name and an example plugin. If the catalog `name` or the `pr-watch` plugin changes, the page goes stale without any check failing.
3. **Docs link targets differ.** index.html:51 links https://claude.ai/code, and README.md:105 links https://code.claude.com/docs. Unknown whether one is preferred.
4. **No checks on the page.** Nothing in CI loads `index.html`, and it has no tests, dark mode, or CSP. Unknown whether any is wanted.
5. **Unused catalog fields on the page.** `author`, `repository`, `source`, `category`, the top-level `description`, and `owner` are not shown. Unknown whether that is intended.

## References

- Code: `.claude-plugin/marketplace.json`, `index.html`, `.nojekyll`, `.gitignore`
- Docs: `README.md`, `CLAUDE.md`
- Specs: [catalog-specs.md](catalog-specs.md)
- Parent: [../marketplace-design.md](../marketplace-design.md)
- Sibling: [../ci/ci-design.md](../ci/ci-design.md). CI validates the catalog file (MKT-CI-010, MKT-CI-019..022).
- External: Claude Code plugin marketplace format; GitHub Pages (Jekyll dot-file handling)
