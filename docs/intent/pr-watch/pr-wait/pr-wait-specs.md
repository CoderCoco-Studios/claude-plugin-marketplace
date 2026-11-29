# pr-wait Specs

Specs for the `/pr-wait` skill (`plugins/pr-watch/skills/pr-wait/SKILL.md`), the CI waiter `plugins/pr-watch/scripts/pr-wait.ts`, and the reminder hook `plugins/pr-watch/scripts/pr-wait-hook.ts` registered in `plugins/pr-watch/hooks/hooks.json`. Tested by `plugins/pr-watch/scripts/pr-wait.test.ts` and `plugins/pr-watch/scripts/pr-wait-hook.test.ts`. Design: [pr-wait-design.md](pr-wait-design.md).

## /pr-wait skill

- [x] **PRW-WAIT-001**: When the `/pr-wait` skill runs, it shall first check that `bun` is on `PATH` and that `gh auth status` succeeds, and if either fails, stop and tell the user exactly what to fix.
- [x] **PRW-WAIT-002**: The `/pr-wait` skill shall wait on the PR given as its argument, or, when no argument is given, the PR for the current branch as reported by `gh pr view --json number,url,state`.
- [x] **PRW-WAIT-003**: The `/pr-wait` skill shall pass the CI waiter the `owner/name` parsed from the PR's URL, and shall not take it from `gh repo view`.
- [x] **PRW-WAIT-004**: The `/pr-wait` skill shall run `bun run "${CLAUDE_PLUGIN_ROOT}/scripts/pr-wait.ts" <pr-number> <owner/name>` through the Bash tool with `run_in_background: true`.
- [x] **PRW-WAIT-005**: When the `/pr-wait` skill is used right after a `git push` to the PR's branch, it shall add `--sha $(git rev-parse HEAD)` to the CI waiter command.
- [x] **PRW-WAIT-006**: The `/pr-wait` skill shall give, for each CI waiter exit code 0 to 6, the meaning and the next action.
- [x] **PRW-WAIT-007**: The `/pr-wait` skill shall tell Claude to relay the CI waiter's `review:` line to the user and not to treat a passing review-bot status check as a review approval.
- [x] **PRW-WAIT-008**: The `/pr-wait` skill shall tell Claude never to hand-roll a `gh pr checks` wait loop, to re-run the CI waiter for other open PRs touching the same files after merging a PR, and to tell delegated subagents to use the CI waiter.

## CI waiter CLI (pr-wait.ts)

- [x] **PRW-WAIT-010**: The CI waiter shall take a PR number of digits only as its first positional argument and an optional `owner/name` matching `^[\w.-]+/[\w.-]+$` as its second.
- [x] **PRW-WAIT-011**: The CI waiter shall accept an optional `--sha <sha>` or `--sha=<sha>`, before or after the positional arguments, whose value is 7 to 40 hexadecimal characters.
- [x] **PRW-WAIT-012**: If the CI waiter's arguments are invalid (no PR number, a non-numeric PR number, an invalid `owner/name`, an extra positional, an unknown `--` flag, or a missing or invalid `--sha` value), then the waiter shall print the problem and a usage line to stderr and exit with code 2.
- [x] **PRW-WAIT-013**: The CI waiter shall read `START_TIMEOUT`, `POLL`, `MAX_WAIT`, `SETTLE`, and `MIN_WAIT` from the environment as integer seconds matching `^[1-9][0-9]*$`, defaulting to 300, 30, 3600, 15, and 90 respectively, and shall use the default for a value that does not match.
- [x] **PRW-WAIT-014**: Where the CI waiter is given no `owner/name`, it shall query the repo of the current working directory and take `owner/name` for printed commands from the PR's URL.
- [x] **PRW-WAIT-015**: The CI waiter shall prefix every line it prints with `[pr-wait #<pr-number>]`.
- [x] **PRW-WAIT-016**: The CI waiter shall label a check `<workflow>/<name>`, or `<name>` when the workflow is empty, wherever it prints a check.

## Merge state

- [x] **PRW-WAIT-020**: When the CI waiter starts, it shall read the PR's `state`, `mergeable`, `mergeStateStatus`, `headRefOid`, and `url`.
- [x] **PRW-WAIT-021**: If the CI waiter cannot read the PR at start, then it shall print that it cannot read the PR and exit with code 2.
- [x] **PRW-WAIT-022**: While the PR is `OPEN` and its `mergeable` or `mergeStateStatus` is `UNKNOWN` at start, the CI waiter shall re-read the PR every 5 seconds, up to 6 reads in total, and then continue with the last read; if any of these reads fails, the waiter shall exit as in PRW-WAIT-021.
- [x] **PRW-WAIT-023**: If the PR is `MERGED` or `CLOSED` at start, then the CI waiter shall print the state and exit with code 0.
- [x] **PRW-WAIT-024**: If the PR's `mergeable` is `CONFLICTING` or its `mergeStateStatus` is `DIRTY` at start, then the CI waiter shall print that CI will not run until the base is merged in and exit with code 3.

## Head match (--sha)

- [x] **PRW-WAIT-030**: Where `--sha` is given, before reading any check the CI waiter shall compare the PR's `headRefOid` with the given SHA, starting with the head from the merge-state read and then re-reading only `headRefOid` every `SETTLE` seconds, until the head starts with the SHA, compared case-insensitively.
- [x] **PRW-WAIT-031**: If the PR's head has not matched `--sha` within `START_TIMEOUT` seconds, then the CI waiter shall print the current head and the expected SHA and exit with code 5.
- [x] **PRW-WAIT-032**: Where `--sha` is given, the CI waiter shall use the matched `headRefOid` as the head that the completion phase compares against.
- [x] **PRW-WAIT-033**: Where `--sha` is not given, the CI waiter shall use the `headRefOid` from the last merge-state read as the head that the completion phase compares against.

## Checks started

- [x] **PRW-WAIT-040**: The CI waiter shall identify a check by its workflow name together with its check name.
- [x] **PRW-WAIT-041**: The CI waiter shall poll `gh pr checks --json name,bucket,link,workflow` immediately and then every `SETTLE` seconds until a poll returns at least one check and the same number of checks as the most recent poll that was not missed (PRW-WAIT-045); a poll returning zero checks counts as a poll.
- [x] **PRW-WAIT-046**: If the check count has not settled within `START_TIMEOUT` seconds of the start of the checks-started phase but the latest poll that was not missed returned at least one check, then the CI waiter shall continue to the completion phase.
- [x] **PRW-WAIT-042**: If the latest poll that was not missed has returned zero checks when `START_TIMEOUT` seconds have passed since the start of the checks-started phase, then the CI waiter shall print the likely causes (Actions policy, workflow triggers or paths filters, disabled workflow, push not picked up) and exit with code 4.
- [x] **PRW-WAIT-043**: When `gh pr checks` exits non-zero but its stdout parses as a JSON array, the CI waiter shall use that array as the poll's result.
- [x] **PRW-WAIT-044**: When `gh pr checks` reports "no checks reported", the CI waiter shall treat the poll as returning zero checks.
- [x] **PRW-WAIT-045**: If a `gh pr checks` poll fails for any other reason, then the CI waiter shall treat it as a missed poll that neither settles nor resets the check count, and continue polling.

## Completion

- [x] **PRW-WAIT-050**: In the completion phase, the CI waiter shall poll the PR immediately and then every `POLL` seconds, reading `state`, `mergeable`, `mergeStateStatus`, and `headRefOid` and then the checks.
- [x] **PRW-WAIT-051**: On each completion-phase poll, the CI waiter shall evaluate exit conditions in this order: PR merged or closed (PRW-WAIT-052), head moved (PRW-WAIT-053), conflict (PRW-WAIT-054), then the checks.
- [x] **PRW-WAIT-052**: If, in the completion phase, the PR's `state` is `MERGED` or `CLOSED`, then the CI waiter shall print the state and exit with code 0.
- [x] **PRW-WAIT-053**: If, in the completion phase, the PR's `headRefOid` differs from the head pinned before the checks were read, then the CI waiter shall print the new head and exit with code 5.
- [x] **PRW-WAIT-054**: If, in the completion phase, the PR's `mergeStateStatus` is `DIRTY` or its `mergeable` is `CONFLICTING`, then the CI waiter shall print that the PR became conflicting and exit with code 3.
- [x] **PRW-WAIT-055**: When a completion-phase poll returns at least one check and no check whose bucket is `pending`, the CI waiter shall make a confirmation poll after `SETTLE` seconds, which is a full completion-phase poll (PRW-WAIT-050, PRW-WAIT-051) that reads the PR before the checks, before deciding the outcome.
- [x] **PRW-WAIT-056**: The CI waiter shall treat a completion-phase poll that returns zero checks, or whose checks poll is missed, as a poll with checks still pending.
- [x] **PRW-WAIT-057**: The CI waiter shall accept a no-pending result only when the confirmation poll also returns at least one check, no pending check, and the same multiset of check identities (PRW-WAIT-040) as the poll it confirms, and shall decide the outcome from the confirmation poll's buckets.
- [x] **PRW-WAIT-058**: When a confirmation poll is rejected, the CI waiter shall treat the confirmation poll as the next completion-phase poll, so a rejected confirmation with no pending check is itself confirmed after `SETTLE` seconds and one with a pending check is followed by a poll after `POLL` seconds.
- [x] **PRW-WAIT-059**: When a completion-phase poll returns a different multiset of check identities than the previous completion-phase poll that was not missed, the CI waiter shall print how many checks were added and how many were removed.
- [x] **PRW-WAIT-060**: When the CI waiter accepts a no-pending result, it shall print each check's label and bucket.
- [x] **PRW-WAIT-061**: When the CI waiter accepts a no-pending result in which every check's bucket is `pass` or `skipping`, it shall exit with code 0.
- [x] **PRW-WAIT-062**: When the CI waiter accepts a no-pending result in which any check's bucket is neither `pass` nor `skipping`, it shall exit with code 1.
- [x] **PRW-WAIT-063**: If, when a completion-phase poll would start (including a poll carried forward under PRW-WAIT-058), `MAX_WAIT` seconds have passed since the completion phase started, then the CI waiter shall print the number of checks pending at the last poll and exit with code 6, except for a confirmation poll exempted by PRW-WAIT-064.
- [x] **PRW-WAIT-064**: The CI waiter shall make a confirmation poll that was scheduled under PRW-WAIT-055 or PRW-WAIT-068 before `MAX_WAIT` passed, even when `MAX_WAIT` passes while it waits; a confirmation that would be scheduled after `MAX_WAIT` has passed falls under PRW-WAIT-063.
- [x] **PRW-WAIT-067**: If a completion-phase PR read fails, then the CI waiter shall treat the poll as missed: it shall not read the checks for that poll, shall keep the pinned head, and shall poll again after `POLL` seconds.
- [x] **PRW-WAIT-068**: If a confirmation poll would be accepted with every check's bucket `pass` or `skipping` before `MIN_WAIT` seconds have passed since the checks-started phase began, then the CI waiter shall not accept it, shall treat it as the next completion-phase poll, and shall schedule its confirmation after the longer of `SETTLE` seconds and the time remaining until `MIN_WAIT`.
- [x] **PRW-WAIT-069**: The CI waiter shall accept a confirmed result containing a check whose bucket is neither `pass` nor `skipping` without waiting for `MIN_WAIT`.

## Failure detail

- [x] **PRW-WAIT-065**: When the CI waiter exits with code 1, it shall print one line per check whose bucket is neither `pass` nor `skipping`, formatted `  x <label>  <link>` with the label from PRW-WAIT-016.
- [x] **PRW-WAIT-066**: When the CI waiter exits with code 1, it shall print `gh run view <run-id> --log-failed -R <owner/name>` once for each distinct run id found as `/actions/runs/<run-id>` in the link of a check listed under PRW-WAIT-065, after the check lines.

## Review state

- [x] **PRW-WAIT-070**: Before exiting with any code other than 2, as its last output and after any failure detail, the CI waiter shall print `review: <decision>, <n> unresolved thread(s)`, where `<decision>` is the PR's `reviewDecision` or `NONE` when it is empty.
- [x] **PRW-WAIT-071**: The CI waiter shall count unresolved review threads with a paginated `gh api graphql` query over the PR's `reviewThreads` `isResolved` field, passing the owner and repo name as string fields (`-f`) and the PR number as a typed field (`-F`), and summing every page.
- [x] **PRW-WAIT-072**: When the CI waiter prints the review line (not `review: unavailable`) and a check in its most recent checks poll whose name contains `coderabbit` (case-insensitive) has bucket `pass`, and the review decision is not `APPROVED` or an unresolved thread exists, the waiter shall print, after the review line, that a passing CodeRabbit check is not an approval.
- [x] **PRW-WAIT-073**: If the review decision or the unresolved-thread count cannot be read, then the CI waiter shall print `review: unavailable` in place of the review line.
- [x] **PRW-WAIT-074**: The CI waiter shall choose its exit code without regard to the review decision or the unresolved-thread count.

## Reminder hook (pr-wait-hook.ts)

- [x] **PRW-WAIT-080**: The pr-watch plugin shall register `pr-wait-hook.ts` in `hooks/hooks.json` as a `PostToolUse` command hook for the `Bash` tool, run with `bun run` from `${CLAUDE_PLUGIN_ROOT}`.
- [x] **PRW-WAIT-081**: When the Bash command runs `gh pr create`, `gh pr merge`, `gh pr checks`, `gh pr ready`, or `git push` (optionally `git -C <path> push`), the reminder hook shall print a `PostToolUse` `additionalContext` telling Claude to use pr-wait before waiting on the PR's CI, including the CI waiter's absolute path.
- [x] **PRW-WAIT-082**: When the Bash command runs `git push`, the reminder hook's message shall tell Claude to pass `--sha $(git rev-parse HEAD)`, or `--sha $(git -C <path> rev-parse HEAD)` with the same `<path>` when the push ran as `git -C <path> push`.
- [x] **PRW-WAIT-086**: The reminder hook shall count a trigger command only at a command position: the start of the command or of a line, or after `;`, `&` (not part of a `>&` or `<&` redirection), `&&`, `||`, `|`, `(`, `{`, or `$(`, optionally followed by the shell words `if`, `then`, `else`, `elif`, `do`, `while`, `until`, `time`, or `!` and by `VAR=value` assignments; text inside single or double quotes (except a `$( … )` command substitution inside double quotes), backslash-escaped characters, shell comments (a `#` that starts a word, to the end of its line), and heredoc bodies (except an unescaped `$( … )` command substitution, which may span lines, in a body whose delimiter is unquoted) are not part of any command position, and a here-string (`<<<`) starts no heredoc body.
- [x] **PRW-WAIT-083**: When the Bash command contains `pr-wait`, the reminder hook shall print nothing.
- [x] **PRW-WAIT-084**: If the hook input is not JSON or has no string `tool_input.command`, then the reminder hook shall print nothing and exit with code 0.
- [x] **PRW-WAIT-085**: The reminder hook shall exit with code 0 on every input.

## Plugin docs

- [x] **PRW-WAIT-090**: The pr-watch README shall list the `/pr-wait` skill, the reminder hook, and the CI waiter's exit codes and environment tunables.
