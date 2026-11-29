# Arrow: ci

The enforced half of the marketplace rules: the `CI` workflow, the structural validator, and the version gate, with their `bun:test` suites.

## Status

**MAPPED** — not yet audited (git SHA `null`). Specs describe the code as it stands. Thirteen gaps are recorded as `[ ]` specs: seven script defects and six documented rules that CI does not yet check. No `@spec` annotations yet.

## References

### HLD
- docs/high-level-design.md
- docs/intent/marketplace/marketplace-design.md (sub-HLD: shared rules and the enforced-vs-documented matrix)

### LLD
- docs/intent/marketplace/ci/ci-design.md

### EARS
- docs/intent/marketplace/ci/ci-specs.md (48 specs: 35 `[x]`, 13 `[ ]`, 0 `[D]`)

### Tests
- .github/scripts/validate.test.ts
- .github/scripts/version-gate.test.ts

### Code
- .github/workflows/ci.yml
- .github/scripts/validate.ts
- .github/scripts/version-gate.ts

## Architecture

**Purpose:** Fail a pull request (or a push to `main`) when a plugin's tests fail, when the catalog or a plugin's structure breaks the shared rules, or, on pull requests, when a changed plugin's version was not bumped.

**Key Components:**
1. `ci.yml`: three jobs. `test` runs `bun test` per plugin that has tests. `validate` runs validate.ts and the script tests. `version-gate` runs on PRs only.
2. `validate.ts`: dependency-free checks of the catalog, `plugin.json` fields and semver, name/source/directory consistency, skill and agent frontmatter, and `hooks.json`. It reports every error and exits 1 if there are any.
3. `version-gate.ts`: three-dot diff against the merge base. Each changed plugin must have a semver-greater `plugin.json` version, of any bump size. New and deleted plugins pass. Pull requests only; direct pushes to `main` rely on GitHub branch protection, configured outside the repo.

## Spec Coverage

| Category | Spec IDs | Implemented | Deferred | Gaps |
|----------|----------|-------------|----------|------|
| Workflow | MKT-CI-001 to MKT-CI-008 | 8 | 0 | 0 |
| Validator | MKT-CI-009 to MKT-CI-024 | 14 | 0 | 2 (MKT-CI-020, MKT-CI-024) |
| Version gate | MKT-CI-025 to MKT-CI-041, MKT-CI-044 | 13 | 0 | 5 (MKT-CI-037 to MKT-CI-041) |
| Documented rules owed a check | MKT-CI-042, 043, 045 to 048 | 0 | 0 | 6 (MKT-CI-042, 043, 045 to 048) |

**Summary:** 35 of 48 active specs implemented; 13 gaps; 0 deferred. Test suites: 44 tests, all passing (`bun test ./.github/scripts`). They pin most `[x]` specs, but not MKT-CI-018 beyond folded `>`, MKT-CI-019 duplicates, MKT-CI-025/036 (gate CLI), MKT-CI-027, MKT-CI-044 (skipped-version and prerelease bumps), or the workflow (MKT-CI-001..008).

## Key Findings

1. **Renames hide the plugin a file left.** version-gate.ts:105-106 has no `--no-renames` (MKT-CI-037).
2. **Non-ASCII paths are missed.** No `-z` and no `core.quotePath=false` (version-gate.ts:105-106, 110), so quoted paths fail the `^plugins\/` match at 57 (MKT-CI-038).
3. **Working-tree mode assumes cwd is the repo root.** version-gate.ts:110, 121, 153. From a subdirectory, a changed plugin reads as deleted and passes (MKT-CI-039).
4. **A bad base manifest is skipped silently** (version-gate.ts:139, MKT-CI-040). It should pass with a warning naming the plugin and reason.
5. **Two semver regexes disagree.** validate.ts:14-15 vs version-gate.ts:16-17 (`1.0.0-01`) (MKT-CI-041).
6. **Non-string catalog `source` is double-reported** as missing and as unlisted (validate.ts:158-161, 176) (MKT-CI-024). Object-form sources are rejected by design; only the duplicate error is the defect. String sources are resolved, not compared literally, so `plugins/<name>` passes where only `./plugins/<name>` is allowed (validate.ts:162-168, MKT-CI-020).
7. **Documented rules with no check.** Documented repo rules are meant to be enforced by CI, and six are not: catalog key order and required `repository`/`keywords`/`category` (MKT-CI-042), catalog description equal to `plugin.json` (MKT-CI-043), a plugin `README.md` (MKT-CI-045), at least one skill, agent, or `hooks.json` (MKT-CI-046), `## Step N` heading form (MKT-CI-047), and the README plugin-table version column (MKT-CI-048).
8. **Doc drift on bump size.** CLAUDE.md:36 and README.md:71-72 say patch or minor; the gate accepts any greater version by design (MKT-CI-044). Both docs must say "semver-greater version bump". CLAUDE.md:33 and README.md:64 should also admit agent-only and hooks-only plugins (MKT-CI-046).
9. **Branch protection is an out-of-repo dependency.** The gate is PR-only (MKT-CI-008); direct pushes to `main` must be blocked by GitHub branch protection, which the repo owner configures.
10. **No `bun install` step; actions pinned by tag, not SHA; Bun version unpinned** (ci.yml:16-17, 47-48, 59-62). This works today only because nothing has dependencies.
11. **`runGate` inherits global git config** (version-gate.ts:63-66). The tests isolate only their own git calls (version-gate.test.ts:50).

## Work Required

### Must Fix
1. Close the version-gate blind spots that let an unbumped change pass: renames and non-ASCII paths (MKT-CI-037, MKT-CI-038).

### Should Fix
2. Add the validate.ts checks for documented rules (MKT-CI-042, 043, 045 to 048). With the gate change, fix the bump-size wording in CLAUDE.md:36 and README.md:71-72.
3. Make working-tree mode root-relative (MKT-CI-039).
4. Share one semver grammar between the scripts (MKT-CI-041).
5. Require `source` to be exactly `./plugins/<name>` (MKT-CI-020) and reject a non-string `source` with one error (MKT-CI-024).
6. Warn on a bad base manifest (MKT-CI-040).
7. Add `@spec` annotations to ci.yml, both scripts, and both test files. Add tests for the untested specs listed above.

### Nice to Have
8. Decide on SHA pinning, a Bun version pin, a `bun install` step, and `set -eo pipefail` in the `test` job.
