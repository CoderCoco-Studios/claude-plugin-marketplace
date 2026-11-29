# Arrow: pr-open

The `/pr-open` skill: opens a PR for the current branch with a validated Conventional Commits title, a linked issue, and the repo's PR template, then starts the PR watcher under Monitor.

## Status

**MAPPED** — not yet audited (git SHA `null`). Specs describe what the skill instructs today. Eight known gaps recorded as `[ ]` specs. The skill is Markdown instructions, so there are no tests and no `@spec` annotation sites beyond the skill file.

## References

### HLD
- docs/high-level-design.md
- docs/intent/pr-watch/pr-watch-design.md (sub-HLD: shared prerequisites, Monitor delivery, untrusted lines, repo resolution)

### LLD
- docs/intent/pr-watch/pr-open/pr-open-design.md

### EARS
- docs/intent/pr-watch/pr-open/pr-open-specs.md (29 specs: 21 `[x]`, 8 `[ ]`, 0 `[D]`)

### Tests
- none (skill instructions only)

### Code
- plugins/pr-watch/skills/pr-open/SKILL.md

## Architecture

**Purpose:** Turn "open a PR for this branch and keep an eye on it" into one command that picks the right base, links the issue, enforces the title convention, and hands off to the watcher.

**Key Components:**
1. Steps 1-4 (SKILL.md:10-45): preflight, base branch from `gh repo view` or the previous `gh stack` layer, branch context and push, linked-issue scan.
2. Steps 5-6 (SKILL.md:47-65): title derivation, regex and length gate, user confirmation, PR template or fallback body, `gh pr create`.
3. Steps 7-8 (SKILL.md:67-81): Monitor launch of `watch-pr.ts` with `--repo`, untrusted-lines rule, reply with the URL.

## Spec Coverage

| Category | Spec IDs | Implemented | Deferred | Gaps |
|----------|----------|-------------|----------|------|
| Preflight | PRW-OPEN-001 to PRW-OPEN-002 | 2 | 0 | 0 |
| Base and context | PRW-OPEN-003 to PRW-OPEN-008, 027, 028 | 6 | 0 | 2 |
| Issue and title | PRW-OPEN-009 to PRW-OPEN-015, 025, 026 | 6 | 0 | 3 |
| Creation and hand-off | PRW-OPEN-016 to PRW-OPEN-022, 024, 029 | 7 | 0 | 2 |
| Metadata | PRW-OPEN-023 | 0 | 0 | 1 |

**Summary:** 21 of 29 active specs implemented; 8 gaps; 0 deferred.

## Key Findings

1. **Watcher repo comes from `gh repo view`.** SKILL.md:24, 27, 72 pass `nameWithOwner`; the shared rule (sub-HLD shared rule 4) is to parse `owner/name` from the PR URL, which SKILL.md:65 already captures (PRW-OPEN-024).
2. **Title regex too strict.** SKILL.md:49, 53 reject the `!` breaking-change marker and the `revert` type (PRW-OPEN-014).
3. **Issue detection edges.** SKILL.md:42 treats a squash-merge `(#N)` suffix as an issue (PRW-OPEN-025) and has no rule for conflicting numbers between branch name and log (PRW-OPEN-026).
4. **Remote base handling.** Step 3 compares against `origin/<base>` without `git fetch origin <base>` (PRW-OPEN-028) and has no stop for a stack base missing on the remote (PRW-OPEN-027) (SKILL.md:27, 33-34).
5. **Body file unspecified.** SKILL.md:62 shows `--body-file <file>` with no temp-file or cleanup rule (PRW-OPEN-029).
6. **Skill listing shows no description** for `pr-watch:pr-open` although SKILL.md:3 has one (PRW-OPEN-023). Cause unknown.

## Work Required

### Must Fix
1. Step 7: parse `owner/name` from the `gh pr create` URL (PRW-OPEN-024).

### Should Fix
2. Step 3: `git fetch origin <base>` first; stop when `origin/<base>` is missing for a stack base (PRW-OPEN-027, 028).
3. Step 4: ignore trailing `(#N)` squash suffixes; ask when branch and log disagree (PRW-OPEN-025, 026).
4. Step 5: allow `!` and `revert` in the title regex (PRW-OPEN-014).
5. Step 6: write the body to a temp file and delete it after creation (PRW-OPEN-029).
6. Find why the skill listing drops the description (PRW-OPEN-023).
