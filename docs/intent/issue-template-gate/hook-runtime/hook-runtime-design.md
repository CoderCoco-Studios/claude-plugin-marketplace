---
parent: issue-template-gate
prefix: ITG-HOOK
---

# Hook Runtime

## Context and Design Philosophy

The hook runtime is the plugin's process shell. Claude Code starts one `bun` process per hook event. The runtime reads the hook input, builds the collaborators for that one input, dispatches by event, turns the result into hook output, and applies the error policy set by the parent ([../issue-template-gate-design.md](../issue-template-gate-design.md), "Fail-closed policy"). It also owns the subprocess runner every `gh`/`git` call goes through, and the storage layer of the per-session state.

Guiding principles visible in the code:

- **Fail closed on a possible create, silent everywhere else** (main.ts:1-3).
- **Never say "allow".** An explicit allow would bypass the user's permission prompt (main.ts:52).
- **Stay inside the hook timeout.** The gate has its own deadline below Claude Code's 30 s timeout, because a hook that times out does not block (main.ts:19, 25-34).
- **Inject every side effect.** `AppOptions` carries the runner, the clock, the state directory, the deadline, and the guard's environment, so tests never spawn `gh` or touch the network (main.ts:14-23, run.ts:1, README.md:120).

## Event wiring (hooks/hooks.json)

| Event | Matcher | Command | Timeout |
|-------|---------|---------|---------|
| `PreToolUse` | `^(?!(?:Read\|Grep\|Glob)$).*`: every tool except `Read`, `Grep`, `Glob` (hooks.json:5) | `bun run ${CLAUDE_PLUGIN_ROOT}/src/main.ts PreToolUse` | 30 s (hooks.json:7) |
| `PostToolUse` | `^(Read\|Bash\|WebFetch\|mcp__.*github.*__get_file_contents)$` (hooks.json:13) | `… main.ts PostToolUse` | 30 s (hooks.json:15) |
| `UserPromptSubmit` | none (every prompt) | `… main.ts UserPromptSubmit` | 10 s (hooks.json:22) |

**PreToolUse wiring (ITG-HOOK-030).** The `PreToolUse` matcher matches every tool, MCP tools included, except `Read`, `Grep`, and `Glob`, so the state guard sees any tool that could write the state, such as a filesystem MCP server's `write_file` (parent "Shared rules"). Detection still reports creates only for Bash and the two GitHub MCP patterns, and every other tool that passes the guard prints nothing without a subprocess (ITG-HOOK-012). `Read`, `Grep`, and `Glob` are left out because they are the most frequent calls and the guard would pass them anyway (state-guard ITG-GUARD-016 `[D]`).

## Dispatch (src/main.ts HookApp.handle)

`handle(raw, eventArg)` (main.ts:75-117):

1. Two prefilters run on the raw stdin text before parsing: `mayBeCreate = /issue/i.test(raw)` (78) and `mayTouchState = StateGuard.suspicious(raw)`, true when the text contains `CLAUDE_PLUGIN_DATA`, `issue-template-gate`, or `plugins/data` (80; state-guard.ts:46-48).
2. Parse the JSON. The event is `input.hook_event_name`, or the argv event when that is missing (83-84).
3. **PreToolUse** (85-95): run the state guard; if it returns a reason, print the guard deny. Otherwise set `mayBeCreate = true` (91), return nothing when `IssueGate.detect` finds no create (92), else wire collaborators and race `gate.decide` against the deadline (93-94).
4. **Any other event** (96-105): prune old session files, wire, then `PostToolUse` → `tracker.track`, `UserPromptSubmit` → `overrides.onPrompt`. Any error is swallowed, and the output is always empty today. When `onPrompt` records an override, the hook is to print a confirmation (ITG-HOOK-032, not yet in code).
5. **Error path** (106-116): non-`PreToolUse` errors print nothing. For `PreToolUse`, see the crash matrix below.

`wire(input)` (57-67) builds a fresh `GitHubCli`, `SessionStore`, `IssueGate`, `TemplateDiscovery`, `ReadTracker`, and `OverrideListener` per hook input. `IssueGate` keeps per-call instance state (`reserved`, gate.ts:56), which is safe only because of this.

The `import.meta.main` runner (120-124) reads all of stdin, calls `HookApp.fromEnv().handle(stdin, argv[2])`, writes the output plus a newline when non-empty, and exits 0.

### Output shapes

| Case | stdout |
|------|--------|
| Pass | nothing |
| Deny (gate or guard) | `{"hookSpecificOutput":{"hookEventName":"PreToolUse","permissionDecision":"deny","permissionDecisionReason":"…"}}` (main.ts:47-50, 70-72) |
| Allow with context | `{"hookSpecificOutput":{"hookEventName":"PreToolUse","additionalContext":"…"}}` (main.ts:53) |
| `UserPromptSubmit` that recorded an override | one confirmation line naming the scope (ITG-HOOK-032; not yet in code, prints nothing today) |

### PreToolUse crash matrix

| Phase when thrown | `mayTouchState` | `mayBeCreate` | Output |
|-------------------|-----------------|---------------|--------|
| guard | true | any | guard deny "the guard could not check this call: <msg>" (main.ts:110-111) |
| guard | false | true (raw has `issue`) | gate crash deny with the override hint (115) |
| guard | false | false | nothing (114) |
| parse | true | false | guard deny (110-111) |
| parse | any | true | gate crash deny with hint (115) |
| parse | false | false | nothing (114) |
| gate (detect, decide, deadline) | any | true (forced at 91) | gate crash deny with hint (115) |

The gate crash deny text is `Issue-template-gate crashed while checking this command, so it was blocked (fail closed).\nError: <msg>` followed by the override hint for an unknown repo (main.ts:115; gate.ts:27-29).

### Deadline

`withDeadline` (main.ts:28-34) races the decision against a timer that rejects with `the template check timed out after <ms> ms`. The default is `GATE_DEADLINE_MS = 20_000` (25), overridable through `AppOptions.deadlineMs`. The rejection takes the gate-phase crash path, so it denies with the hint. The timer does not cancel the subprocesses it races; the process exit at main.ts:123 ends the hook.

## Subprocess runner (src/lib/run.ts)

`runWithTimeout(ms)` (run.ts:18-44) spawns with `stdin: 'ignore'`, piped stdout/stderr, and the parent environment plus `GH_PROMPT_DISABLED=1`, `GH_NO_UPDATE_NOTIFIER=1`, `GIT_TERMINAL_PROMPT=0` (21-27). A process still running after `ms` is killed and reported as `{code: 124, stderr: "<cmd[0]> timed out after <ms> ms"}` (29-38). A spawn that throws (missing binary, bad cwd) becomes code 127 with the error message (40-42). `defaultRun` uses `SUBPROCESS_TIMEOUT_MS = 10_000` (12, 47). Two serial 10 s calls can exceed the 20 s gate deadline; the deadline then denies.

## Session-state storage (src/lib/session-store.ts:1-114)

This segment owns the storage half of `SessionStore`. The event semantics belong to the children that write them: `read` to read-tracking, `override`/`consume` to gate, `discover` to discovery.

- **Location.** `SessionStore.dirFromEnv` is `${CLAUDE_PLUGIN_DATA}/sessions`, or `<os.tmpdir()>/issue-template-gate/sessions` when `CLAUDE_PLUGIN_DATA` is empty or unset (61-64). `fromEnv` uses it for `AppOptions.stateDir` (main.ts:41).
- **File.** `<dir>/<id>.jsonl`, where the id has every character outside `[A-Za-z0-9_-]` replaced by `_`, and an empty id becomes `unknown` (85-88).
- **Format.** `StateEvent` (10-14) is one of `read {repo, path}`, `override {id, repo|null}`, `consume {id}`, `discover {repo, result}`, each with a numeric `ts`. One JSON object per line.
- **Load.** `events()` reads the file once per instance and caches it (90-106). Blank lines, unparseable lines, and lines failing `isValidEvent` (24-50) are skipped. `isValidEvent` requires a finite numeric `ts` and the per-type fields, and for `discover` an `ok: true` result with a known `source` and a well-formed template list.
- **Append.** `append` creates the directory, appends all events in one `appendFileSync`, and pushes them onto the cache only if it was already loaded (108-114). Appends by other processes after the first load are not seen by this instance.
- **Prune.** `SessionStore.prune(dir, now)` deletes entries named `*.jsonl` or containing `.jsonl.claim-` whose mtime is older than `PRUNE_AGE_MS = 7 days`; a missing directory and per-file errors are ignored (16, 66-83). It runs at the start of every non-`PreToolUse` hook run, including unknown event names (main.ts:96-97), never on `PreToolUse`.

## Decisions & Alternatives

| Decision | Chosen | Alternatives Considered | Rationale |
|----------|--------|------------------------|-----------|
| Process model | One `bun` process per event, fresh object graph per input | Long-lived daemon | [inferred] Hooks are command hooks; per-input wiring keeps instance state like `reserved` call-local (README.md:97). |
| Event source | `hook_event_name`, with argv as fallback | stdin only | main.ts:74: so a crash on unparseable stdin still knows the event. |
| Gate deadline | 20 s, below the 30 s hook timeout | Rely on the hook timeout | main.ts:19: a timed-out hook does not block. |
| Subprocess timeout | 10 s per `gh`/`git` call, kill on expiry | No per-call limit | run.ts:11: well under the 30 s hook timeout. |
| Crash prefilters | Raw-text checks for `issue` and the state names | Deny every crash; pass every crash | main.ts:77-80. [inferred] Fail closed only where a crash could hide a create or a state touch, so unrelated tools keep working. |
| Prune trigger | Every non-PreToolUse run | A scheduled job; on PreToolUse | [inferred] Keeps the gate path free of extra file I/O. |
| PreToolUse matcher | Every tool, MCP included, except `Read`, `Grep`, `Glob` | Named built-in tools plus GitHub MCP creates only, with write-capable MCP tools as a known limit; match every tool | Parent "Shared rules": the guard must see any tool that could write the state. Unrelated tools still pass with no output and no subprocess. `Read`, `Grep`, and `Glob` are the most frequent calls, so excluding them avoids starting Bun on each; they are unguarded by design (ITG-GUARD-016 `[D]`) and never create issues, so the hook has nothing to decide for them. |
| Override feedback | `UserPromptSubmit` confirms a recorded override | Stay silent | Without it the user cannot tell whether the phrase was recognised (for example, written inline rather than on its own line). |
| Prompts disabled in subprocesses | `GH_PROMPT_DISABLED`, `GIT_TERMINAL_PROMPT=0`, stdin ignored | Inherit the terminal | [inferred] A prompt would hang until the timeout. |

## Open Questions & Future Decisions

### Deferred

1. **`AppOptions.env` does not reach detection.** `fromEnv` passes no `env`, and `IssueGate.detect` reads `process.env.GH_REPO` directly (main.ts:40-41; gate.ts:46). The injected environment covers only the state guard (main.ts:21-22, 87). Tests cannot inject a session `GH_REPO` for detection. Intended split or oversight is unknown.
2. **Deadline does not cancel subprocesses.** `withDeadline` (main.ts:28-34) leaves spawned `gh`/`git` processes running; `process.exit(0)` (main.ts:123) ends bun, and whether the children are reaped depends on the platform.
3. **Prune on unknown events.** Any event name other than `PreToolUse` prunes and then does nothing (main.ts:96-101). Harmless today; unknown whether deliberate.
4. **Session-id collisions.** Sanitizing ids (session-store.ts:87) maps `a.b` and `a_b` to the same file. Claude Code session ids are UUIDs, so this is theoretical.
5. **In-process cache staleness.** `events()` loads once (session-store.ts:91-92). Within one hook run a concurrent append is not seen; the override claim relies on the marker file instead (gate child). No known bug.
6. **Confirmation output shape.** ITG-HOOK-032 fixes what the confirmation says, not how it reaches the user (plain stdout, which Claude Code adds to Claude's context, or a JSON field shown to the user). To settle when implementing.

## References

- Code: `hooks/hooks.json`, `src/main.ts`, `src/lib/run.ts`, `src/lib/session-store.ts:1-114`
- Specs: [hook-runtime-specs.md](hook-runtime-specs.md)
- Parent: [../issue-template-gate-design.md](../issue-template-gate-design.md)
- Siblings: state-guard (runs first in PreToolUse), detection (`IssueGate.detect`), gate (`decide`, override claims, `session-store.ts:116-169`), read-tracking (`PostToolUse`), discovery (`session-store.ts:171-186`)
- External: Claude Code hooks reference (hook input JSON, `hookSpecificOutput`, `permissionDecision`, `additionalContext`, timeouts); Bun `Bun.spawn`, `Bun.stdin`
