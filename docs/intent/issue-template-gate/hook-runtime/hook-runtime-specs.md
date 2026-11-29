# Hook Runtime Specs

Specs for the issue-template-gate hook process: event wiring in `hooks/hooks.json`, dispatch, output, error policy and deadlines in `src/main.ts`, the subprocess runner in `src/lib/run.ts`, and session-state storage in `src/lib/session-store.ts`. Design: [hook-runtime-design.md](hook-runtime-design.md).

## Event wiring

- [x] **ITG-HOOK-002**: The issue-template-gate plugin shall register exactly one `PostToolUse` hook, with matcher `^(Read|Bash|WebFetch|mcp__.*github.*__get_file_contents)$`, that runs `bun run ${CLAUDE_PLUGIN_ROOT}/src/main.ts PostToolUse` with a 30-second timeout.
- [x] **ITG-HOOK-003**: The issue-template-gate plugin shall register exactly one `UserPromptSubmit` hook, with no matcher, that runs `bun run ${CLAUDE_PLUGIN_ROOT}/src/main.ts UserPromptSubmit` with a 10-second timeout.
- [x] **ITG-HOOK-030**: The issue-template-gate plugin shall register exactly one `PreToolUse` hook, with a matcher that matches every tool name (built-in and MCP) except `Read`, `Grep`, and `Glob`, that runs `bun run ${CLAUDE_PLUGIN_ROOT}/src/main.ts PreToolUse` with a 30-second timeout.
- [x] **ITG-HOOK-004**: When an issue-template-gate hook process starts, it shall take the event name from the stdin JSON field `hook_event_name`, and from its first command-line argument when that field is absent or stdin is not parseable JSON.

## Output

- [x] **ITG-HOOK-005**: Every issue-template-gate hook process shall write at most one line to stdout and exit with status 0, whatever the outcome.
- [x] **ITG-HOOK-006**: When an issue-template-gate `PreToolUse` run denies a tool call (gate deny or state-guard deny), it shall print `{"hookSpecificOutput":{"hookEventName":"PreToolUse","permissionDecision":"deny","permissionDecisionReason":<reason>}}`.
- [x] **ITG-HOOK-007**: When the issue gate allows a `PreToolUse` tool call with a context message, the hook shall print `{"hookSpecificOutput":{"hookEventName":"PreToolUse","additionalContext":<context>}}` with no `permissionDecision` field.
- [x] **ITG-HOOK-008**: No issue-template-gate hook run shall ever output `permissionDecision` with a value other than `deny`.
- [x] **ITG-HOOK-009**: When an issue-template-gate `PreToolUse` run neither denies nor adds context, it shall print nothing.
- [x] **ITG-HOOK-031**: Every issue-template-gate `PostToolUse` run, and every `UserPromptSubmit` run that records no override, shall print nothing.
- [ ] **ITG-HOOK-032**: When an issue-template-gate `UserPromptSubmit` run records a user override, the hook shall print one confirmation line stating that the override was recorded, naming its scope (the named repo, or any repo), and stating that it allows the next gated issue create once, adding for a generic override that it expires after 30 minutes.

## PreToolUse ordering

- [x] **ITG-HOOK-011**: When an issue-template-gate `PreToolUse` run starts, it shall run the state guard before create detection, and shall not run create detection or any `gh`/`git` subprocess when the state guard denies.
- [x] **ITG-HOOK-012**: When the state guard passes a `PreToolUse` call and create detection finds no gated issue create in it, the hook shall print nothing without spawning any subprocess.
- [x] **ITG-HOOK-013**: The issue-template-gate hook shall build a new set of collaborators (session store, issue gate, template discovery, read tracker, override listener) for each hook input.

## PreToolUse error policy

- [x] **ITG-HOOK-014**: If an issue-template-gate `PreToolUse` run throws after the state guard has passed (during create detection, the gate decision, or the gate deadline), then the hook shall deny with `Issue-template-gate crashed while checking this command, so it was blocked (fail closed).\nError: <message>` followed by the override hint.
- [x] **ITG-HOOK-015**: If the state guard throws while checking a `PreToolUse` call whose raw stdin contains `CLAUDE_PLUGIN_DATA`, `issue-template-gate`, or `plugins/data`, then the hook shall deny with the state-guard deny text whose detail is `the guard could not check this call: <message>`, without the override hint.
- [x] **ITG-HOOK-016**: If the state guard throws while checking a `PreToolUse` call whose raw stdin contains none of `CLAUDE_PLUGIN_DATA`, `issue-template-gate`, `plugins/data` but contains `issue` (any case), then the hook shall deny with the gate crash text and the override hint.
- [x] **ITG-HOOK-017**: If the state guard throws while checking a `PreToolUse` call whose raw stdin contains none of `CLAUDE_PLUGIN_DATA`, `issue-template-gate`, `plugins/data`, or `issue` (any case), then the hook shall print nothing.
- [x] **ITG-HOOK-018**: If `PreToolUse` stdin is not parseable JSON, then the hook shall deny with the state-guard deny text when the raw text contains `CLAUDE_PLUGIN_DATA`, `issue-template-gate`, or `plugins/data` and does not contain `issue` (any case); deny with the gate crash text and the override hint when the raw text contains `issue` (any case); and print nothing otherwise.

## Deadlines and subprocesses

- [x] **ITG-HOOK-019**: If the issue gate's decision for a `PreToolUse` call has not settled within 20 000 ms (configurable through `AppOptions.deadlineMs`), then the hook shall deny with the gate crash text carrying `the template check timed out after <ms> ms` and the override hint.
- [x] **ITG-HOOK-020**: If a `gh` or `git` subprocess started through the default runner is still running after 10 000 ms, then the runner shall kill it and return exit code 124 with stderr `<executable> timed out after 10000 ms`.
- [x] **ITG-HOOK-021**: If starting a subprocess through the issue-template-gate runner throws, then the runner shall return exit code 127 with the error message as stderr.
- [x] **ITG-HOOK-022**: The issue-template-gate subprocess runner shall start every subprocess with stdin ignored and with `GH_PROMPT_DISABLED=1`, `GH_NO_UPDATE_NOTIFIER=1`, and `GIT_TERMINAL_PROMPT=0` added to the inherited environment.

## PostToolUse and UserPromptSubmit error policy

- [x] **ITG-HOOK-023**: If handling an issue-template-gate `PostToolUse` or `UserPromptSubmit` event throws (including pruning and stdin parsing), then the hook shall swallow the error and print nothing.

## Session-state storage

- [x] **ITG-HOOK-024**: The issue-template-gate session state directory shall be `${CLAUDE_PLUGIN_DATA}/sessions`, or `<os temp dir>/issue-template-gate/sessions` when `CLAUDE_PLUGIN_DATA` is unset or empty.
- [x] **ITG-HOOK-025**: The issue-template-gate session store shall keep one file per session at `<state dir>/<id>.jsonl`, where `<id>` is the hook input's `session_id` with every character outside `[A-Za-z0-9_-]` replaced by `_`, or `unknown` when the `session_id` is empty.
- [x] **ITG-HOOK-026**: The issue-template-gate session store shall only append to a session file, one JSON object per line, creating the state directory when missing.
- [x] **ITG-HOOK-027**: When the issue-template-gate session store loads a session file, it shall skip blank lines, lines that are not valid JSON, and objects that are not a well-formed `read`, `override`, `consume`, or `discover` event with a finite numeric `ts`.
- [x] **ITG-HOOK-028**: When an issue-template-gate hook run for any event other than `PreToolUse` starts, it shall delete each entry in the state directory whose name ends in `.jsonl` or contains `.jsonl.claim-` and whose modification time is more than 7 days old, ignoring errors.
- [x] **ITG-HOOK-029**: An issue-template-gate `PreToolUse` run shall not prune session files.
