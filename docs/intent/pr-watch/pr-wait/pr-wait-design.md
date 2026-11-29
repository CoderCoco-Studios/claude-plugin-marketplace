---
parent: pr-watch
prefix: PRW-WAIT
---

# pr-wait

## Context and Design Philosophy

A session that has opened or pushed to a pull request usually needs one answer before it continues: did CI pass, and may the PR merge? Waiting for that answer with a hand-rolled `gh pr checks` loop fails in ways that look like success or like a hang:

- A PR that conflicts with its base never runs `pull_request` workflows, so a loop over its checks waits forever.
- A workflow can fail to start at all (Actions policy, `paths` filter, disabled workflow, a push GitHub has not picked up), so the loop sees zero checks and either hangs or reports "nothing pending".
- Checks register one by one. Fast checks can finish before a slow workflow appears, so "no check pending" can be read while a check is still about to start.
- Right after `git push`, the PR's head can still be the previous commit, whose checks already passed.
- A green status check is not a review approval: a review bot can report a passing status while its review threads stay unresolved.

`pr-wait` is a blocking waiter, the sibling of the streaming [watcher](../watcher/watcher-design.md). It runs once as a background Bash task, prints a short log, and ends with an exit code that tells Claude what to do next. A PostToolUse hook reminds Claude to use it after the commands that usually precede a wait.

## Skill flow (skills/pr-wait/SKILL.md)

1. **Preflight**: `command -v bun` and `gh auth status`, the same checks as the plugin's other skills (sub-HLD shared rule 1).
2. **Resolve the PR**: take the PR number from the argument or from `gh pr view --json number,url,state` for the current branch, and parse `owner/name` from the PR URL (sub-HLD shared rule 4).
3. **Launch**: run `bun run "${CLAUDE_PLUGIN_ROOT}/scripts/pr-wait.ts" <n> <owner/name>` with the Bash tool's `run_in_background: true`. After a `git push`, add `--sha $(git rev-parse HEAD)`.
4. **Act on the exit code** using the table in the skill (merge, read logs, merge the base in, diagnose triggers, re-run, or report).
5. **Report review state**: relay the `review:` line, and never treat a passing review-bot status check as an approval.

The skill also carries the standing rules: never hand-roll a `gh pr checks` wait loop; after merging a PR, re-run pr-wait for other open PRs that touch the same files; tell delegated subagents to use pr-wait.

## Waiter (scripts/pr-wait.ts)

### CLI

`bun run pr-wait.ts <pr-number> [owner/name] [--sha <sha>]`. The PR number is digits only. `owner/name` is optional; without it, gh resolves the repo from the current directory, and the waiter then learns `owner/name` from the PR URL for the commands it prints. `--sha <sha>` or `--sha=<sha>`, anywhere on the line, takes 7 to 40 hex characters. Environment tunables, all in seconds: `START_TIMEOUT` (300), `POLL` (30), `MAX_WAIT` (3600), `SETTLE` (15, the gap between the confirmation polls described below), and `MIN_WAIT` (90, the earliest a pass is accepted).

### Phases

1. **Merge state.** Read `state,mergeable,mergeStateStatus,headRefOid,url`. `UNKNOWN` means GitHub is still computing, so the PR is read up to 6 times in total, 5 s apart; a failed read exits 2. A `MERGED` or `CLOSED` PR ends the wait with exit 0. `CONFLICTING` or `DIRTY` ends it with exit 3, because CI will not run.
2. **Head match** (only with `--sha`). Compare the head from the merge-state read with the SHA, then re-read only `headRefOid` every `SETTLE` seconds until it starts with the SHA, for at most `START_TIMEOUT`. On timeout, exit 5: the push has not reached GitHub, or someone else pushed. Without `--sha`, the head from the merge-state read is used. Either way, that head is pinned for the rest of the wait.
3. **Checks started and settled.** Poll `gh pr checks` immediately, then every `SETTLE` seconds. The phase ends when a poll returns at least one check and the same number of checks as the previous successful poll. At `START_TIMEOUT`, the waiter exits 4 if the latest successful poll found no checks, and otherwise moves on to completion unsettled, where growth is still caught.
4. **Completion.** Poll immediately, then every `POLL` seconds. Each poll checks, in order: PR merged or closed (exit 0), head moved off the pinned head (exit 5), `DIRTY` or `CONFLICTING` (exit 3), then the checks. A poll with zero checks or a failed checks read counts as still pending; a failed PR read skips that poll's checks entirely, so a moved head can never be missed. When at least one check exists and none is pending, the waiter makes one more full poll (PR, then checks) after `SETTLE` seconds and accepts the result only if that confirmation also has no pending check and the same multiset of checks. A rejected confirmation becomes the next poll. Whenever the set of checks changes, the waiter prints how many were added and removed. An accepted result exits 0 when every check passed or was skipped, else 1, judged on the confirmation poll's buckets. A pass is never accepted before `MIN_WAIT` seconds (default 90) after the checks phase began, because some checks register a minute or more after a push (review bots such as CodeRabbit post their status about 40-70 s after a push); an early all-pass confirmation is re-confirmed once `MIN_WAIT` is reached. A failure needs no floor: a check registering later cannot turn it into a pass. When a poll, including a carried one, would start after `MAX_WAIT` seconds in this phase, exit 6 instead; only a confirmation scheduled before the deadline is still made, so a check set that keeps changing cannot extend the wait.

A check's identity is its workflow name plus its check name, because workflows commonly reuse job names. Its printed label is `<workflow>/<name>`, or `<name>` when the workflow is empty.

### Exit report

Every exit after the PR was read (all but exit 2) ends with a review-state line, printed last: `review: <reviewDecision or NONE>, <n> unresolved thread(s)`. The unresolved count comes from a paginated GraphQL query over the PR's `reviewThreads { isResolved }`. When a check whose name contains `coderabbit` (case-insensitive) passed but the decision is not `APPROVED` or a thread is unresolved, a note after it says a passing CodeRabbit check is not an approval. If either query fails, the line reads `review: unavailable` and no note is printed. The review state never changes the exit code; merging on an unresolved review is the caller's decision.

Exit 1 also lists, before the review line, each check that neither passed nor was skipped as `  x <label>  <link>`. When a link points at a GitHub Actions run (`/actions/runs/<id>`), the waiter prints one `gh run view <id> --log-failed -R <owner/name>` line per distinct run.

### Exit codes

| Exit | Meaning |
|---|---|
| 0 | Every check passed or was skipped, or the PR is already merged or closed |
| 1 | A check failed or was cancelled |
| 2 | Bad arguments, or the PR could not be read |
| 3 | Merge conflict (`CONFLICTING`/`DIRTY`), at the start or during the wait |
| 4 | No check started within `START_TIMEOUT` |
| 5 | Head moved during the wait, or never reached `--sha` within `START_TIMEOUT` |
| 6 | Checks still pending after `MAX_WAIT` |

### Structure

The pure decisions (argument parsing, settle comparison, outcome of a check list, failure-detail lines, review line) are exported helpers. `run(opts, deps)` drives the phases with injected `gh`, `sleep`, `now`, and `log` functions and returns the exit code; `main()` wires the real ones and calls `process.exit`. Tests drive `run` with a scripted `gh` and a fake clock, so no test touches the network or sleeps.

`gh pr checks` exits non-zero both when checks are pending (8) and when none are reported (1, "no checks reported"). The waiter reads its JSON stdout whenever stdout parses, treats "no checks reported" as an empty list, and treats any other failure as a missed poll.

## Reminder hook (scripts/pr-wait-hook.ts)

Registered in `hooks/hooks.json` as a `PostToolUse` hook on `Bash`. It reads the hook JSON from stdin and, when `tool_input.command` runs `gh pr create`, `gh pr merge`, `gh pr checks`, `gh pr ready`, or `git push` at a command position (start of the command or a line, or after `;`, `&&`, `||`, `|`, `(`, or `$(`, optionally after `VAR=value` assignments), ignoring separators inside quoted text and heredoc bodies and does not already run `pr-wait`, prints `additionalContext` telling Claude to use pr-wait before waiting on CI, with the waiter's absolute path. After `git push` the message adds the `--sha $(git rev-parse HEAD)` hint, keeping the `-C <path>` of a `git -C <path> push` so the SHA comes from the pushed worktree. Any input it cannot parse produces no output and exit 0, so the hook never interferes with a tool call.

## Decisions & Alternatives

| Decision | Chosen | Alternatives Considered | Rationale |
|----------|--------|------------------------|-----------|
| Delivery | Background Bash task that exits with a code | Run under the Monitor tool like the watcher | The caller needs one answer and a branch on it, not a stream; the exit code is that answer. |
| Settle rule | Two consecutive equal check counts before completion; a confirmation poll with the same check set before accepting "none pending" | Fixed grace delay after the first check; trust the first poll | Checks register over several seconds and a fixed delay is either too short for slow workflows or wasteful for fast ones; an equal count across `SETTLE` seconds is direct evidence the set has stopped growing. |
| Unsettled checks at `START_TIMEOUT` | Continue to completion when at least one check exists | Exit 4; wait without bound | Checks still registering are evidence CI started; completion re-checks the set on every poll, so nothing is lost, and the wait stays bounded. |
| Late-registering checks | `MIN_WAIT` floor (90 s from the start of the checks phase) before a pass is accepted | Longer `SETTLE`; wait for every check seen on the previous head; document only | Review bots register their status up to about a minute after a push, after the settle and confirmation polls would have accepted a pass. A floor on passes only is one tunable, costs nothing when CI is slower than the floor, and never delays a failure. Expecting the previous head's checks misses a PR's first push and needs another API read. |
| Confirmation gap | `SETTLE` (15 s), separate from `POLL` | Reuse `POLL` | Keeps the added latency of the confirmation poll short when `POLL` is long. |
| Stale head | Opt-in `--sha`, pinned before checks are read | Always compare with local `HEAD`; sleep after push | The waiter may run outside the PR's worktree, so local `HEAD` is not reliable; the caller who just pushed knows the SHA. |
| `--sha` timeout exit | 5 (head mismatch) | 4 (no checks); a new code | The remedy is the same as for a moved head (re-run once the right commit is the head), and the 0-6 contract stays unchanged. |
| Review state | Reported, never affects the exit code | Fail or block on unresolved threads | CI status and review approval are separate gates; the caller decides whether a PR may merge with open threads. |
| `owner/name` for printed commands | Parsed from the PR URL | `gh repo view` | In a fork clone `gh repo view` can name the fork (sub-HLD shared rule 4). |
| Check identity | Workflow name + check name | Check name only | Workflows commonly reuse job names such as `build`. |
| Runtime | Bun/TypeScript with injected I/O | Keep the bash script | Matches the plugin's other code and makes every exit path unit-testable without network or real sleeps. |
| Hook trigger match | Trigger words at a command position only | Substring match anywhere in the command | A substring match fires on commit messages, PR bodies, and heredocs that merely mention `gh pr create`, which trains Claude to ignore the reminder. |
| Hook runtime | Bun/TypeScript script | Bash with `jq` | No `jq` dependency, testable with `bun:test`, same runtime as the waiter. |

## Open Questions & Future Decisions

None open.

## References

- Skill: `plugins/pr-watch/skills/pr-wait/SKILL.md`
- Code: `plugins/pr-watch/scripts/pr-wait.ts`, `plugins/pr-watch/scripts/pr-wait-hook.ts`, `plugins/pr-watch/hooks/hooks.json`
- Tests: `plugins/pr-watch/scripts/pr-wait.test.ts`, `plugins/pr-watch/scripts/pr-wait-hook.test.ts`
- Specs: [pr-wait-specs.md](pr-wait-specs.md)
- Parent: [../pr-watch-design.md](../pr-watch-design.md)
- Siblings: [../watcher/watcher-design.md](../watcher/watcher-design.md), [../pr-open/pr-open-design.md](../pr-open/pr-open-design.md)
- External: GitHub CLI (`gh pr view --json`, `gh pr checks --json`, `gh api graphql --paginate`, `gh run view --log-failed`), Claude Code PostToolUse hooks, Bun
