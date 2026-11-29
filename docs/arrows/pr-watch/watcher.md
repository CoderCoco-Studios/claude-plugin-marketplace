# Arrow: watcher

The `/pr-watch` skill and the PR watcher `watch-pr.ts`: resolve a PR, poll it through `gh`, and print one sanitized line per new comment, review, concluded check, review-decision change, or merge/close, under the Monitor tool.

## Status

**MAPPED** — not yet audited (git SHA `null`). Specs describe the skill and script as they stand plus decided changes. 25 specs are `[ ]` gaps; eight non-goals are `[D]` specs. No `@spec` annotations yet. `bun test` in `plugins/pr-watch`: 10 pass, 0 fail.

## References

### HLD
- docs/high-level-design.md
- docs/intent/pr-watch/pr-watch-design.md (sub-HLD: shared prerequisites, Monitor delivery, untrusted lines, repo resolution)

### LLD
- docs/intent/pr-watch/watcher/watcher-design.md

### EARS
- docs/intent/pr-watch/watcher/watcher-specs.md (74 specs: 41 `[x]`, 25 `[ ]`, 8 `[D]`)

### Tests
- plugins/pr-watch/scripts/watch-pr.test.ts

### Code
- plugins/pr-watch/skills/pr-watch/SKILL.md
- plugins/pr-watch/scripts/watch-pr.ts
- plugins/pr-watch/README.md (PRW-WATCH-050..054, 072)

## Architecture

**Purpose:** Push PR activity into a Claude Code session without Claude polling, and keep user-written text from acting as instructions.

**Key Components:**
1. `/pr-watch` skill (SKILL.md:10-61): preflight, PR resolution with the base-repo rule, Monitor launch, line-triage table, untrusted-lines rule.
2. Pure helpers in `watch-pr.ts`: `parseArgs` (244-288), `buildSnapshot` (100-143), `startupFailures` (157-161), `diffSnapshots` (170-195), `snippet` (43-50), `failureAction` (210-214), `isDone` (220).
3. Impure shell: `gh` (296-306), `fetchSnapshot` (314-326), `main` loop with backoff and exit codes 0/1/2 (332-375).

## Spec Coverage

| Category | Spec IDs | Implemented | Deferred | Gaps |
|----------|----------|-------------|----------|------|
| Skill | PRW-WATCH-001 to PRW-WATCH-011, 074 | 11 | 0 | 1 |
| CLI | PRW-WATCH-012 to PRW-WATCH-017, 073 | 5 | 0 | 2 |
| Polling and startup | PRW-WATCH-018 to PRW-WATCH-022 | 5 | 0 | 0 |
| Change output | PRW-WATCH-023 to PRW-WATCH-035, 061 to 063 | 13 | 0 | 3 |
| Sanitizing | PRW-WATCH-036, 037, 065, 066 | 2 | 0 | 2 |
| Fetch failures | PRW-WATCH-038 to PRW-WATCH-041, 055 to 057 | 5 | 0 | 2 |
| Known gaps | PRW-WATCH-042 to PRW-WATCH-044, 064 | 0 | 0 | 4 |
| Tests | PRW-WATCH-067 to PRW-WATCH-071 | 0 | 0 | 5 |
| Non-goals | PRW-WATCH-045 to PRW-WATCH-049, 058 to 060 | 0 | 8 | 0 |
| Plugin README | PRW-WATCH-050 to PRW-WATCH-054, 072 | 0 | 0 | 6 |

**Summary:** 41 of 66 active specs implemented; 25 gaps; 8 deferred. Tests pin the pure helpers only (PRW-WATCH-012..016, 021, 023, 025..029, 031..034, 036 partly, 037, 038 partly, 039). The skill (001..011), `main` behaviour (019, 020, 022, 035, 040, 041), fetch (018), review lines (024), pending suppression (030), the `PR closed` line, and zero-width/bidi stripping are untested.

## Key Findings

1. **Terminal PR at first poll prints no terminal line.** watch-pr.ts:353-362 prints the baseline then exits 0; the skill table promises `PR merged`/`PR closed` (SKILL.md:52) (PRW-WATCH-042).
2. **Terminal wording reads `mergedAt`, termination reads `state`.** watch-pr.ts:191 vs 220 (PRW-WATCH-033).
3. **Skill table drift.** StatusContext labels are bare (watch-pr.ts:118 vs SKILL.md:48, 50; PRW-WATCH-043); review-decision values read as a closed list (SKILL.md:51; PRW-WATCH-064); `--max-backoff` called a cap with no mention of the `--interval` floor (SKILL.md:39, watch-pr.ts:12; PRW-WATCH-056).
4. **Bare-number argument path is under-specified.** SKILL.md:24 shows only argument-less `gh pr view` (PRW-WATCH-044).
5. **Failure-report comment overstates.** watch-pr.ts:205 says "every one from GIVE_UP_AFTER on"; the process exits at the 10th (PRW-WATCH-057). `''` in PENDING (146) is unreachable given the fallback at 117.
6. **Identity collisions.** Missing `id` keys collapse to `c:undefined` (124); sanitized workflow and check names in check keys can collide (105-106) (PRW-WATCH-061, 062).
7. **Snippet hygiene.** Literal invisible characters in the regex (46); code-unit slicing can split a surrogate pair (49) (PRW-WATCH-065, 066).
8. **README drift.** README.md:49 labels non-goals `(0.1.0)`; README.md:14 claims pr-watch is the first Bun dependency; README.md:44-47 lists `autofix` under "Which skill opens PRs?"; README.md:34 omits zero-width/bidi stripping; no Install section; test command is `cd scripts && bun test` (PRW-WATCH-050..054, 072).
9. **Non-github.com URLs accepted.** The URL pattern accepts any host (watch-pr.ts:235) and the skill does not check the host; both should reject any host other than `github.com`/`www.github.com`, case-insensitive (PRW-WATCH-012, 073, 074).

## Work Required

### Must Fix
1. Print the terminal line when the PR is terminal at the first poll (PRW-WATCH-042); take the line's wording from `state` (PRW-WATCH-033).
2. Reject non-github.com PR URLs in the watcher (exit 2) and in the skill (PRW-WATCH-012, 073, 074).

### Should Fix
3. Skill text: bare StatusContext labels (043), review decisions as examples (064), `--interval` floor (056, also the usage header), the `gh pr view <n>` form (044).
4. Fix identity collisions: raw-content fallback key for id-less items, raw workflow and check names in keys (PRW-WATCH-061, 062).
5. Add tests for `main`, the retry delay, `isDone`, `fetchSnapshot`, and `PR closed` (PRW-WATCH-067..071); also review lines, pending suppression, and zero-width/bidi stripping.
6. Bring the README in line with PRW-WATCH-050..054 and 072.
7. Add `@spec` annotations to `watch-pr.ts` and `watch-pr.test.ts`.

### Nice to Have
8. Correct the `failureAction` doc comment (PRW-WATCH-057); drop the dead `''` PENDING entry.
9. Escape the invisible characters in the snippet regex; slice by code point (PRW-WATCH-065, 066).
