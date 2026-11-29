# Arrow: catalog

The published marketplace: the catalog file `.claude-plugin/marketplace.json`, the GitHub Pages site that renders it, and the install instructions users follow.

## Status

**MAPPED** — not yet audited (git SHA `null`). Specs describe the code as it stands. No `@spec` annotations and no tests exist for this segment.

## References

### HLD
- docs/high-level-design.md
- docs/intent/marketplace/marketplace-design.md (sub-HLD: shared plugin layout, manifest, catalog-entry, and version-bump rules)

### LLD
- docs/intent/marketplace/catalog/catalog-design.md

### EARS
- docs/intent/marketplace/catalog/catalog-specs.md (21 specs: 21 `[x]`, 0 `[ ]`, 0 `[D]`)

### Tests
- None. CI checks the catalog's structure indirectly (MKT-CI-010, MKT-CI-019..022, in docs/intent/marketplace/ci/ci-specs.md). Nothing tests `index.html`.

### Code
- .claude-plugin/marketplace.json
- index.html
- .nojekyll
- .gitignore
- README.md (install, plugin table, Bun prerequisite)
- CLAUDE.md (install, catalog-entry rules)

## Architecture

**Purpose:** Tell Claude Code and people which plugins this marketplace offers and how to install them.

**Key Components:**
1. `.claude-plugin/marketplace.json`: the catalog with one entry per plugin, `source: ./plugins/<name>`, and no version.
2. `index.html`: the Pages page. It fetches the catalog at runtime and renders one card per plugin (name, description, install command, license, keywords), with escaped output and a `file:` preview notice.
3. `.nojekyll`: lets Pages serve the `.claude-plugin/` dot-directory.
4. `README.md` / `CLAUDE.md`: install commands, plugin table, Bun prerequisite.

## Spec Coverage

| Category | Spec IDs | Implemented | Deferred | Gaps |
|----------|----------|-------------|----------|------|
| Catalog file | MKT-CAT-001 to MKT-CAT-007 | 7 | 0 | 0 |
| Pages site | MKT-CAT-008 to MKT-CAT-015, MKT-CAT-018, MKT-CAT-019 | 10 | 0 | 0 |
| Install docs and hygiene | MKT-CAT-020 to MKT-CAT-023 | 4 | 0 | 0 |

**Summary:** 21 of 21 active specs implemented. MKT-CAT-004, 006, and 021 hold only by care; each is owed a CI check (MKT-CI-042, MKT-CI-043, MKT-CI-048 in the ci arrow).

## Key Findings

1. **Rules held by care, not yet by checks.** Catalog key order (CLAUDE.md:34, README.md:66-68), description alignment with `plugin.json`, and the README version column (README.md:15-16) all hold today. They are documented rules, so each is a gap owed a CI check (MKT-CI-042, MKT-CI-043, MKT-CI-048).
2. **Hard-coded names in the page.** The install box (index.html:57-62) and the fallback marketplace name (125) restate catalog values.
3. **Extra catalog keys: required or ordered-when-present?** The docs state the order of `repository`, `keywords`, `category` but not that they are required (MKT-CAT-003). [needs confirmation]

## Work Required

### Must Fix
1. None.

### Should Fix
2. Land the CI checks for key order, description alignment, and README versions (MKT-CI-042, MKT-CI-043, MKT-CI-048); see the ci arrow.
3. Add `@spec` annotations where a comment can carry them (index.html script).

### Nice to Have
4. Derive the install-box example from the catalog, or accept the hard-coded copy.
