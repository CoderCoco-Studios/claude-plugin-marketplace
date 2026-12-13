# Claude Plugin Marketplace

A marketplace of [Claude Code](https://claude.ai/code) plugins maintained by CoderCoco. The catalog lives in
[`.claude-plugin/marketplace.json`](.claude-plugin/marketplace.json), and the same repo is served as a
GitHub Pages site (`index.html`) that renders the catalog in a browser.

## Plugins

| Plugin | What it does | Version |
| --- | --- | --- |
| [`pr-watch`](plugins/pr-watch) | Opens a pull request with a Conventional Commits title (`/pr-open`), streams its comments, reviews, check results, and merge/close events into the session (`/pr-watch`) via a Bun/TS watcher run under the Monitor tool, and waits on its CI (`/pr-wait`), catching merge conflicts, checks that never start, and stale heads; a PostToolUse hook reminds Claude to use it. | 0.3.0 |
| [`model-skills`](plugins/model-skills) | Picks the model (`determine-model`) and reasoning-effort level (`determine-effort`) for delegated Claude work — Agent tool, Workflow `agent()`, wmux `fanout_start`, `claude` CLI — and gives the exact snippet to apply it. | 0.1.1 |
| [`issue-template-gate`](plugins/issue-template-gate) | Blocks GitHub issue creation until Claude has read every issue template of the target repo this session. Bun/TS hooks that fail closed, a user-only one-use override, and a `/file-issue` skill for filling templates in. | 0.4.1 |
| [`md-diff`](plugins/md-diff) | A mod that shows how a Markdown file changed between two commits, inline: deletions struck through in red, additions in green. `/mddiff`, and an `md_diff` tool Claude can open it with. | 0.1.0 |

Each plugin has its own README with details, also published as a page on the [docs site](https://coder-coco.mintlify.app/plugins/). The version column mirrors each plugin's
`.claude-plugin/plugin.json`, which is the source of truth.

## Installing

Add the marketplace once:

```shell
/plugin marketplace add CoderCoco-Studios/claude-plugin-marketplace
```

Then install any plugin from it:

```shell
/plugin install pr-watch@codercoco-plugins
/plugin install model-skills@codercoco-plugins
/plugin install issue-template-gate@codercoco-plugins
/plugin install md-diff@codercoco-plugins
```

`pr-watch` and `issue-template-gate` run TypeScript with [Bun](https://bun.sh), so `bun` must be on your `PATH`.

## Documentation

User docs live in [`mintlify/`](mintlify) as Mintlify MDX and are published at
<https://coder-coco.mintlify.app/plugins/> as the "Claude plugins" product of the CoderCoco Studios docs site.
`mintlify/docs.json` holds navigation only; the parent site
([`codercoco-studios/docs`](https://github.com/codercoco-studios/docs)) supplies theme and branding, and
`.github/workflows/notify-docs.yml` tells it to rebuild when `mintlify/` changes on `main`.

Pages: [Installation](https://coder-coco.mintlify.app/plugins/installation),
[pr-watch](https://coder-coco.mintlify.app/plugins/plugins/pr-watch),
[model-skills](https://coder-coco.mintlify.app/plugins/plugins/model-skills),
[issue-template-gate](https://coder-coco.mintlify.app/plugins/plugins/issue-template-gate),
[Adding a plugin](https://coder-coco.mintlify.app/plugins/contributing/adding-a-plugin),
[Checks and CI](https://coder-coco.mintlify.app/plugins/contributing/checks).

Preview locally (needs Node.js; plain `mint dev` inside `mintlify/` fails because the navigation-only
`docs.json` has no `theme` or `name`):

```shell
npm run docs:preview            # or: node bin/mint-preview.mjs [--port 3333]
```

Before committing docs changes, run `npx mint broken-links` from `mintlify/`.

The GitHub Pages catalog (`index.html`) is the legacy site and still works for now.

## Repository layout

```
.claude-plugin/marketplace.json        catalog: one entry per plugin (the marketplace entry point)
index.html                             GitHub Pages UI; fetches marketplace.json at runtime
mintlify/                              user docs (MDX) for coder-coco.mintlify.app/plugins
bin/mint-preview.mjs                   local preview of mintlify/ (npm run docs:preview)
.github/
  workflows/ci.yml                     CI: plugin tests, validation, version gate
  scripts/validate.ts                  structural validation of catalog + plugins
  scripts/version-gate.ts              requires a version bump for every changed plugin
  scripts/*.test.ts                    tests for the two scripts above
plugins/<plugin-name>/
  .claude-plugin/plugin.json           plugin manifest (name, description, version, author, license)
  README.md                            plugin documentation
  skills/<skill-name>/SKILL.md         skills (invoked as /<skill-name>)
  agents/<agent-name>.md               subagent definitions (optional)
  references/                          reference docs that skills read at runtime (optional)
  hooks/hooks.json                     hook registrations (optional)
  scripts/ or src/                     Bun/TypeScript code used by skills or hooks (optional)
  tests/ or *.test.ts next to code     bun:test tests (optional)
```

Not every plugin uses every directory: `model-skills` is skills + references only; `pr-watch` has
`hooks/` and `scripts/` with colocated tests; `issue-template-gate` has `hooks/`, `src/`, and `tests/`; `md-diff`
is a mod with `hooks/`, `types/`, and `tests/` that run with `claude plugin test`.

## Contributing

1. Create `plugins/<plugin-name>/.claude-plugin/plugin.json` with `name` (must equal the directory name),
   `description`, `version` (semver), `author`, and `license`.
2. Add skills as `plugins/<plugin-name>/skills/<skill-name>/SKILL.md`, each with YAML frontmatter containing a
   non-empty `description`. Agents in `agents/*.md` need the same.
3. Register the plugin in `.claude-plugin/marketplace.json`. Entries use this key order:
   `name`, `source` (`./plugins/<plugin-name>`), `description`, `author`, `license`, `repository`, `keywords`,
   `category`. Keep `description` aligned with the plugin's `plugin.json`.
4. Open a pull request.

**Version bump rule:** any change under `plugins/<plugin-name>/` must bump `version` in that plugin's
`plugin.json` (patch for fixes and docs, minor for new behaviour). CI enforces this on pull requests. The
version is not duplicated in `marketplace.json`.

## Running checks locally

Requires [Bun](https://bun.sh).

```shell
# Tests for a plugin that has them
(cd plugins/pr-watch && bun test)
(cd plugins/issue-template-gate && bun test)

# Validate the catalog and every plugin (exits 1 and lists every problem)
bun .github/scripts/validate.ts

# Tests for the CI scripts (the ./ is needed: bun skips dot-directories otherwise)
bun test ./.github/scripts

# Version gate against main, including uncommitted and untracked changes
git fetch origin main
bun .github/scripts/version-gate.ts origin/main --working-tree
```

## What CI checks

`.github/workflows/ci.yml` runs on every pull request and on pushes to `main`:

| Job | What it does |
| --- | --- |
| `test` | Finds every plugin containing `*.test.ts` files (outside `node_modules`) and runs `bun test` in that plugin's directory. Fails if any plugin's tests fail. |
| `validate` | Runs `bun .github/scripts/validate.ts`: `marketplace.json` and every `plugin.json` parse; `plugin.json` has `name`, `description`, `version` (semver), `author`, `license`; every catalog `source` exists; every `plugins/*` directory is in the catalog; catalog name, `plugin.json` name, and directory name match; every `skills/*/SKILL.md` and `agents/*.md` has frontmatter with a non-empty `description`; `hooks/hooks.json` is valid JSON when present. Also runs the scripts' own tests. |
| `version-gate` | Pull requests only. For each plugin with changes relative to the PR base, requires its `plugin.json` version to be semver-greater than on the base. New and deleted plugins pass. |

See the [Claude Code plugin docs](https://code.claude.com/docs) for the full plugin reference.
