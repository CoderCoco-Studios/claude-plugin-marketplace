# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

## What this repo is

A marketplace of Claude Code plugins (`pr-watch`, `model-skills`, `issue-template-gate`, `md-diff`), also served as a GitHub Pages site. There is no build step. Most of the repo is content (JSON manifests, Markdown skills/agents/references, a static `index.html`), but some plugins ship Bun/TypeScript code — hook handlers or scripts that skills run — with their own `bun:test` tests. CI scripts under `.github/scripts/` are also Bun/TypeScript.

## Repository layout

```
.claude-plugin/marketplace.json     ← marketplace catalog (the entry point)
index.html                          ← GitHub Pages UI, fetches marketplace.json at runtime
.github/
  workflows/ci.yml                  ← CI: plugin tests, validation, version gate
  scripts/validate.ts               ← structural validation (repo root as optional arg)
  scripts/version-gate.ts           ← version-bump enforcement for changed plugins
  scripts/*.test.ts                 ← bun:test tests for the scripts above
plugins/<plugin-name>/
  .claude-plugin/plugin.json        ← plugin manifest
  README.md                         ← plugin documentation
  skills/<skill-name>/SKILL.md      ← skill definition (invoked via /skill-name)
  agents/<agent-name>.md            ← subagent definitions (optional)
  references/                       ← docs skills read at runtime (optional)
  hooks/hooks.json                  ← hook registrations, usually `bun run ${CLAUDE_PLUGIN_ROOT}/src/...` (optional)
  scripts/ or src/                  ← Bun/TypeScript code (optional)
  tests/ or colocated *.test.ts     ← bun:test tests (optional)
```

## Adding or updating a plugin

1. Create `plugins/<plugin-name>/.claude-plugin/plugin.json` with `name` (equal to the directory name), `description`, `version` (semver), `author`, `license`.
2. Create one or more `plugins/<plugin-name>/skills/<skill-name>/SKILL.md` files. Each must have YAML frontmatter with a non-empty `description` field (shown in `/help`). Agents in `agents/*.md` need the same.
3. Register the plugin in `.claude-plugin/marketplace.json` under the `plugins` array. Use the key order `name`, `source`, `description`, `author`, `license`, `repository`, `keywords`, `category`. The `source` field must be the relative path `./plugins/<plugin-name>`. Keep `description` aligned with `plugin.json`.

**Version bump required on every change:** Any modification under `plugins/<plugin-name>/` must be accompanied by a patch or minor version bump in `plugins/<plugin-name>/.claude-plugin/plugin.json`. CI enforces this on pull requests. The version does not need to be duplicated in `marketplace.json`.

## User docs (Mintlify)

User docs for the CoderCoco Studios site (https://coder-coco.mintlify.app/plugins/) live in `mintlify/` as MDX pages with `title` and `description` frontmatter. Keep `mintlify/docs.json` limited to `$schema` and `navigation` (the parent `codercoco-studios/docs` site owns theme, colors and branding). Write internal links root-relative (`/installation`), and link repo files with full GitHub URLs. When a plugin README changes, update its page under `mintlify/plugins/` to match. Preview with `npm run docs:preview` (`node bin/mint-preview.mjs`), not plain `mint dev`, which fails without `theme` and `name`. Run `npx mint broken-links` from `mintlify/` before committing.

## Testing and CI

Run before pushing (all need Bun):

- `bun test` inside any plugin that has `*.test.ts` files (currently `plugins/pr-watch` and `plugins/issue-template-gate`).
- `bun .github/scripts/validate.ts` — checks manifests parse, required `plugin.json` fields and semver, catalog/directory/name consistency, skill and agent frontmatter descriptions, and `hooks/hooks.json` syntax. Prints every error; exits 1 if any.
- `bun test ./.github/scripts` — tests for the CI scripts. The leading `./` matters: `bun test .github/scripts` matches nothing because Bun skips dot-directories when filtering.
- `bun .github/scripts/version-gate.ts origin/main --working-tree` — the version gate, including uncommitted and untracked changes.

`.github/workflows/ci.yml` runs on pull requests and pushes to `main`: the `test` job runs `bun test` in every plugin with tests, `validate` runs the validation script and the script tests, and `version-gate` (pull requests only) fails if a changed plugin's version is not semver-greater than on the PR base. New and deleted plugins pass the gate.

## Skill file conventions

- Frontmatter fields: `name` (optional, defaults to directory name), `description` (required), and any trigger keywords.
- The body of the file is the instruction set Claude follows when the skill is invoked — write it as imperative steps.
- Existing skills structure their steps as numbered `## Step N` headings (`## Step 1: Title` or `## Step 1 — Title`); new skills should follow that pattern where the skill is a sequence of steps.

## Installing from this marketplace (for users)

```shell
/plugin marketplace add CoderCoco-Studios/claude-plugin-marketplace
/plugin install <plugin-name>@codercoco-plugins
```

## LID
- Mode: Full
- Version: 1.4.2

## Linked-Intent Development (MANDATORY)

**Consult the `linked-intent-dev` skill for ALL code changes.** All changes flow through the arrow of intent in one direction:

```
HLD → LLDs → EARS → Tests → Code
```

- **All changes**: consult the `linked-intent-dev` skill if your harness provides it; otherwise read `docs/lid/workflow.md` before making changes, and if it is missing and `## LID` records no decline, offer the user once to add it from https://raw.githubusercontent.com/jszmajda/lid/v1.4.2/plugins/linked-intent-dev/skills/update-lid/references/workflow-doc.md (on decline, add `- Workflow doc: declined` to `## LID`). The workflow in one line: HLD check → LLD → EARS specs → edge audit → failing tests first → code — inspected at each phase.
- **Bug fixes**: walk the arrow like any other change — find where behavior diverged from intent and cascade from there. No short-circuit.

Each phase's output is inspected — by the user or an inspector they name — before the next begins; ambiguous spec readings go back to the user. **Docs carry current intent, written to be read cold** — write each doc as if authored fresh today, from current intent alone: no narration of how it changed, no meaning that needs the conversation that produced it, no rebuttals to questions only a past discussion raised. Rationale, considered alternatives, and constraints a fresh author would independently write stay; record rejected alternatives and why in the LLD's Decisions & Alternatives table, not as asides in body prose.

**Memory vs. intent.** Before saving durable project knowledge to agent or tool memory, test whether it is project *intent* — would a fresh agent, in any tool, next session, need it to build this system correctly? If yes, record it in the arrow (HLD / LLD / EARS / decision doc), which travels and cascades — not in private, per-tool memory, where intent escapes the arrow. Knowledge about the user or how they like to work stays in memory.

### Navigation

| What you need | Where to look |
|---|---|
| High-level design | `docs/high-level-design.md` |
| Design tree (sub-HLDs, LLDs, their specs) | `docs/intent/` — one folder per node |
| EARS specs | beside each design doc as `{node}-specs.md` in the node's folder under `docs/intent/` |
| Decision docs | `docs/decisions/` (project-level) and `docs/intent/<segment>/decisions/` |
| Arrow of intent overlay | `docs/arrows/index.yaml` and per-segment docs in `docs/arrows/` |

### Terminology

- **HLD**: High-Level Design — single project-level doc at `docs/high-level-design.md`.
- **LLD**: Low-Level Design — detailed component design doc in `docs/intent/`. The design layer is a recursive tree: the root is the HLD, leaf LLDs own EARS, and a component deep enough to outgrow one doc becomes a sub-HLD (HLD-shaped, owns no EARS) with children beneath it. "HLD" and "LLD" are roles by position; depth-2 (one HLD over flat leaf LLDs) is the default.
- **EARS**: Easy Approach to Requirements Syntax — structured one-line requirements beside each design doc as `{node}-specs.md` in the node's folder under `docs/intent/`. IDs are path-concatenated — the root-to-leaf path of the owning segment plus a number — so a prefix grep gathers a subtree. Markers: `[x]` implemented, `[ ]` active gap, `[D]` deferred.
- **Arrow**: the unidirectional chain from vision to code (HLD → LLDs → EARS → Tests → Code). Strictly a DAG of intent.
- **Arrow segment**: the territory owned by one leaf LLD — the LLD itself plus the specs, tests, and code that cite its EARS IDs. The boundary is the leaf prefix. Within-segment cascade is free; across-segment cascade pauses.
- **Cascade**: propagating a change downstream through the arrow so adjacent levels stay coherent.

### Code annotations

Annotate code and tests with `@spec` comments citing EARS IDs:

```
// @spec AUTH-UI-001, AUTH-UI-002
```

Place the annotation at the *entry point of the behavior's implementation graph* — the topmost function or module owning the specified behavior, not every helper. When a behavior spans multiple subsystems (UI + API + database, for example), annotate at the entry point in each subsystem. Tests follow the same rule: annotate the test that directly exercises the spec, not every inner assertion.
