---
parent: marketplace
prefix: MKT-CI
---

# CI

## Context and Design Philosophy

CI enforces the marketplace rules in [../marketplace-design.md](../marketplace-design.md). Every rule the repo documents is meant to be checked here; a documented rule with no check is a gap, recorded as a `[ ]` spec. CI has three jobs in one GitHub Actions workflow, `.github/workflows/ci.yml`: run each plugin's own tests, validate the catalog and every plugin's structure, and, on pull requests, require a version bump for every changed plugin. The two checks that are specific to this repo are Bun/TypeScript scripts under `.github/scripts/`, each with a `bun:test` suite beside it. Contributors run the same commands locally before pushing (CLAUDE.md:40-45, README.md:75-93).

Guiding principles visible in the code:

- **No dependencies.** Both scripts import only `node:fs`, `node:path`, and Bun built-ins (validate.ts:11-12, version-gate.ts:13-14). validate.ts:8-9 states that frontmatter is read with a minimal reader that only looks for a top-level `description`.
- **Report everything, then fail.** Both scripts collect every error before exiting 1 (validate.ts:97, 186-191; version-gate.ts:128, 155-158), and the `test` job keeps going after a failing plugin (ci.yml:29-40).
- **Scripts are importable and testable.** Each script exports its logic (`validate`, `frontmatterDescription`, `SEMVER`; `compareSemver`, `changedPlugins`, `runGate`) and guards its CLI behind `import.meta.main` (validate.ts:184, version-gate.ts:149).

## Workflow (ci.yml)

Triggers: `pull_request` for any target branch, and `push` to `main` (ci.yml:3-6). Token permission: `contents: read` (ci.yml:8-9). Each job checks out with `actions/checkout@v7.0.1` and installs Bun with `oven-sh/setup-bun@v2.2.0`, both pinned by tag (ci.yml:16-17, 47-48, 59-62). No job runs `bun install`, sets a Bun version, caches, sets timeouts, or sets concurrency.

| Job | Runs when | What it does | Specs |
|-----|-----------|--------------|-------|
| `test` (Plugin tests) | every run | `find plugins -name '*.test.ts' -not -path '*/node_modules/*' \| cut -d/ -f2 \| sort -u` lists plugin dirs with tests (ci.yml:21-24); passes with a notice if none (25-28); runs `bun test` in each inside a log group, tracks failures in an array, emits `::error::Tests failed in: …` and exits 1 if any failed (29-41). The script runs under `set -u` only, not `-e` or `pipefail` (20). | MKT-CI-003..005 |
| `validate` (Validate marketplace) | every run | `bun .github/scripts/validate.ts` (ci.yml:49-50), then `bun test ./.github/scripts` (51-52). The leading `./` is needed because Bun skips dot-directories when filtering by path (CLAUDE.md:44). | MKT-CI-006, MKT-CI-007 |
| `version-gate` (Version bump gate) | `pull_request` only (ci.yml:56) | Checks out with `fetch-depth: 0` (60-61), sets `BASE_REF=origin/${{ github.base_ref }}` (64-65), runs `bun .github/scripts/version-gate.ts "$BASE_REF"` in committed mode (66). | MKT-CI-008 |

On a `pull_request` event, `actions/checkout` checks out GitHub's synthetic merge commit by default, so `HEAD` in the gate is the PR merged onto its base tip. [inferred] The merge base is then the base tip, and the gate's diff is "base tip vs merged result".

## Structural validator (validate.ts)

`validate(rootArg)` (validate.ts:95-182) returns a list of error strings. The CLI (184-193) passes `argv[2]` or `cwd` (MKT-CI-009) and prints the result (MKT-CI-023).

Order of checks:

1. **Catalog file** (100-106): `readJson` (37-54) pushes an error for a missing, unparsable, or non-object file; then `plugins` must be an array (MKT-CI-010).
2. **Each plugin directory** (108-144): every directory under `plugins/` from `listDirs` (29-35), sorted, including dot-directories. `Dirent.isDirectory()` is false for symlinks, so symlinked plugin directories are skipped. For each:
   - `plugin.json` read and recorded in `pluginNames` (dir → manifest `name`) (113-115, MKT-CI-011).
   - Required fields via `isPresent` (56-61): absent, null, blank string, or empty object/array count as missing. Any other type, such as a number or boolean, counts as present (MKT-CI-012).
   - `version` against `SEMVER` (14-15), the full semver 2.0.0 grammar (MKT-CI-013).
   - `name` must equal the directory name (123-125, MKT-CI-014).
   - Skills: each directory one level under `skills/` must hold a `SKILL.md` that passes `checkMarkdown` (128-133, MKT-CI-015). Agents: each `*.md` directly in `agents/` (135-140, MKT-CI-016). Nested agent files are not checked.
   - `hooks/hooks.json`, when present, must parse to an object (142-143, MKT-CI-017). Its schema is not checked.
3. **Catalog entries vs disk** (146-173): per entry, a missing `name` ends that entry's checks (151-154). A duplicate name is reported, but checking continues (155). A source that is not a non-empty string (158-161) or that does not resolve to a directory (162-166) ends that entry's checks. The source must resolve to exactly `plugins/<name>` (167-168, using a literal `/` separator), and the manifest name must match (169-172) (MKT-CI-019..021). Any spelling that resolves there passes, such as `plugins/<name>`; MKT-CI-020 requires the literal `./plugins/<name>`, which is not yet checked.
4. **Unlisted directories** (175-179): each plugin directory must be the resolved target of some entry's string `source`. This check runs only when the catalog loaded (MKT-CI-022).

### Frontmatter reader

`frontmatterDescription(text)` (validate.ts:67-87) returns `null` when there is no frontmatter block and `''` when `description` is missing or empty. It strips a BOM (68) and splits on `\r?\n`. Line 1 must be `---` (69), and the block closes at the next `---` line (70). The key must start at column 0 (73). A value of `|`/`>` (with optional chomping or indent indicators) or an empty value collects the following blank or indented lines, trimmed and joined with spaces (76-84). One pair of matching surrounding quotes is stripped (85). See MKT-CI-018. This is not a YAML parser. A value such as `description: # comment` counts as non-empty. This is untested and has not been observed in this repo.

## Version gate (version-gate.ts)

`runGate({ cwd, base, workingTree })` (version-gate.ts:97-147):

1. `git merge-base <base> HEAD` (100-102, MKT-CI-026). Failure throws (101, MKT-CI-027).
2. Changed paths: committed mode `git diff --name-only <mb> HEAD` (106, MKT-CI-028). Working-tree mode `git diff --name-only <mb>` plus `git ls-files --others --exclude-standard` (105, 109-112, MKT-CI-029). A failure to list untracked files is ignored (111).
3. `changedPlugins(paths)` (54-61): unique sorted names matching `^plugins\/([^/]+)\/.` (MKT-CI-030).
4. Per plugin, the head-side `plugin.json` comes from `git show HEAD:…` or, in working-tree mode, `join(cwd, manifest)` (119-126). The base comes from `git show <mb>:…` (115-118). `parseVersion` (74-83) classifies each as `missing`, `ok`, or `bad`.
5. Decision table (130-145):

| Head | Base | Outcome | Spec |
|------|------|---------|------|
| missing | any | pass (treated as deleted) | MKT-CI-031 |
| bad | any | error | MKT-CI-032 |
| ok | missing | pass (treated as new) | MKT-CI-033 |
| ok | bad | pass silently (comment: "validate.ts covers head"); intended: pass with a warning | MKT-CI-040 (gap) |
| ok | ok | error unless head > base; any size of bump passes | MKT-CI-034, MKT-CI-044 |

`compareSemver` (20-51) implements semver precedence and throws on non-semver input (MKT-CI-035). It uses its own `SEMVER` regex (16-17), which is looser than validate.ts:14-15 in the prerelease part: it accepts numeric identifiers with leading zeros, such as `1.0.0-01`.

`git()` (63-66) runs with the caller's environment, so global and system git config (for example `diff.renames`, `core.quotePath`) affect the diff output.

## Tests

| Suite | Covers | Notes |
|-------|--------|-------|
| `.github/scripts/validate.test.ts` | MKT-CI-010..017, 019 (partial), 020, 022, 023; folded `>` description via the fixture (39) | Fixture: two valid plugins `alpha`/`beta` at 1.2.3 with one skill each; `alpha` also has an agent and `hooks.json` (21-42). Test 103-107 renames a catalog entry, which trips the source/name check (168) and so does not exercise 170-172 on its own. Uses an inline `require('node:fs')` (46) beside ESM imports. |
| `.github/scripts/version-gate.test.ts` | MKT-CI-026, 028..035 | Temp git repos with `GIT_CONFIG_GLOBAL`/`GIT_CONFIG_SYSTEM=/dev/null` for the test's own git calls (50). `runGate`'s git calls are not isolated the same way. |

Not covered by tests: duplicate catalog names, object or empty `source`, missing entry `name`, non-array `plugins`, non-object JSON, `hooks.json` that parses to an array, `|` scalars, quoted descriptions, BOM/CRLF, dot-directories, a source outside `plugins/`, direct `SEMVER`/`frontmatterDescription` tests, renames, non-ASCII paths, subdirectory cwd, bad base manifest, unparsable head JSON, merge-base failure, the gate CLI (argv/env/exit), leading-zero prereleases, and the workflow itself.

## Decisions & Alternatives

| Decision | Chosen | Alternatives Considered | Rationale |
|----------|--------|------------------------|-----------|
| Diff base for the gate | Merge base of base ref and `HEAD` (three-dot) | Two-dot diff against the base tip | Comment at version-gate.ts:98-99: changes that landed on the base after the fork are not this branch's responsibility. |
| New and deleted plugins | Pass the gate | Require a version on a new plugin's first PR; fail deletions | Stated at version-gate.ts:5 and CLAUDE.md:47. [inferred] There is no prior version to exceed, and a deleted plugin has nothing to install. |
| Bad base manifest | Pass the plugin and print a warning naming the plugin and the reason (MKT-CI-040) | Fail the gate; skip silently | validate.ts covers the head (comment at version-gate.ts:139), and a broken base should not block the PR that fixes it. A silent skip hides that no comparison was made, so the skip is announced. |
| What counts as a bump | Any semver-greater version, including major bumps, prereleases, and skipped versions such as `0.2.1` to `0.2.3` (MKT-CI-034, MKT-CI-044) | Restrict to patch or minor; require exactly the next version; classify the kind of change | The gate exists so that users see a new version whenever content changes; any greater version achieves that. Bump size is the author's judgement, and the kind of change (fix vs feature) is not visible in a diff. |
| Frontmatter parsing | Hand-written reader for one key | A YAML library | validate.ts:8-9: no dependencies. |
| Where script tests run | `validate` job | `test` job; separate job | [inferred] Keeps the `test` job's discovery limited to `plugins/`, and groups the scripts with the check they back. |
| Plugin test discovery | `find` for `*.test.ts` at run time | Hard-coded list | [inferred] New plugins with tests are picked up without editing the workflow. |
| Action pinning | Release tags | Commit SHAs | [inferred] Readability. Not stated. |
| Version gate on `main` pushes | Not run; direct pushes to `main` are prevented by GitHub branch protection, a repo setting outside CI code | Run the gate on push against the previous commit | On push there is no PR base to diff against, and blocking the push is the platform's job, not a post-hoc check's. Branch protection is an out-of-repo dependency the repo owner configures. |
| Error style | Collect all, print all, exit 1 | Fail on first error | [inferred] One CI run shows every problem. |
| Catalog `source` form | Exactly the string `./plugins/<name>`, with `<name>` the entry's `name`; object-form sources rejected (MKT-CI-020, MKT-CI-024) | Accept any string path that resolves to `plugins/<name>`; accept `github` or `url` object sources | The marketplace is a monorepo and every plugin is local, so a remote source is always a mistake. One literal spelling makes the catalog uniform and matches the documented rule (CLAUDE.md:34, MKT-CAT-005), with no path normalisation to reason about. |
| Catalog entry keys | All of `repository`, `keywords`, `category` required, in the documented key order (MKT-CI-042) | Check order only for keys that are present | Every entry carries them today (MKT-CAT-003), and the Pages site and installers get uniform entries. |
| Plugin content minimum | At least one of a skill, an agent, or `hooks/hooks.json` (MKT-CI-046) | Require at least one skill | A hooks-only plugin is a real plugin shape; requiring a skill would reject it for no user benefit. |
| `## Step N` headings | Check the form of headings that start with `Step` only (MKT-CI-047) | Require Step headings in every skill; require consecutive numbering | CI cannot tell whether a skill is a sequence of steps, and renumbering for a removed step is churn with no reader benefit. |

## Open Questions & Future Decisions

### Deferred

Known gaps in the scripts (each a `[ ]` spec):

1. **Renames hide the source plugin** (MKT-CI-037). `git diff --name-only` at version-gate.ts:105-106 runs without `--no-renames`, so a file moved out of a plugin reports only its new path. The plugin it left is not checked.
2. **Non-ASCII paths are missed** (MKT-CI-038). No `-z` and no `-c core.quotePath=false` (105-106, 110). Git quotes such paths (`"plugins/…"`), so the `^plugins\/` match at 57 fails.
3. **Working-tree mode from a subdirectory** (MKT-CI-039). `ls-files --others` lists paths relative to cwd (110). `join(cwd, manifest)` (121) and the CLI's `process.cwd()` (153) assume cwd is the repo root. From a subdirectory, untracked files are missed, and a changed plugin's head reads as `missing` and passes as deleted (132).
4. **Bad base manifest passes silently** (MKT-CI-040, version-gate.ts:139). The code `continue`s without output; the intended behaviour is to pass with a warning naming the plugin and reason.
5. **Two semver regexes** (MKT-CI-041). validate.ts:14-15 and version-gate.ts:16-17 differ: `1.0.0-01` passes the gate's regex and fails the validator's.
6. **`source` spelling not checked** (MKT-CI-020). validate.ts:162-168 resolves `source` and compares directories, so `plugins/<name>` and other spellings pass where only `./plugins/<name>` is allowed.
7. **Object-form catalog sources reported twice** (MKT-CI-024). Object sources are rejected by design, but a non-string `source` is reported as `missing "source"` (158-161), and because the unlisted check counts only string sources (176), the same plugin is also reported as not listed.

Documented rules with no check yet (each a `[ ]` spec under "Documented rules owed a check"):

8. **Catalog key order and required keys** (MKT-CI-042). CLAUDE.md:34 and README.md:66-68 fix the order `name`, `source`, `description`, `author`, `license`, `repository`, `keywords`, `category`. validate.ts checks neither the order nor the presence of `repository`, `keywords`, `category`.
9. **Catalog description equals `plugin.json` description** (MKT-CI-043). CLAUDE.md:34 and README.md:68 say "keep `description` aligned". The spec reads "aligned" as identical, which is what holds today.
10. **Plugin `README.md`** (MKT-CI-045). The layout in CLAUDE.md:21 and README.md:48 lists `README.md` without "(optional)", while other optional parts are marked.
11. **At least one skill, agent, or hooks file per plugin** (MKT-CI-046). Nothing checks that a plugin ships any content.
12. **`## Step N` heading form** (MKT-CI-047). CLAUDE.md:53 asks new skills to use `## Step N: Title` or `## Step N — Title`. Nothing checks the form.
13. **README plugin-table version column** (MKT-CI-048). README.md:15-16 says the column mirrors each `plugin.json`. Nothing compares them.

Other observations to confirm or act on:

14. **Doc drift on bump size.** CLAUDE.md:36 says "a patch or minor version bump" and README.md:71-72 says "patch for fixes and docs, minor for new behaviour". Both must change to "a semver-greater version bump" (any greater version, major and prerelease included) to match the gate. Fix with the next code change to the gate. Likewise CLAUDE.md:33 ("Create one or more ... `SKILL.md` files") and README.md:64 should allow agent-only and hooks-only plugins (MKT-CI-046).
15. **Branch protection is an out-of-repo dependency.** The gate runs on pull requests only (MKT-CI-008); direct pushes to `main` are meant to be blocked by GitHub branch protection, which the repo owner configures in repo settings. Nothing in the repo verifies that the setting is on.
16. **No `bun install` step.** No job installs dependencies (ci.yml). This works today because the scripts and plugin tests import only built-ins. A plugin that adds a `package.json` dependency would fail in CI. Whether plugins may have dependencies at all is not stated.
17. **Actions pinned by tag, not SHA; Bun version unpinned** (ci.yml:16-17, 47-48, 59-62). Supply-chain hardening vs readability has not been decided.
18. **README's validator summary is incomplete.** README.md:102 omits the duplicate-name check (validate.ts:155) and the rule that a source must be exactly `plugins/<name>` (167-168), and says `hooks.json` must be "valid JSON" where the code requires a JSON object (45-47).
19. **Local-run guidance diverges.** README.md:91 runs `git fetch origin main` before the local gate. CLAUDE.md:45 does not, and the script never fetches. CLAUDE.md:42 hard-codes which plugins have tests, while CI discovers them (ci.yml:21-24).
20. **Edge behaviours that may or may not be intended:** deleting only a plugin's `plugin.json` passes as a plugin deletion (version-gate.ts:132). Renaming a whole plugin directory passes as one new plugin and one deleted plugin (132, 138). Unknown CLI flags are ignored (151-152). `author: 5` passes the required-field check, while `author: {}` fails it (validate.ts:56-61). Dot-directories under `plugins/` are validated as plugins (29-35).
21. **Workflow shell robustness.** The `test` step uses `set -u` without `-e`/`pipefail` (ci.yml:20). A `find` failure would yield an empty list and a pass.
22. **No timeouts, concurrency group, or caching** in ci.yml. Unknown whether that is intended.

## References

- Code: `.github/workflows/ci.yml`, `.github/scripts/validate.ts`, `.github/scripts/version-gate.ts`
- Tests: `.github/scripts/validate.test.ts`, `.github/scripts/version-gate.test.ts`
- Specs: [ci-specs.md](ci-specs.md)
- Parent: [../marketplace-design.md](../marketplace-design.md)
- Sibling: [../catalog/catalog-design.md](../catalog/catalog-design.md). The validator reads the catalog file this segment does not own.
- External: GitHub Actions `actions/checkout`, `oven-sh/setup-bun`; Bun runtime and `bun:test`; git
