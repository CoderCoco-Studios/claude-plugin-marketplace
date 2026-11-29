# CI Specs

Specs for the marketplace CI: the `CI` GitHub Actions workflow (`.github/workflows/ci.yml`), the structural validator (`.github/scripts/validate.ts`), and the version gate (`.github/scripts/version-gate.ts`). Design: [ci-design.md](ci-design.md).

## Workflow

- [x] **MKT-CI-001**: The `CI` workflow in `.github/workflows/ci.yml` shall run on every `pull_request` event, whatever the target branch, and on every push to `main`.
- [x] **MKT-CI-002**: The `CI` workflow shall grant its jobs only the `contents: read` token permission.
- [x] **MKT-CI-003**: When the `CI` workflow runs, its `test` job shall run `bun test` from the directory `plugins/<plugin>` for each plugin directory that contains at least one `*.test.ts` file outside `node_modules`.
- [x] **MKT-CI-004**: When no plugin directory contains a `*.test.ts` file outside `node_modules`, the `CI` workflow's `test` job shall pass.
- [x] **MKT-CI-005**: If `bun test` fails in one or more plugin directories, then the `CI` workflow's `test` job shall still run the remaining plugins' tests, emit one `::error::` annotation naming every failing plugin, and fail.
- [x] **MKT-CI-006**: When the `CI` workflow runs, its `validate` job shall run `bun .github/scripts/validate.ts` from the repo root and fail if the script exits non-zero.
- [x] **MKT-CI-007**: When the `CI` workflow runs, its `validate` job shall run `bun test ./.github/scripts` and fail if any test of the CI scripts fails.
- [x] **MKT-CI-008**: When the `CI` workflow runs for a `pull_request` event, and only then, its `version-gate` job shall check out full git history, run `.github/scripts/version-gate.ts` in committed mode against `origin/<PR base branch>`, and fail if the script exits non-zero.

## Structural validator (validate.ts)

- [x] **MKT-CI-009**: When `.github/scripts/validate.ts` is run from the command line, it shall validate the repo rooted at its first argument, or at the current working directory when no argument is given.
- [x] **MKT-CI-010**: `validate.ts` shall report an error when `.claude-plugin/marketplace.json` is missing, does not parse as JSON, is not a JSON object, or has a `plugins` field that is not an array.
- [x] **MKT-CI-011**: For every directory directly under `plugins/`, `validate.ts` shall report an error when that directory's `.claude-plugin/plugin.json` is missing, does not parse as JSON, or is not a JSON object.
- [x] **MKT-CI-012**: For every plugin's `plugin.json`, `validate.ts` shall report a separate error for each of `name`, `description`, `version`, `author`, and `license` that is absent, null, a blank string, or an empty object.
- [x] **MKT-CI-013**: When a plugin's `plugin.json` has a `version` that is present but is not a string matching Semantic Versioning 2.0.0 (leading zeros in numeric prerelease identifiers rejected), `validate.ts` shall report an error.
- [x] **MKT-CI-014**: When a plugin's `plugin.json` has a string `name` that differs from the plugin's directory name under `plugins/`, `validate.ts` shall report an error.
- [x] **MKT-CI-015**: For every directory directly under `plugins/<plugin>/skills/`, `validate.ts` shall report an error when it has no `SKILL.md`, when its `SKILL.md` has no YAML frontmatter block opened by `---` on line 1 and closed by a later `---` line, or when that frontmatter has no non-empty top-level `description`.
- [x] **MKT-CI-016**: For every `*.md` file directly in `plugins/<plugin>/agents/`, `validate.ts` shall report an error when the file has no YAML frontmatter block or that frontmatter has no non-empty top-level `description`.
- [x] **MKT-CI-017**: Where `plugins/<plugin>/hooks/hooks.json` exists, `validate.ts` shall report an error when that file does not parse as a JSON object.
- [x] **MKT-CI-018**: When `validate.ts` reads a skill or agent frontmatter `description`, it shall ignore a leading byte-order mark, accept CRLF line endings, accept a plain or once-quoted value on the `description:` line, and accept a block scalar (`|` or `>`) or an empty `description:` line followed by indented continuation lines, joining those lines with spaces.
- [x] **MKT-CI-019**: For every entry in the catalog's `plugins` array, `validate.ts` shall report an error when the entry has no string `name`, and when its `name` repeats the `name` of an earlier entry.
- [ ] **MKT-CI-020**: For every catalog entry with a string `name`, `validate.ts` shall report an error when its `source` is not exactly the string `./plugins/<entry name>`, or when `plugins/<entry name>` is not an existing directory; other spellings that resolve to the same directory (for example `plugins/<entry name>` or `./plugins/../plugins/<entry name>`) shall be rejected.
- [x] **MKT-CI-021**: When a catalog entry's `source` resolves to a plugin directory whose `plugin.json` has a string `name` different from the entry's `name`, `validate.ts` shall report an error.
- [x] **MKT-CI-022**: When `.claude-plugin/marketplace.json` loaded as a JSON object, `validate.ts` shall report an error for every directory directly under `plugins/` that no catalog entry's string `source` resolves to.
- [x] **MKT-CI-023**: `validate.ts` shall collect every error before reporting; when run from the command line it shall print each error to stderr prefixed `error: ` followed by a problem count and exit 1, or print `Marketplace validation passed.` and exit 0 when there are none.
- [ ] **MKT-CI-024**: If a catalog entry's `source` is not a string (for example an object-form `github` or `url` source), then `validate.ts` shall reject the entry with exactly one error for that entry and shall not also report the entry's plugin directory as not listed in the catalog.

## Version gate (version-gate.ts)

- [x] **MKT-CI-025**: When `.github/scripts/version-gate.ts` is run from the command line, it shall use as base ref the first argument not starting with `--`, else the `BASE_REF` environment variable, else `origin/main`, and shall select working-tree mode when the argument `--working-tree` is present.
- [x] **MKT-CI-026**: The version gate shall compare changes against the merge base of the base ref and `HEAD`, so that commits landing on the base branch after the branch forked do not count as changes.
- [x] **MKT-CI-027**: If `git merge-base` or `git diff` fails during a version gate run, then the version gate shall abort with an error naming the failed git command.
- [x] **MKT-CI-028**: While the version gate runs in committed mode, it shall treat as changed the files listed by `git diff --name-only <merge base> HEAD`.
- [x] **MKT-CI-029**: While the version gate runs in working-tree mode, it shall treat as changed the files listed by `git diff --name-only <merge base>` plus every untracked file not excluded by `.gitignore`.
- [x] **MKT-CI-030**: The version gate shall treat a plugin as changed when at least one changed file path lies inside its directory `plugins/<plugin>/`; a file directly in `plugins/` shall not mark any plugin as changed.
- [x] **MKT-CI-031**: When a changed plugin has no `.claude-plugin/plugin.json` on the head side (`HEAD` in committed mode, the working tree in working-tree mode), the version gate shall treat it as deleted and pass it.
- [x] **MKT-CI-032**: When a changed plugin's head-side `plugin.json` does not parse, has no string `version`, or has a `version` that is not semver, the version gate shall report an error naming the plugin and the reason.
- [x] **MKT-CI-033**: When a changed plugin has a valid head-side `plugin.json` but no `plugin.json` at the merge base, the version gate shall treat it as new and pass it.
- [x] **MKT-CI-034**: When a changed plugin has a valid semver `version` at both the merge base and the head side, the version gate shall report an error naming the plugin, both versions, and the manifest path to bump unless the head version has strictly greater semver precedence than the base version.
- [x] **MKT-CI-035**: When the version gate compares two plugin versions, it shall apply Semantic Versioning 2.0.0 precedence: numeric major, minor, and patch; a release above its prereleases; prerelease identifiers compared field by field with numeric identifiers below alphanumeric ones; build metadata ignored.
- [x] **MKT-CI-036**: When `version-gate.ts` is run from the command line, it shall print `Changed plugins vs <base>: ` followed by the changed plugin names or `(none)`, then either print each error to stderr prefixed `error: ` and exit 1, or print `Version gate passed.` and exit 0.
- [ ] **MKT-CI-037**: When a file is moved or renamed out of a plugin directory `plugins/<plugin>/`, the version gate shall treat the plugin the file left as changed.
- [ ] **MKT-CI-038**: When a changed file inside `plugins/<plugin>/` has non-ASCII characters in its path, the version gate shall treat that plugin as changed.
- [ ] **MKT-CI-039**: While the version gate runs in working-tree mode from a subdirectory of the repo, it shall detect untracked files anywhere in the repo and read each changed plugin's working-tree `plugin.json` relative to the repo root.
- [ ] **MKT-CI-040**: If a changed plugin's `plugin.json` at the merge base does not parse or has no valid semver `version`, then the version gate shall pass that plugin and print a warning naming the plugin and the reason no version comparison was made.
- [ ] **MKT-CI-041**: The version gate and `validate.ts` shall accept and reject the same set of plugin `version` strings as semver.
- [x] **MKT-CI-044**: When a changed plugin's head-side `version` has strictly greater semver precedence than its merge-base `version`, the version gate shall pass that plugin whatever the size of the bump, including a major bump, a prerelease, and a bump that skips versions (for example `0.2.1` to `0.2.3`).

## Documented rules owed a check

Each spec below turns a rule written in `README.md`, `CLAUDE.md`, or the sub-HLD into a CI check (tenet: documented repo rules are enforced by CI). None is implemented yet.

- [ ] **MKT-CI-042**: For every entry in the catalog's `plugins` array, `validate.ts` shall report an error when any of `repository`, `keywords`, or `category` is absent, and when the entry's keys among `name`, `source`, `description`, `author`, `license`, `repository`, `keywords`, and `category` do not appear in that relative order.
- [ ] **MKT-CI-043**: When a catalog entry's `description` is not identical to the `description` in the `plugin.json` of the plugin directory its `source` resolves to, `validate.ts` shall report an error naming the plugin.
- [ ] **MKT-CI-045**: For every directory directly under `plugins/`, `validate.ts` shall report an error when that directory has no `README.md` file.
- [ ] **MKT-CI-046**: For every directory directly under `plugins/`, `validate.ts` shall report an error unless that directory ships at least one of: a subdirectory of `skills/` containing a `SKILL.md`, a `*.md` file directly in `agents/`, or a `hooks/hooks.json` file.
- [ ] **MKT-CI-047**: When a plugin's `SKILL.md` body has a heading whose text begins with `Step`, `validate.ts` shall report an error unless that heading is a level-2 heading of the form `## Step N: Title` or `## Step N — Title`, with `N` a positive integer. A skill with no `Step` headings, or with step numbers that are not consecutive, shall not be reported.
- [ ] **MKT-CI-048**: For every directory directly under `plugins/`, `validate.ts` shall report an error when the root `README.md` plugin table has no row linking to `plugins/<plugin>` or that row's Version cell differs from the plugin's `plugin.json` `version`.
