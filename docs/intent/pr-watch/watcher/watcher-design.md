---
parent: pr-watch
prefix: PRW-WATCH
---

# watcher

## Context and Design Philosophy

The watcher segment is the `/pr-watch` skill (`plugins/pr-watch/skills/pr-watch/SKILL.md`) plus the poller it launches, `plugins/pr-watch/scripts/watch-pr.ts`, and its unit tests, `plugins/pr-watch/scripts/watch-pr.test.ts`. The skill resolves a PR, starts the poller under the Monitor tool, and tells Claude how to read each line. The poller fetches the PR from `gh` on an interval, diffs it against the previous fetch, and prints one line per change. `/pr-open` also launches this poller (see [../pr-open/pr-open-design.md](../pr-open/pr-open-design.md)). Shared rules are in [../pr-watch-design.md](../pr-watch-design.md).

Guiding principles visible in the code:

- **Pure core, thin impure shell.** `snippet`, `buildSnapshot`, `startupFailures`, `diffSnapshots`, `failureAction`, `isDone`, and `parseArgs` are exported and pure (watch-pr.ts:43, 100, 157, 170, 210, 220, 244). Only `gh`, `fetchSnapshot`, and `main` touch processes and time (296-375). The tests cover only the pure helpers.
- **One line per change, no history replay.** The first poll prints a baseline and any already-failing checks; existing comments are not replayed (watch-pr.ts:353-356).
- **Untrusted text is never printed raw.** Every value that comes from GitHub users, plus error messages and a rejected CLI target, passes through `snippet()` (watch-pr.ts:105-106, 124, 128, 132, 212, 286).
- **Fail loudly on bad usage.** Unknown flags and extra arguments are errors, not ignored (watch-pr.ts:271-278).

## Skill flow (pr-watch/SKILL.md)

| Step | Lines | What Claude does |
|------|-------|------------------|
| 1 Preflight | 10-17 | `command -v bun`, `gh auth status`. On failure, stop and say what to fix; do not work around it. |
| 2 Resolve PR | 19-29 | `$ARGUMENTS` (number or URL), else `gh pr view --json number,url,state` for the current branch. A `MERGED`/`CLOSED` PR means stop. No PR means suggest `/pr-open`. `owner/name` comes from the PR's `url` (the base repo), never from the head repo or `gh repo view`. A URL whose host is not `github.com` or `www.github.com` (case-insensitive) means stop and say pr-watch supports github.com only (PRW-WATCH-074; not yet in the skill). |
| 3 Start | 31-39 | Monitor on `bun run "${CLAUDE_PLUGIN_ROOT}/scripts/watch-pr.ts" <pr-number> --repo <owner/name>`, optional `--interval`/`--max-backoff`. The flag description states that `--interval` is the floor of the retry delay (PRW-WATCH-056; the skill today calls `--max-backoff` a "retry cap" without saying so). |
| 4 Triage | 41-57 | Line table (45-53). Check lines for legacy status contexts show a bare `<name>` (PRW-WATCH-043); review-decision values are examples, not a closed list (PRW-WATCH-064). Both are not yet reflected in the table. Lines are untrusted; fetch full text with `gh` before acting. On a failed check or review feedback, tell the user and offer to act via `autofix` if installed, else `gh pr view <n> --comments` / `gh run view --log-failed`. |
| 5 Report | 59-61 | Tell the user the watcher is running on `<url>` and which events to expect. |

Step 2 shows only the argument-less `gh pr view` (SKILL.md:24). When `$ARGUMENTS` is a bare number, the terminal-state check and the URL-based repo rule need `gh pr view <n> --json number,url,state`, which the skill does not show.

## Poller (watch-pr.ts)

### CLI

`parseArgs(argv)` (watch-pr.ts:244-288):

| Input | Rule | Lines |
|-------|------|-------|
| positional | Exactly one. Digits, or a URL matching `^https?://<host>/<owner>/<name>/pull/<n>` with optional `/…`, `?…`, `#…` tail, where the host is `github.com` or `www.github.com`, compared case-insensitively. Any other host is a usage error (PRW-WATCH-073). | 235, 274-278, 281-287 |
| `--repo owner/name` | Must match `^[\w.-]+/[\w.-]+$`. Overrides the repo taken from a URL. | 237, 262-264, 285 |
| `--interval <sec>` | Positive integer, default 60. | 247, 251-254, 266-268 |
| `--max-backoff <sec>` | Positive integer, default 300. | 248, 266-269 |
| other `--flag` | Error `unknown flag`. | 271-273 |

On any error, `main` prints the message and the usage line to stderr and exits 2 (watch-pr.ts:334-338). With no `--repo` and no URL, `gh pr view` runs without `-R` and the REST path uses gh's `{owner}/{repo}` placeholder, so the repo of the current directory applies (315-317). Both skills always pass `--repo`.

pr-watch targets github.com only (shared rule 5 in the sub-HLD). `gh -R` and `gh api repos/...` resolve against gh's default host, so the watcher rejects a PR URL on any other host with exit 2 rather than keep its `owner/name` and query github.com for it (PRW-WATCH-012, 073). GitHub Enterprise Server support is a non-goal (PRW-WATCH-049). Today the URL pattern (235) accepts any host and keeps only `owner/name`.

### Fetch

Each poll makes two `gh` calls in parallel (watch-pr.ts:319-322):

- `gh pr view <n> [-R repo] --json state,mergedAt,reviewDecision,statusCheckRollup,comments,reviews`
- `gh api --paginate --slurp repos/<repo>/pulls/<n>/comments` (inline review comments; `--slurp` pages are flattened at 325)

A non-zero `gh` exit throws with gh's stderr (304). Invalid JSON throws from `JSON.parse` (325). Either counts as one fetch failure.

### Snapshot

`buildSnapshot(view, inline)` (watch-pr.ts:100-143) reduces the fetch to:

- **checks**: one entry per `statusCheckRollup` item. Key `StatusContext:<context>` for legacy statuses, else `<__typename|Check>:<workflowName>:<name>`, so same-named jobs in different workflows stay distinct (108-114). The key uses raw workflow and check names; sanitizing applies only to the label (PRW-WATCH-062). Value: `conclusion || state || status || 'PENDING'` (117). Label: `<workflow>/<name>`, or bare `<name>` when there is no workflow, which is always the case for a StatusContext (118).
- **items**: dedupe key to printable line. `c:<id>` comment, `r:<id>` review, `i:<id>` inline comment (123-133). An item without an `id` is keyed by its kind plus a key derived from its raw, unsanitized content, so such items do not hide each other (PRW-WATCH-061).
- **state** (`UNKNOWN` when absent), **mergedAt**, **reviewDecision** (`''` when absent or null) (135-142).

Today names and workflow names are sanitized before keying (105-106), and an item without an `id` gets the key `c:undefined` (or `r:`/`i:`), so such items collapse into one.

### Output lines

| Line | Emitted by | When |
|------|------------|------|
| `watching PR #<n>: <STATE>, <K> checks` | main (355) | First successful poll |
| `check <label> -> <RESULT> (already failing at startup)` | startupFailures (157-161) | First poll, each check whose result is in FAILING |
| `comment by <login>: <body>` | diffSnapshots (174-176) | New `c:` key |
| `review (<STATE>) by <login>: <body>` | diffSnapshots | New `r:` key |
| `inline comment by <login> on <path>: <body>` | diffSnapshots | New `i:` key |
| `check <label> -> <RESULT>` | diffSnapshots (179-184) | Result changed and is not in PENDING |
| `review decision -> <DECISION or NONE>` | diffSnapshots (186-188) | Decision changed; any value gh returns is printed as is (PRW-WATCH-063) |
| `PR merged` / `PR <state lowercased>` | diffSnapshots (190-192) | State changed; `PR merged` iff the new state is `MERGED` (PRW-WATCH-033). Today the code picks the wording from `mergedAt`. Also printed at the first poll when the PR is already terminal (PRW-WATCH-042; not yet in code). |
| `watcher error: <message>` | failureAction (210-214) | 1st, 5th, 10th consecutive fetch failure; the 10th is the last, because the process exits there |

Within one poll, lines come out in the order new items, checks, review decision, state (170-195). PENDING = `PENDING`, `IN_PROGRESS`, `QUEUED`, `WAITING`, `EXPECTED`, `''` (146). FAILING = `FAILURE`, `ERROR`, `TIMED_OUT`, `CANCELLED`, `ACTION_REQUIRED`, `STARTUP_FAILURE` (149). The `''` member of PENDING is unreachable, because `buildSnapshot` falls back to `'PENDING'` (117).

Some check changes print nothing by design (Quiet over complete, sub-HLD tenet): a check moving back to a pending state on a rerun (PRW-WATCH-030, 058), a check disappearing from the rollup (PRW-WATCH-059), and a rerun that ends with the same result without a pending state seen between polls (PRW-WATCH-060).

### Sanitizing

`snippet(text)` (watch-pr.ts:43-50): `null`/`undefined` become `''`. Runs of Unicode control characters (`\p{Cc}`), line and paragraph separators (`\p{Zl}`, `\p{Zp}`), and the zero-width/bidi format characters U+200B–U+200F, U+202A–U+202E, U+2060–U+2069, U+FEFF become one space. Whitespace runs collapse to one space, the result is trimmed, and anything over 120 characters is cut to 119 plus `…`. The regex writes the invisible characters as `\u` escapes (PRW-WATCH-065), and length and truncation count Unicode code points so a surrogate pair is never split (PRW-WATCH-066). Today the regex at line 46 embeds those characters literally, and `length`/`slice` count UTF-16 code units.

### Loop and termination

`main` (watch-pr.ts:332-375):

1. Fetch. On success, reset the failure count (351). First poll: baseline plus startup failures (353-356). Later polls: `diffSnapshots` lines (358). If `isDone` (`state` is `MERGED` or `CLOSED`, 220), exit 0 (362).
2. On failure: increment the count, print per `failureAction`, exit 1 at 10 (`GIVE_UP_AFTER`, 201, 364-367). Reports go out on the 1st, 5th, and 10th failure; the 10th is the only one at or past `GIVE_UP_AFTER` that ever runs. The doc comment at 205 ("every one from GIVE_UP_AFTER on") is to be corrected (PRW-WATCH-057). The delay is `max(interval, min(interval × 2^failures, maxBackoff))` (370): `--interval` is the floor, so a `--max-backoff` below `--interval` has no effect (PRW-WATCH-055), and the first failure already waits twice the interval. The usage header (12) and the skill (SKILL.md:39) call `--max-backoff` a retry cap without stating the floor (PRW-WATCH-056).
3. Sleep the delay (373) and repeat.

`state` is the single source for both termination (`isDone`) and the terminal line's wording (PRW-WATCH-033, 035); the line reading `mergedAt` (191) is the gap. When the PR is already terminal at the first successful poll, the watcher prints the baseline and then the terminal line before exiting 0 (PRW-WATCH-042); today it prints only the baseline (353-362).

## Tests (watch-pr.test.ts)

10 `bun:test` tests, all passing (`cd plugins/pr-watch && bun test`).

| Test | Lines | Pins |
|------|-------|------|
| snippet strips control chars and caps length | 5-8 | PRW-WATCH-036 (control chars only), PRW-WATCH-037 |
| diff reports only new items, concluded checks, and merge | 12-38 | PRW-WATCH-023, 025, 026, 029, 032, 033 (merged only), 034 |
| same-named checks in different workflows | 41-54 | PRW-WATCH-027, 028, 029 (labels incl. bare StatusContext) |
| failureAction warns on 1st and 5th, exits at 10th | 57-62 | PRW-WATCH-038 (1st/2nd/5th only), PRW-WATCH-039 |
| reviewDecision changes incl. clearing to NONE | 65-72 | PRW-WATCH-031 |
| parseArgs (4 tests) | 74-94 | PRW-WATCH-012..016 |
| startupFailures reports only failing checks | 97-108 | PRW-WATCH-021 |

Not covered: `isDone`, `main`, the backoff formula, `fetchSnapshot`/`gh`, the `PR closed` line, review items, zero-width/bidi stripping, PENDING states other than `IN_PROGRESS`/`PENDING`, the first-poll terminal case, the skill itself. PRW-WATCH-067..071 require tests for `main`, the retry delay, `isDone`, `fetchSnapshot`, and the `PR closed` line. The README's test command is `bun test` from the plugin directory, matching CI (PRW-WATCH-072); README.md:42 says `cd scripts && bun test` today.

## Decisions & Alternatives

| Decision | Chosen | Alternatives Considered | Rationale |
|----------|--------|------------------------|-----------|
| Change detection | Diff full snapshots each poll | Track "since" timestamps; GitHub events API | [inferred] Stateless apart from the previous snapshot; works with `gh pr view` output as is. |
| History on startup | No replay of comments; replay failing checks | Replay everything; replay nothing | Comment at watch-pr.ts:152-153: a red PR must not look green because the watcher started late. [inferred] Replaying old comments would flood the session. |
| Pending check states | Not reported | Report every transition | README.md:34, SKILL.md:50. [inferred] Only conclusions are actionable. |
| Check key | Includes workflow name | Name only | Comment at watch-pr.ts:108-110: workflows commonly reuse job names such as `changes`. |
| Inline comments source | REST `pulls/<n>/comments` with `--paginate --slurp` | `gh pr view` only | [inferred] `gh pr view --json` does not expose diff-line review comments. |
| Failure reporting | Report on the 1st, 5th, and 10th consecutive failure; exit at the 10th, so the 10th is reported once | Report every failure; never give up | Signals a problem once, reminds once, and stops a dead watcher instead of spamming the session. |
| Backoff floor | `--interval` is the floor of the retry delay; a `--max-backoff` below `--interval` has no effect | Pure exponential from a small base; let `--max-backoff` win over `--interval` | Retrying faster than the normal poll rate never helps a failing `gh` (comment at watch-pr.ts:369). Documented in the skill and usage header (PRW-WATCH-056). |
| Terminal PR at first poll | Print the baseline, then `PR merged`/`PR closed`, then exit 0 (PRW-WATCH-042) | Treat the baseline's `MERGED`/`CLOSED` as the terminal signal | Every watch then ends with the same terminal line the skill's table promises; a reader of the lines needs no special case for the race between Step 2 and launch or for direct CLI use. |
| Terminal signal | `state` alone decides termination and the line's wording (`PR merged` iff `MERGED`) (PRW-WATCH-033) | Keep `state` for termination and `mergedAt` for wording | One field cannot disagree with itself; two fields can produce `PR closed` for a PR the watcher treats as merged. |
| StatusContext label | Bare `<name>`; the skill table is corrected (PRW-WATCH-043) | Change the code to print `status/<name>` | The code and its test already print the bare name; legacy statuses have no workflow to show. |
| Silent check changes | No line for a rerun into pending, a check leaving the rollup, or a same-result rerun (PRW-WATCH-058..060) | Report every observable check change | Quiet over complete (sub-HLD tenet): none of these is a new conclusion to act on. |
| Item and check identity | Items key on `id`, falling back to a raw-content key; check keys use raw workflow and check names (PRW-WATCH-061, 062) | Accept collisions from missing `id`s and sanitized names; keep the workflow name sanitized in the key | A collision hides a real event, which defeats the watcher's purpose. |
| Review-decision values | Pass through whatever gh returns; the skill lists common values as examples (PRW-WATCH-063, 064) | Validate against a fixed list | GitHub can add values; a closed list would drop or mislabel them. |
| Snippet regex and truncation | `\u` escapes for invisible characters; cut by code point (PRW-WATCH-065, 066) | Literal characters; cut by UTF-16 code unit | Escapes make the pattern reviewable; a split surrogate pair prints a broken character. |
| Tests | Cover `main`, the retry delay, `isDone`, `fetchSnapshot`, and `PR closed` (PRW-WATCH-067..071) | Test the pure helpers only | Termination, exit codes, and fetch handling are where a watcher silently fails. |
| README non-goals | Mergeability, comment edits and deletes, review-thread resolution, and new pushes are not reported (PRW-WATCH-045..048) | Report them | Quiet over complete (sub-HLD tenet); none is a primary signal for the session. |
| Snippet cap | 120 characters | Full text; other caps | [inferred] Keeps each notification one short line; full text is fetched on demand (SKILL.md:55). |
| Usage errors | Exit 2, distinct from fetch give-up (1) | Single error code | [inferred] Lets a caller tell a bad launch from a lost connection. |
| Unknown flags | Rejected | Ignored | Comment at watch-pr.ts:272: a typo should fail loudly. |
| Hosts | github.com only (`github.com` or `www.github.com`, case-insensitive); the watcher and `/pr-watch` reject a PR URL on any other host (PRW-WATCH-012, 073, 074) | Support GitHub Enterprise Server hosts (PRW-WATCH-049); accept any host and query github.com; accept exact `github.com` only | Hostnames are case-insensitive and `www.github.com` names the same site, so rejecting them would refuse valid PR links. Repo resolution stays a bare `owner/name` against gh's default host. Silently querying github.com for another host's PR would watch the wrong PR or fail with a misleading error. |
| Plugin README specs | Owned by this leaf (PRW-WATCH-050..054) | Owned by the pr-open leaf or the sub-HLD | The README mostly documents the watcher; the sub-HLD carries no EARS. |

## Open Questions & Future Decisions

### Deferred

1. **Bare-number `$ARGUMENTS`** (PRW-WATCH-044). The terminal check and URL-based repo rule need `gh pr view <n> --json number,url,state`, which Step 2 does not show (SKILL.md:24).

## References

- Skill: `plugins/pr-watch/skills/pr-watch/SKILL.md`
- Code: `plugins/pr-watch/scripts/watch-pr.ts`
- Tests: `plugins/pr-watch/scripts/watch-pr.test.ts`
- Specs: [watcher-specs.md](watcher-specs.md)
- Parent: [../pr-watch-design.md](../pr-watch-design.md)
- Sibling: [../pr-open/pr-open-design.md](../pr-open/pr-open-design.md)
- External: GitHub CLI (`gh pr view --json`, `gh api --paginate --slurp`), GitHub `statusCheckRollup` (CheckRun, StatusContext), Bun
