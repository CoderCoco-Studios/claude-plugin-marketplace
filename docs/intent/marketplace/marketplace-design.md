---
parent: high-level-design
prefix: MKT
---

# Marketplace

## Problem

This repo publishes several independent Claude Code plugins through one marketplace. Claude Code discovers them through a single catalog file, people browse them through a GitHub Pages site, and contributors add or change plugins by hand-editing JSON manifests and Markdown skill files. Without shared rules, the catalog drifts from the plugin directories, manifests lose required fields, and a plugin changes without a version bump, so users who already installed it never see the update.

## Approach

The marketplace is governed by a small set of repo-wide rules. Two child segments carry them:

- **catalog** (`MKT-CAT`, [catalog/catalog-design.md](catalog/catalog-design.md)): what is published. The catalog file `.claude-plugin/marketplace.json`, the Pages site `index.html` that renders it, `.nojekyll`, and the install instructions in `README.md` and `CLAUDE.md`.
- **ci** (`MKT-CI`, [ci/ci-design.md](ci/ci-design.md)): what is checked. `.github/workflows/ci.yml` and the two Bun/TypeScript scripts it runs, `.github/scripts/validate.ts` and `.github/scripts/version-gate.ts`, with their `bun:test` suites.

This document holds the rules both children share. The catalog follows them, and CI enforces them. A rule CI does not yet check is a gap with an open `[ ]` spec in [ci/ci-specs.md](ci/ci-specs.md).

## Target Users

- **Plugin users**: run `/plugin marketplace add CoderCoco/claude-plugin-marketplace` and `/plugin install <plugin>@codercoco-custom-plugin-marketplace` (README.md:20-32, CLAUDE.md:57-60). They need a catalog Claude Code can resolve and version numbers that move when content changes.
- **Contributors** (human or agent): add or change a plugin by following README.md:60-73 and CLAUDE.md:30-36, then open a pull request. They need rules short enough to follow without tooling, and fast CI feedback when they miss one.

## Goals

- Every directory under `plugins/` is a valid, installable plugin and is listed in the catalog exactly once.
- Every change to a plugin's files ships with a higher plugin version.
- The rules a contributor reads in `README.md` and `CLAUDE.md` match what CI checks.

## Non-Goals

- A build or packaging step. Plugins are served straight from the repo tree (CLAUDE.md:7).
- A second copy of plugin versions in the catalog. `plugin.json` is the only source of truth for a version (CLAUDE.md:36, README.md:72-73).
- A Pages deploy workflow in the repo. The Pages publishing source is configured outside the repo (no deploy workflow under `.github/workflows/`).

## Tenets

1. **Documented rules are enforced.** Documented repo rules are enforced by CI; a rule CI does not check is a gap, not guidance.

## System Design

```mermaid
flowchart LR
  subgraph plugins["plugins/&lt;plugin-name&gt;/"]
    PJ[".claude-plugin/plugin.json"]
    SK["skills/*/SKILL.md"]
    AG["agents/*.md"]
    HK["hooks/hooks.json"]
  end
  CAT[".claude-plugin/marketplace.json"]
  UI["index.html (GitHub Pages)"]
  CC["Claude Code /plugin"]
  VAL["validate.ts"]
  GATE["version-gate.ts"]
  CI["ci.yml"]

  CAT -- "source: ./plugins/&lt;name&gt;" --> plugins
  CC -- reads --> CAT
  UI -- "fetch at runtime" --> CAT
  CI --> VAL
  CI --> GATE
  VAL -- checks --> CAT
  VAL -- checks --> plugins
  GATE -- "git diff vs PR base" --> PJ
```

### Shared rule 1: Plugin layout

Each plugin is a directory `plugins/<plugin-name>/` (CLAUDE.md:19-27, README.md:46-54) holding:

| Path | Required | Purpose |
|------|----------|---------|
| `.claude-plugin/plugin.json` | yes | Plugin manifest |
| `README.md` | yes (CI check owed, MKT-CI-045) | Plugin documentation |
| `skills/<skill-name>/SKILL.md` | one or more (CI check owed, MKT-CI-046) | Skill definition, invoked as `/<skill-name>` |
| `agents/<agent-name>.md` | optional | Subagent definitions |
| `references/` | optional | Docs that skills read at runtime |
| `hooks/hooks.json` | optional | Hook registrations, usually `bun run ${CLAUDE_PLUGIN_ROOT}/src/...` |
| `scripts/` or `src/` | optional | Bun/TypeScript code used by skills or hooks |
| `tests/` or colocated `*.test.ts` | optional | `bun:test` tests |

Plugins use only the parts they need (README.md:57-58).

### Shared rule 2: Manifest fields

`plugin.json` carries `name` (equal to the plugin's directory name), `description`, `version` (semver), `author`, and `license` (CLAUDE.md:32, README.md:62-63). Every `SKILL.md` and every `agents/*.md` has YAML frontmatter with a non-empty `description` (CLAUDE.md:33, README.md:64-65). A skill's frontmatter `name` is optional and defaults to the directory name (CLAUDE.md:51).

### Shared rule 3: Catalog entry convention

Each plugin is registered once in `.claude-plugin/marketplace.json` under `plugins`. An entry uses the key order `name`, `source`, `description`, `author`, `license`, `repository`, `keywords`, `category`. Its `source` is the relative path `./plugins/<plugin-name>`, and its `description` matches the plugin's `plugin.json` (CLAUDE.md:34, README.md:66-68). The entry carries no `version` (CLAUDE.md:36).

### Shared rule 4: Version bump

Any change under `plugins/<plugin-name>/` bumps `version` in that plugin's `plugin.json` to any semver-greater version; the size of the bump (patch, minor, major, prerelease, or a skipped version) is the author's choice (MKT-CI-034, MKT-CI-044). CI enforces the bump on pull requests; direct pushes to `main` are blocked by GitHub branch protection, configured outside the repo. New and deleted plugins are exempt (CLAUDE.md:47, README.md:103). CLAUDE.md:36 ("a patch or minor version bump") and README.md:71-72 (patch for fixes and docs, minor for new behaviour) are drift and must change to "a semver-greater version bump".

### Shared rule 5: Skill body shape

A skill's body is the instruction set Claude follows, written as imperative steps. Multi-step skills use numbered `## Step N` headings (CLAUDE.md:52-53).

### Enforcement matrix

| Rule | Enforced by CI | Where | Gap: owed a CI check |
|------|----------------|-------|----------------------|
| plugin.json exists and parses to an object | yes | MKT-CI-011 | |
| plugin.json required fields non-blank | yes | MKT-CI-012 | |
| plugin.json `version` is semver | yes | MKT-CI-013 | |
| plugin.json `name` equals directory name | yes | MKT-CI-014 | |
| SKILL.md / agents/*.md frontmatter `description` | yes | MKT-CI-015, MKT-CI-016 | |
| hooks/hooks.json is a JSON object | yes | MKT-CI-017 | |
| Every plugin directory listed in catalog, names unique | yes | MKT-CI-019, MKT-CI-022 | |
| Catalog `source` resolves to `plugins/<name>` | yes | MKT-CI-020 | |
| Catalog `source` is exactly `./plugins/<name>` | | | MKT-CI-020 |
| Catalog name equals plugin.json name | yes | MKT-CI-021 | |
| Version bump on change, any greater version | yes (PRs only) | MKT-CI-034, MKT-CI-044 | |
| Catalog key order; `repository`, `keywords`, `category` present | | | MKT-CI-042 |
| Catalog `description` matches plugin.json | | | MKT-CI-043 |
| Plugin `README.md` exists | | | MKT-CI-045 |
| At least one skill, agent, or hooks.json per plugin | | | MKT-CI-046 |
| `## Step N` heading form, where present | | | MKT-CI-047 |
| README plugin table versions match plugin.json | | | MKT-CI-048 |
| Plugin tests pass | yes | MKT-CI-003, MKT-CI-005 | |

## Key Design Decisions

| Decision | Chosen | Alternatives Considered | Rationale |
|----------|--------|------------------------|-----------|
| Where versions live | Only in `plugin.json`, never in the catalog | Duplicate in `marketplace.json` entries; catalog-only versions | Stated in CLAUDE.md:36. [inferred] One source of truth means a bump cannot leave a second copy stale. |
| Bump enforcement point | CI on pull requests; GitHub branch protection keeps direct pushes off `main` | Pre-commit hook; run the gate on push to `main`; documentation only | PRs are the merge path (README.md:69), and the gate needs a base to diff against, which a PR provides. Blocking direct pushes is a repo setting, not a CI check. |
| Tooling language | Bun/TypeScript with no dependencies | Node + npm packages; Python; shell | [inferred] Two plugins already use Bun (README.md:34), and validate.ts:8-9 says it reads frontmatter with a minimal reader so it needs no dependencies. |
| Catalog source form | Relative path string `./plugins/<name>`; object-form sources rejected by the validator | Accept `github` or `url` object sources; absolute URLs | Stated in CLAUDE.md:34. The marketplace is a monorepo and every plugin is local. |
| Rule documentation | Same rules written twice, in README.md (people) and CLAUDE.md (agents) | One doc; generated docs | [inferred] Contributors are both people and agents. |

## Success Metrics

- `bun .github/scripts/validate.ts` exits 0 on `main`.
- No plugin on `main` changed content without a higher version than the previous release.
- Falsification signal: a user's installed plugin differs from `main` while `/plugin` reports it up to date, which means content changed without a bump.

## Open Questions

1. **Two copies of the rules.** README.md and CLAUDE.md state the same rules with small differences (README.md:72 adds a patch/minor split that is itself drift; CLAUDE.md:42 hard-codes which plugins have tests). Whether one of them should be canonical is not stated.
2. **Branch protection is an out-of-repo dependency.** The version gate runs only on pull requests (ci.yml:56); direct pushes to `main` rely on GitHub branch protection, which the repo owner configures. Nothing in the repo verifies the setting.

## References

- Children: [catalog/catalog-design.md](catalog/catalog-design.md) (`MKT-CAT`), [ci/ci-design.md](ci/ci-design.md) (`MKT-CI`)
- Arrow docs: `docs/arrows/marketplace/catalog.md`, `docs/arrows/marketplace/ci.md`
- Sources: `CLAUDE.md`, `README.md`, `.claude-plugin/marketplace.json`, `.github/workflows/ci.yml`, `.github/scripts/validate.ts`, `.github/scripts/version-gate.ts`
- Claude Code plugin reference: https://code.claude.com/docs (README.md:105)
