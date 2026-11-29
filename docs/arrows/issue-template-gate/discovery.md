# Arrow: discovery

Which issue templates a target repo requires: template path rules, remote discovery on the default branch, the local-checkout and org `.github` fallbacks, and the per-session discovery cache.

## Status

**MAPPED** — not yet audited (git SHA `null`). Specs describe the code as it stands, plus two `[ ]` specs: URL-encoded contents paths (ITG-DISC-021) and case-insensitive remote legacy files (ITG-DISC-022). No `@spec` annotations yet.

## References

### HLD
- docs/high-level-design.md
- docs/intent/issue-template-gate/issue-template-gate-design.md

### LLD
- docs/intent/issue-template-gate/discovery/discovery-design.md

### EARS
- docs/intent/issue-template-gate/discovery/discovery-specs.md (23 specs: 21 `[x]`, 2 `[ ]`, 0 `[D]`; ITG-DISC-003 retired)

### Tests
- plugins/issue-template-gate/tests/template-discovery.test.ts (remote, case-variant folder, local listing, org fallback, missing repo, local fallback)
- plugins/issue-template-gate/tests/github-cli.test.ts (`isNotFound`, exact argv)
- plugins/issue-template-gate/tests/templates.test.ts:4-16 (`isTemplatePath`, `templateKey`)
- plugins/issue-template-gate/tests/hooks.test.ts:44-77 (cache TTL, template-less, missing repo, discovery failure)
- plugins/issue-template-gate/tests/review-fixes.test.ts:149-160 (unreadable local `.github` fails)
- plugins/issue-template-gate/tests/session-store.test.ts:57-72 (cache TTL)

### Code
- plugins/issue-template-gate/src/lib/template-discovery.ts
- plugins/issue-template-gate/src/lib/github-cli.ts:1-33
- plugins/issue-template-gate/src/lib/templates.ts:1-24
- plugins/issue-template-gate/src/gate.ts:13, 111-118
- plugins/issue-template-gate/src/lib/session-store.ts:171-186

## Architecture

**Purpose:** Return the templates a repo requires, its source (`remote`, `local`, `org`, `none`), or a failure that the gate turns into a fail-closed deny.

**Key Components:**
1. `templates.ts` path rules: `.github/issue_template/*.{md,yml,yaml}` plus three legacy files, case-insensitive; `templateKey`.
2. `TemplateDiscovery.remote`: four parallel `gh api` contents calls, a case-variant folder fallback, a repo-existence check on zero templates.
3. `TemplateDiscovery.discover`: local checkout on non-404 failure (matching remote only, scan errors fail), org `.github` on zero templates.
4. `IssueGate.discover` + `SessionStore` cache: 10 minutes, per repo, successes only.

## Spec Coverage

| Category | Spec IDs | Implemented | Deferred | Gaps |
|----------|----------|-------------|----------|------|
| Path rules | ITG-DISC-001 to ITG-DISC-002 | 2 | 0 | 0 |
| Remote | ITG-DISC-004 to ITG-DISC-009, ITG-DISC-021, ITG-DISC-022, ITG-DISC-024 | 7 | 0 | 2 |
| Local fallback | ITG-DISC-010 to ITG-DISC-013 | 4 | 0 | 0 |
| Org fallback | ITG-DISC-014 to ITG-DISC-017 | 4 | 0 | 0 |
| Cache | ITG-DISC-018 to ITG-DISC-020, ITG-DISC-023 | 4 | 0 | 0 |

**Summary:** 21 of 23 active specs implemented; 2 gaps.

## Key Findings

1. **Remote legacy files are exact-case** — README.md:29 says matching is case-insensitive; remote legacy lookups use the exact `LEGACY_PATHS` (template-discovery.ts:104; templates.ts:5) and only the folder has a case fallback (110-121). ITG-DISC-022 makes them case-insensitive like local discovery.
2. **Unencoded contents paths** (github-cli.ts:27). A template path needing escaping fails discovery (closed). ITG-DISC-021.
3. **Cache keyed by repo only** — a `local` result and its `localRoot` are reused from any directory, and after `gh` recovers, for 10 minutes (gate.ts:112-118; session-store.ts:172-181). Intended; pinned by ITG-DISC-023.
4. **"Absent" is strictly `HTTP 404`** — timeouts and a missing `gh` fail closed (github-cli.ts:16-18). Pinned by github-cli.test.ts:5-10.

## Work Required

### Must Fix
1. None.

### Should Fix
2. ITG-DISC-022: find remote legacy template files at any letter case; tests for `.github/issue_template.md` and `Docs/ISSUE_TEMPLATE.md`.
3. ITG-DISC-021: URL-encode each path segment in `GitHubCli.contents`; test with a space in the path.
4. Add `@spec` annotations (including a test pinning ITG-DISC-023's cross-directory reuse).

### Nice to Have
5. Mention case-variant folders in `/file-issue` Step 1.
