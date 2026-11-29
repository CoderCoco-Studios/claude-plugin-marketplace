# Arrow: hook-runtime

The issue-template-gate hook process: event wiring, dispatch, output shapes, the fail-closed and fail-silent policy, deadlines, the subprocess runner, and session-state storage and pruning.

## Status

**MAPPED** — not yet audited (git SHA `null`). Specs describe the code as it stands, plus two `[ ]` specs: the `PreToolUse` matcher widened to every tool (ITG-HOOK-030) and an override confirmation (ITG-HOOK-032). No `@spec` annotations yet.

## References

### HLD
- docs/high-level-design.md
- docs/intent/issue-template-gate/issue-template-gate-design.md (sub-HLD: threat model, fail-closed policy, hook protocol)

### LLD
- docs/intent/issue-template-gate/hook-runtime/hook-runtime-design.md

### EARS
- docs/intent/issue-template-gate/hook-runtime/hook-runtime-specs.md (30 specs: 28 `[x]`, 2 `[ ]`, 0 `[D]`; ITG-HOOK-001 and ITG-HOOK-010 retired)

### Tests
- plugins/issue-template-gate/tests/hooks.test.ts:118-145 (output shapes, crash and torn-JSON denies, silent events)
- plugins/issue-template-gate/tests/state-guard.test.ts:89-102, 118-133 (crash matrix)
- plugins/issue-template-gate/tests/review-fixes.test.ts:88-102 (gate deadline, subprocess timeout), 139-147 (malformed state lines)
- plugins/issue-template-gate/tests/session-store.test.ts:18-44 (state dir, round-trip, sanitising, prune)
- plugins/issue-template-gate/tests/helpers.ts, tests/hook-harness.ts (fakes and builders)

### Code
- plugins/issue-template-gate/hooks/hooks.json
- plugins/issue-template-gate/src/main.ts
- plugins/issue-template-gate/src/lib/run.ts
- plugins/issue-template-gate/src/lib/session-store.ts:1-114 (storage half; override, read, and cache methods belong to gate, read-tracking, discovery)

## Architecture

**Purpose:** Run one hook event per `bun` process, apply the plugin's error policy, and persist session state.

**Key Components:**
1. `hooks.json`: `PreToolUse` (Bash, write tools, GitHub MCP creates; 30 s), `PostToolUse` (Read, Bash, WebFetch, MCP `get_file_contents`; 30 s), `UserPromptSubmit` (all; 10 s).
2. `HookApp.handle`: guard, then detection, then gate under a 20 s deadline on `PreToolUse`; prune then track or record override elsewhere; crash matrix driven by raw-text prefilters.
3. `runWithTimeout`: 10 s per `gh`/`git` call, prompts disabled, codes 124/127 for timeout/spawn failure.
4. `SessionStore` storage: `${CLAUDE_PLUGIN_DATA}/sessions/<id>.jsonl` (tmpdir fallback), append-only, validated load, 7-day prune.

## Spec Coverage

| Category | Spec IDs | Implemented | Deferred | Gaps |
|----------|----------|-------------|----------|------|
| Event wiring | ITG-HOOK-002 to ITG-HOOK-004, ITG-HOOK-030 | 3 | 0 | 1 |
| Output | ITG-HOOK-005 to ITG-HOOK-009, ITG-HOOK-031, ITG-HOOK-032 | 6 | 0 | 1 |
| PreToolUse ordering | ITG-HOOK-011 to ITG-HOOK-013 | 3 | 0 | 0 |
| PreToolUse error policy | ITG-HOOK-014 to ITG-HOOK-018 | 5 | 0 | 0 |
| Deadlines and subprocesses | ITG-HOOK-019 to ITG-HOOK-022 | 4 | 0 | 0 |
| Fail silent | ITG-HOOK-023 | 1 | 0 | 0 |
| Session-state storage | ITG-HOOK-024 to ITG-HOOK-029 | 6 | 0 | 0 |

**Summary:** 28 of 30 active specs implemented; 2 gaps (ITG-HOOK-030, ITG-HOOK-032).

## Key Findings

1. **`PreToolUse` matcher is a fixed tool list** (hooks.json:5), so a write-capable MCP tool never reaches the state guard. ITG-HOOK-030 widens it to every tool; the guard rule for those tools is ITG-GUARD-019 (state-guard). `Read`/`Grep`/`Glob` then reach the guard and pass by design (ITG-GUARD-016 `[D]`).
2. **No confirmation on override.** `UserPromptSubmit` prints nothing (main.ts:101, 105), so the user cannot tell an override was recorded (ITG-HOOK-032).
3. **`AppOptions.env` does not reach detection.** `IssueGate.detect` reads `process.env.GH_REPO` directly (gate.ts:46); `fromEnv` passes no env (main.ts:40-41). The injected environment covers only the guard.
4. **Deadline does not cancel subprocesses** (main.ts:28-34); `process.exit(0)` (main.ts:123) ends bun.
5. **Prune runs on unknown event names** (main.ts:96-97). Harmless.

## Work Required

### Must Fix
1. ITG-HOOK-030: change the `PreToolUse` matcher in hooks.json to match every tool, together with ITG-GUARD-019; test that an unrelated tool passes with no output and no subprocess.

### Should Fix
2. ITG-HOOK-032: print a confirmation when `UserPromptSubmit` records an override; settle the output shape (design Open Question 6).
3. Decide whether `AppOptions.env` should feed `IssueGate.detect` (testability of session `GH_REPO`).
4. Add `@spec` annotations to `main.ts`, `run.ts`, `session-store.ts`, and the tests listed above.

### Nice to Have
5. Kill in-flight subprocesses when the deadline fires.
