# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

## What this repo is

A marketplace of Claude Code plugins (`pr-watch`, `model-skills`, `issue-template-gate`), also served as a GitHub Pages site. There is no build step. Most of the repo is content (JSON manifests, Markdown skills/agents/references, a static `index.html`), but some plugins ship Bun/TypeScript code — hook handlers or scripts that skills run — with their own `bun:test` tests. CI scripts under `.github/scripts/` are also Bun/TypeScript.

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
/plugin marketplace add CoderCoco/claude-plugin-marketplace
/plugin install <plugin-name>@codercoco-custom-plugin-marketplace
```
