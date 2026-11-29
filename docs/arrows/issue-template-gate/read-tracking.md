# Arrow: read-tracking

What counts as Claude reading a template: `Read`, Bash read verbs, `gh api` contents, `curl`/`wget`, `WebFetch`, and GitHub MCP `get_file_contents`, recorded on `PostToolUse`.

## Status

**MAPPED** — not yet audited (git SHA `null`). Specs describe the code as it stands, plus four `[ ]` specs: output sent elsewhere does not count (ITG-READ-018, ITG-READ-019), the session `GH_REPO` fills placeholders (ITG-READ-020), and the README read-verb list (ITG-READ-023). No `@spec` annotations yet.

## References

### HLD
- docs/high-level-design.md
- docs/intent/issue-template-gate/issue-template-gate-design.md

### LLD
- docs/intent/issue-template-gate/read-tracking/read-tracking-design.md

### EARS
- docs/intent/issue-template-gate/read-tracking/read-tracking-specs.md (26 specs: 21 `[x]`, 4 `[ ]`, 1 `[D]`)

### Tests
- plugins/issue-template-gate/tests/read-tracker.test.ts (Read per remote, cat glob, ls/find, placeholders, curl, WebFetch, MCP)
- plugins/issue-template-gate/tests/bash-command.test.ts:55-81, 112-130 (read verbs, cd, partial and discarded output, contents GET vs PUT, curl/wget)
- plugins/issue-template-gate/tests/review-fixes.test.ts:48-51, 115-135 (`--silent`, partial Read, command `GH_REPO` placeholders)
- plugins/issue-template-gate/tests/hooks.test.ts:104-116 (fork Read plus cat unblocks upstream)
- plugins/issue-template-gate/tests/templates.test.ts:18-24 (GitHub file URLs)

### Code
- plugins/issue-template-gate/src/track.ts
- plugins/issue-template-gate/src/lib/bash-command.ts:40-110, 180-191, 254-288 (read side; `walk` at 145-178 shared with detection)
- plugins/issue-template-gate/src/lib/templates.ts:26-49
- plugins/issue-template-gate/src/lib/git-checkout.ts:36-57
- plugins/issue-template-gate/src/lib/session-store.ts:116-131

## Architecture

**Purpose:** Turn successful tool calls into `read` events keyed by repo and template path.

**Key Components:**
1. `ReadTracker.targets`: per-tool dispatch; `coversWholeFile` for paged Reads.
2. `BashCommand.templateReads`: top-level read verbs with `cd` tracking, `head`/`tail` limits, `sed` partial forms, `/dev/null` discard; `gh api` contents GETs; `curl`/`wget` URLs.
3. `ReadTracker.localFileReads`: checkout-relative path, credited to every GitHub remote.
4. `parseGithubFileUrl`: blob/raw and raw.githubusercontent URLs with slash-containing refs.

## Spec Coverage

| Category | Spec IDs | Implemented | Deferred | Gaps |
|----------|----------|-------------|----------|------|
| Scope | ITG-READ-001 to ITG-READ-002 | 2 | 0 | 0 |
| Read tool | ITG-READ-003 to ITG-READ-004 | 2 | 0 | 0 |
| Bash local | ITG-READ-005 to ITG-READ-013 | 9 | 0 | 0 |
| Bash remote | ITG-READ-014 to ITG-READ-017 | 4 | 0 | 0 |
| Gaps | ITG-READ-018 to ITG-READ-020 | 0 | 0 | 3 |
| Accepted edge cases | ITG-READ-024 to ITG-READ-026 | 2 | 1 | 0 |
| Documentation | ITG-READ-023 | 0 | 0 | 1 |
| WebFetch and MCP | ITG-READ-021 to ITG-READ-022 | 2 | 0 | 0 |

**Summary:** 21 of 25 active specs implemented; 4 gaps; 1 deferred (nested reads not tracked, by design).

## Key Findings

1. **Session `GH_REPO` ignored for placeholder reads** — `templateReads` starts with no `GH_REPO` (bash-command.ts:258; track.ts:66), while the gate uses `process.env.GH_REPO` (gate.ts:46) and track.ts:77 says "like gh does". A read can be credited to the wrong repo and satisfy the gate for a template never read (ITG-READ-020).
2. **Reads whose output went elsewhere still count** — redirect to a regular file, `curl -o`, `sed -i` (bash-command.ts:65, 108-110), against README.md:36 "or none of it" (ITG-READ-018, ITG-READ-019). Untested.
3. **Accepted edge cases pinned** — piped reads count (ITG-READ-024); reads inside `bash -c`, `eval`, `$(…)` are not tracked, failing closed (ITG-READ-025 `[D]`); every remote of a checkout is credited (ITG-READ-026).
4. **README verb list is partial** — README.md:36 omits `batcat` and `gawk` (ITG-READ-023).

## Work Required

### Must Fix
1. ITG-READ-020: seed `templateReads` placeholder resolution with the hook process's `GH_REPO`; test.

### Should Fix
2. ITG-READ-018/019: stop counting reads redirected to a file, `curl -o`/`--output`, and `sed -i`; tests.
3. Add tests pinning ITG-READ-024 to ITG-READ-026, and `@spec` annotations.

### Nice to Have
4. ITG-READ-023: add `batcat`/`gawk` to README.md:36.
