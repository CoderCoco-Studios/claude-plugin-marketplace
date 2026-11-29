# Arrow: pr-wait

The `/pr-wait` skill, the CI waiter `pr-wait.ts`, and the PostToolUse reminder hook `pr-wait-hook.ts`: wait once on a PR's CI (merge state, optional head match, checks started and settled, completion) and exit with a code 0-6 that tells Claude what to do next, plus the PR's review state.

## Status

**MAPPED** — not yet audited (git SHA `null`). All 64 specs `[x]`. Every CI waiter and hook spec (010..086) is cited by a test; the skill (001..008) and README (090) specs are prose, checked by review. `bun test` in `plugins/pr-watch`: 67 pass, 0 fail.

## References

### HLD
- docs/high-level-design.md
- docs/intent/pr-watch/pr-watch-design.md (sub-HLD: shared prerequisites, repo resolution, github.com only)

### LLD
- docs/intent/pr-watch/pr-wait/pr-wait-design.md

### EARS
- docs/intent/pr-watch/pr-wait/pr-wait-specs.md

### Tests
- plugins/pr-watch/scripts/pr-wait.test.ts
- plugins/pr-watch/scripts/pr-wait-hook.test.ts

### Code
- plugins/pr-watch/skills/pr-wait/SKILL.md
- plugins/pr-watch/scripts/pr-wait.ts
- plugins/pr-watch/scripts/pr-wait-hook.ts
- plugins/pr-watch/hooks/hooks.json
- plugins/pr-watch/README.md (PRW-WAIT-090)

## Architecture

**Purpose:** Give a session one reliable answer about a PR's CI without hand-rolled wait loops, and surface review state that a green status check hides.

**Key Components:**
1. `/pr-wait` skill: preflight, PR and repo resolution, background launch, exit-code table, standing rules.
2. Pure helpers in `pr-wait.ts`: argument parsing, check identity and settle comparison, outcome, failure-detail and review lines.
3. `run(opts, deps)` in `pr-wait.ts`: the four phases over injected `gh`, `sleep`, `now`, and `log`; `main()` wires real I/O.
4. `pr-wait-hook.ts`: command-position trigger match and the reminder message.

## Spec Coverage

| Category | Spec IDs |
|----------|----------|
| Skill | PRW-WAIT-001 to 008 |
| CLI | PRW-WAIT-010 to 016 |
| Merge state | PRW-WAIT-020 to 024 |
| Head match | PRW-WAIT-030 to 033 |
| Checks started | PRW-WAIT-040 to 046 |
| Completion | PRW-WAIT-050 to 064, 067 to 069 |
| Failure detail | PRW-WAIT-065, 066 |
| Review state | PRW-WAIT-070 to 074 |
| Reminder hook | PRW-WAIT-080 to 086 |
| Plugin docs | PRW-WAIT-090 |

## Key Findings

None yet.

## Work Required

None.
