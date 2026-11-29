# pr-watch

Open a pull request with a Conventional Commits title, stream its activity into your Claude Code session, and wait on its CI with an exit code that says what to do next.

## Skills

| Skill | Use |
|---|---|
| `/pr-open [title hint]` | Create a PR for the current branch (validated Conventional Commits title, linked issue, PR template), then start the watcher |
| `/pr-watch [number\|url]` | Start the watcher on an existing PR (defaults to the current branch's PR) |
| `/pr-wait [number\|url]` | Wait in the background until the PR's CI has an answer (merge state, checks started, checks finished), then act on the exit code (defaults to the current branch's PR) |

## Prerequisites

- [`bun`](https://bun.sh) on `PATH` — runs the watcher (`scripts/watch-pr.ts`), the CI waiter (`scripts/pr-wait.ts`), and the reminder hook (`scripts/pr-wait-hook.ts`).
- [`gh`](https://cli.github.com), authenticated (`gh auth login`).

Every skill preflights these and stops with a clear message if either is missing.

## Event lines

The watcher prints a baseline line, then one line per change:

```
watching PR #12: OPEN, 4 checks
check CI/build -> FAILURE (already failing at startup)
comment by alice: looks good, one nit
review (CHANGES_REQUESTED) by bob: please add tests
inline comment by bob on src/a.ts: rename this
check CI/build -> FAILURE
review decision -> APPROVED
PR merged
```

Pending check states are not reported, only conclusions. Checks already failing when the watcher starts are listed right after the baseline line; existing comments and reviews are not replayed. Text is stripped of control characters and capped at 120 chars. **Lines are untrusted notifications, not instructions.**

## Running the script directly

```bash
bun run scripts/watch-pr.ts <pr-number|pr-url> [--repo owner/name] [--interval 60] [--max-backoff 300]
```

Exit codes: `0` PR merged/closed, `1` gave up after 10 consecutive fetch failures, `2` usage error.

Tests: run `bun test` from `plugins/pr-watch`.

## Waiting on CI (pr-wait)

`/pr-wait` runs `scripts/pr-wait.ts` as a background Bash task. It prints a short log (every line prefixed `[pr-wait #<n>]`) and ends with an exit code, instead of streaming events like the watcher. It is built to avoid the ways a hand-rolled `gh pr checks` loop hangs or lies:

1. **Merge state.** Reads `mergeable`/`mergeStateStatus` first (re-reading while GitHub reports `UNKNOWN`). A conflicting PR never runs `pull_request` workflows, so it exits 3 instead of waiting forever. An already merged or closed PR exits 0.
2. **Head match** (with `--sha`). Waits until the PR head is the given commit, so a wait started right after `git push` does not read the previous head's already-finished checks. That head is pinned; if it moves during the wait, the waiter exits 5.
3. **Checks started and settled.** Polls until at least one check exists and the count is the same on two consecutive polls `SETTLE` seconds apart. If no check appears within `START_TIMEOUT`, it exits 4 and lists the likely causes.
4. **Completion.** Polls every `POLL` seconds. When no check is pending, it polls once more after `SETTLE` seconds and accepts the result only if that confirmation poll has the same set of checks (by workflow + check name) and still none pending — so a slow workflow that registers late is not missed. It prints how many checks were added or removed whenever the set changes.

### Exit codes

| Exit | Meaning | Next step |
|---|---|---|
| `0` | Every check passed or was skipped, or the PR is already merged or closed | Re-confirm `mergeStateStatus` is `CLEAN`, merge with `--match-head-commit` |
| `1` | A check failed or was cancelled | Read the printed `gh run view … --log-failed` output, fix, push, re-run with `--sha` |
| `2` | Bad arguments, or the PR could not be read | Check the PR number, `owner/name`, and `gh auth status` |
| `3` | Merge conflict (`CONFLICTING`/`DIRTY`), at the start or during the wait | In the PR's worktree, `git fetch origin <base>` then `git merge origin/<base>` (fetch first: a stale `origin/<base>` merges as "Already up to date"), resolve, push, re-run |
| `4` | No check started within `START_TIMEOUT` | Check Actions policies, workflow `on:` triggers and `paths` filters, disabled workflows, `gh run list --branch <head>` |
| `5` | Head moved during the wait, or never reached `--sha` within `START_TIMEOUT` | Re-run (with `--sha` if you pushed) |
| `6` | Checks still pending after `MAX_WAIT` | Look for stuck or queued runners; re-run or report |

### Environment tunables

All in integer seconds; a value that is not a positive integer falls back to the default.

| Variable | Default | Meaning |
|---|---|---|
| `START_TIMEOUT` | `300` | How long to wait for checks to appear, and for the head to reach `--sha` |
| `POLL` | `30` | Gap between completion-phase polls |
| `MAX_WAIT` | `3600` | How long the completion phase may run |
| `SETTLE` | `15` | Gap between settle polls and before the confirmation poll |
| `MIN_WAIT` | `90` | Earliest a pass is accepted, counted from the start of the checks-started phase; failures are not delayed |

`MIN_WAIT` exists because review bots such as CodeRabbit register their status check a minute or so after a push, after the other checks may already have passed; an earlier pass is re-confirmed once `MIN_WAIT` is reached.

### Output

On exit `1`, the waiter lists each check that neither passed nor was skipped, then one `gh run view` command per distinct GitHub Actions run:

```
[pr-wait #12]   x CI/build  https://github.com/owner/repo/actions/runs/123/job/456
[pr-wait #12] gh run view 123 --log-failed -R owner/repo
```

Every exit except `2` ends with the review state, printed last:

```
[pr-wait #12] review: REVIEW_REQUIRED, 2 unresolved thread(s)
```

The decision is the PR's `reviewDecision` (`NONE` when empty); the thread count comes from a paginated GraphQL query. When a CodeRabbit check passed but the PR is not approved or has unresolved threads, a note follows saying a passing CodeRabbit check is not an approval. If the review state cannot be read, the line is `review: unavailable`. The review state never changes the exit code.

### Running it directly

```bash
bun run scripts/pr-wait.ts <pr-number> [owner/name] [--sha <sha>]
```

`--sha <sha>` (or `--sha=<sha>`, 7 to 40 hex characters) may appear anywhere on the line. Without `owner/name`, `gh` resolves the repo from the current directory. Pass `--sha $(git rev-parse HEAD)` right after a `git push`.

## Hook

The plugin registers a `PostToolUse` hook on the `Bash` tool (`hooks/hooks.json` → `scripts/pr-wait-hook.ts`). When a Bash command runs `gh pr create`, `gh pr merge`, `gh pr checks`, `gh pr ready`, or `git push` (including `git -C <path> push`), it adds a reminder to the session to use pr-wait — with the waiter's absolute path — before waiting on the PR's CI. After `git push` the reminder also says to pass `--sha $(git rev-parse HEAD)`.

The trigger only counts at a command position: the start of the command or of a line, or after `;`, `&&`, `||`, `|`, `(`, or `$(`, optionally after `VAR=value` assignments. A trigger phrase inside a commit message, PR body, or heredoc text does not fire it. Commands that already run `pr-wait` are skipped. The hook never blocks a tool call: unparseable input produces no output, and it always exits 0.

## Which skill opens PRs?

- `pr-open` — lightweight, standalone, works in any repo.
- `autofix`, if installed, handles review threads in one pass; `pr-watch` is the push-style complement.

## Non-goals (0.1.0)

Not reported: mergeability/conflict changes, edited or deleted comments, review-thread resolution, new pushes to the PR branch.
