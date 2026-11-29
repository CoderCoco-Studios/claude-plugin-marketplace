# Arrow: gate

The issue gate's decision (pass, allow with context, deny), its deny texts and override hint, the user override from prompt phrase to atomic claim, and the `/file-issue` skill.

## Status

**MAPPED** — not yet audited (git SHA `null`). Specs describe the code as it stands, plus one `[ ]` spec: generic overrides expire after 30 minutes (ITG-GATE-029). `@spec` annotations cover the override listener, the override hint, and their tests (override-phrase.test.ts); the rest of the segment is unannotated.

## References

### HLD
- docs/high-level-design.md
- docs/intent/issue-template-gate/issue-template-gate-design.md (override philosophy, threat model)

### LLD
- docs/intent/issue-template-gate/gate/gate-design.md

### EARS
- docs/intent/issue-template-gate/gate/gate-specs.md (28 specs: 27 `[x]`, 1 `[ ]`, 0 `[D]`; ITG-GATE-014, ITG-GATE-015, and ITG-GATE-024 retired)

### Tests
- plugins/issue-template-gate/tests/hooks.test.ts:21-42, 57-116 (deny listing and hint, context on full reads, template-less, missing repo, discovery failure, unknown repo, one-use and repo-scoped override, fork reads)
- plugins/issue-template-gate/tests/override-phrase.test.ts (whole-line phrase, repo scoping, pasted denies, decorated lines, first line only, hint text)
- plugins/issue-template-gate/tests/review-fixes.test.ts:55-86, 106-111 (per-create cwd, partial-deny keeps override, atomic claim, whole-word phrase)
- plugins/issue-template-gate/tests/session-store.test.ts:46-72 (matching, consumption)
- plugins/issue-template-gate/tests/state-guard.test.ts:112-116 (gate denies keep the hint)
- plugins/issue-template-gate/tests/templates.test.ts:26-30 (hint wording)
- plugins/issue-template-gate/tests/graphql-gate.test.ts:45-52 (unresolvable `repositoryId` deny)

### Code
- plugins/issue-template-gate/src/gate.ts:24-39, 55-77, 88-164
- plugins/issue-template-gate/src/override.ts
- plugins/issue-template-gate/src/lib/session-store.ts:116-169
- plugins/issue-template-gate/src/lib/templates.ts:51-64
- plugins/issue-template-gate/skills/file-issue/SKILL.md

## Architecture

**Purpose:** Decide each gated create against discovered templates and recorded reads, and let only the user skip the check once.

**Key Components:**
1. `IssueGate.decide` / `decideRepo` / `decideUnknownRepo`: per-create decision in order; first deny wins; read commands in the deny.
2. `deny()` + `overrideHint()`: one path for every gate deny, so the hint is always present.
3. `OverrideListener`: first prompt line that is, trimmed, only the phrase (case-insensitive, optional `owner/repo`) → one `override` event.
4. `SessionStore.matchOverride` / `claimOverride`: repo-scoped before generic, reserve per create, exclusive-create claim after the whole call clears.
5. `/file-issue`: find, read, pick, fill.

## Spec Coverage

| Category | Spec IDs | Implemented | Deferred | Gaps |
|----------|----------|-------------|----------|------|
| Decision | ITG-GATE-001 to ITG-GATE-010 | 10 | 0 | 0 |
| Override hint | ITG-GATE-011 to ITG-GATE-012, ITG-GATE-031 | 3 | 0 | 0 |
| Override recording | ITG-GATE-013, ITG-GATE-016, ITG-GATE-027, ITG-GATE-028, ITG-GATE-030 | 5 | 0 | 0 |
| Override use | ITG-GATE-017 to ITG-GATE-023, ITG-GATE-029 | 7 | 0 | 1 |
| /file-issue skill | ITG-GATE-025 to ITG-GATE-026 | 2 | 0 | 0 |

**Summary:** 27 of 28 active specs implemented; 1 gap (ITG-GATE-029).

## Key Findings

1. **Whole-line override phrase** — only a trimmed line holding just the phrase counts (override.ts:9-22); the hint keeps the phrase inline (templates.ts:60-61) and the guard text omits it (state-guard.ts:22-33), so a pasted deny records nothing. The README example lines (README.md:65-66) still qualify when pasted, by choice (gate-design Decisions).
2. **Overrides never expire within a session** (session-store.ts:133-148). ITG-GATE-029 expires generic overrides after 30 minutes; repo-scoped expiry is an open question.
3. **One override per create** — two creates in one call need two overrides (gate.ts:89-91).
4. **Override before discovery** — clears even a repo that would fail discovery, with no `gh` call (gate.ts:127-128).
5. **Dead code** — `SessionStore.takeOverride` (session-store.ts:165-169), used only by its own test.

## Work Required

### Should Fix
1. ITG-GATE-029: skip generic overrides older than 30 minutes in `matchOverride`; test with an injected clock.
2. Decide whether repo-scoped overrides expire (design Open Question 2).
3. Remove `SessionStore.takeOverride` and its test.
4. Add `@spec` annotations to the rest of the segment.
