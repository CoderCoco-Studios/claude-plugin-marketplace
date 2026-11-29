# Arrow: detection

Which `PreToolUse` calls are gated issue creates (`gh issue create`, `gh api` POST issues, `gh api graphql` createIssue, GitHub MCP creates), and which repo each targets.

## Status

**MAPPED** — not yet audited (git SHA `null`). Specs describe the code as it stands, plus three `[ ]` specs: the GraphQL fallback limited to the step's own text (ITG-DET-027), non-github.com `--hostname` creates ungated (ITG-DET-028), and the README wrapper list (ITG-DET-029). No `@spec` annotations yet.

## References

### HLD
- docs/high-level-design.md
- docs/intent/issue-template-gate/issue-template-gate-design.md

### LLD
- docs/intent/issue-template-gate/detection/detection-design.md

### EARS
- docs/intent/issue-template-gate/detection/detection-specs.md (28 specs: 23 `[x]`, 3 `[ ]`, 2 `[D]`; ITG-DET-007 retired)

### Tests
- plugins/issue-template-gate/tests/bash-command.test.ts:9-53, 83-110 (tokenizer, create forms, gh api parsing, wrappers, bash -c, eval, substitution state)
- plugins/issue-template-gate/tests/graphql-gate.test.ts (GraphQL detection and repo hints)
- plugins/issue-template-gate/tests/git-checkout.test.ts (remote parsing, normalisation, default repo, placeholders)
- plugins/issue-template-gate/tests/review-fixes.test.ts:19-45, 55-65 (substitutions, GH_REPO scoping, `gh issue --repo X create`, per-create cwd)
- plugins/issue-template-gate/tests/hooks.test.ts:12-19, 79-83 (MCP detection, unresolvable repo)

### Code
- plugins/issue-template-gate/src/lib/bash-command.ts:1-38, 112-252 (create side; 40-110, 180-191, 254-288 belong to read-tracking)
- plugins/issue-template-gate/src/lib/shell-tokenizer.ts
- plugins/issue-template-gate/src/lib/gh-api-args.ts
- plugins/issue-template-gate/src/lib/graphql-create.ts
- plugins/issue-template-gate/src/lib/repo-name.ts
- plugins/issue-template-gate/src/lib/git-checkout.ts
- plugins/issue-template-gate/src/gate.ts:41-53 (`detect`), 79-86 (`resolveTarget`)
- plugins/issue-template-gate/src/lib/github-cli.ts:35-45 (`repoView`, `repoFromNodeId`)

## Architecture

**Purpose:** Produce the ordered list of gated creates in a tool call, each with its target repo (or a reason it is unknown).

**Key Components:**
1. `shell-tokenizer.ts`: segments, quotes, redirections, wrapper stripping, heredoc stripping, quoted substitutions.
2. `BashCommand.walk` / `issueCreates`: directory and `GH_REPO` tracking, recursion into `bash -c`, `eval`, and `"$(…)"`.
3. `gh-api-args.ts` / `graphql-create.ts`: `gh api` method and endpoint; GraphQL `createIssue` and `repositoryId`/`owner`/`name`.
4. `IssueGate.resolveTarget` + `GitCheckout.defaultRepo` + `repo-name.ts`: `repositoryId` → node lookup; `-R`/`GH_REPO` → placeholders; else `gh repo view` → `origin` → first remote.

## Spec Coverage

| Category | Spec IDs | Implemented | Deferred | Gaps |
|----------|----------|-------------|----------|------|
| Bash create forms | ITG-DET-001 to ITG-DET-006, ITG-DET-008 to ITG-DET-010, ITG-DET-027, ITG-DET-028 | 9 | 0 | 2 |
| MCP create forms | ITG-DET-011 to ITG-DET-013 | 3 | 0 | 0 |
| Shell structure | ITG-DET-014 to ITG-DET-019, ITG-DET-029 | 6 | 0 | 1 |
| Repo resolution | ITG-DET-020 to ITG-DET-024 | 5 | 0 | 0 |
| Non-goals | ITG-DET-025 to ITG-DET-026 | 0 | 2 | 0 |

**Summary:** 23 of 26 active specs implemented; 3 gaps; 2 deferred (other hosts, browser creates; README.md:129).

## Key Findings

1. **GraphQL whole-command false positive** — with no readable query, the whole command text is searched for `createIssue` (graphql-create.ts:59; bash-command.ts:242), so unrelated steps can make a query-less `gh api graphql` a create. ITG-DET-027 limits the search to the step's own text and attached heredoc. Untested.
2. **`--hostname` silently ignored** — `gh api --hostname <ghe> repos/O/R/issues -f …` is gated against github.com's `O/R` (gh-api-args.ts:7, 37-41). ITG-DET-028 lets non-github.com hosts pass ungated. Untested.
3. **Creates outside `gh` and MCP are not detected** — `curl -X POST api.github.com/repos/O/R/issues`, `gh` aliases, script files. Within README.md:16-21's stated scope.
4. **Dead or test-only code** — `BashCommand.segments` (bash-command.ts:113-117), `ghRepoEnv` (119-129, test-only), `IssueCreate.via` (15, never read in src).
5. **README wrapper list is partial** — README.md:23 vs shell-tokenizer.ts:15-29 (ITG-DET-029).

## Work Required

### Must Fix
1. None.

### Should Fix
2. ITG-DET-027: restrict the GraphQL fallback to the step's own arguments and attached heredoc body; tests for the heredoc case and the `; grep createIssue` false positive.
3. ITG-DET-028: skip `gh api` calls whose `--hostname` is not github.com; test.
4. Remove `BashCommand.segments`, `BashCommand.ghRepoEnv` (and its test), and `IssueCreate.via`.
5. Add `@spec` annotations.

### Nice to Have
6. ITG-DET-029: list every stripped wrapper in README.md:23.
