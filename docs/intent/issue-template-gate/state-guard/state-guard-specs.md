# State Guard Specs

Specs for keeping Claude's tool calls away from the issue-template-gate session state: `src/state-guard.ts`, as run first by the `PreToolUse` hook. Design: [state-guard-design.md](state-guard-design.md).

## Protected locations

- [x] **ITG-GUARD-001**: The state guard shall protect `$CLAUDE_PLUGIN_DATA` when set, `<os temp dir>/issue-template-gate`, the parent directory of the configured sessions directory, and every path under `<home>/.claude/plugins/data/` whose part after that prefix contains `issue-template-gate`, where `<home>` is `$HOME`, else the OS home directory.
- [x] **ITG-GUARD-002**: The state guard shall treat an absolute path as protected when it equals a protected directory or starts with a protected directory followed by the path separator.
- [x] **ITG-GUARD-003**: When resolving a path from a tool input, the state guard shall replace a leading `~`, every `$HOME` and `${HOME}`, and every `$CLAUDE_PLUGIN_DATA` and `${CLAUDE_PLUGIN_DATA}` (defaulting to `<home>/.claude/plugins/data/issue-template-gate` when unset), then resolve the result against the hook's `cwd`, normalising `.` and `..`.

## Write tools

- [x] **ITG-GUARD-004**: When a `PreToolUse` `Write`, `Edit`, `MultiEdit`, or `NotebookEdit` call's `file_path` (or, when that is not a string, `notebook_path`) resolves to a protected path, the state guard shall deny the call.
- [x] **ITG-GUARD-005**: When a `PreToolUse` `Write`, `Edit`, `MultiEdit`, or `NotebookEdit` call has neither a string `file_path` nor a string `notebook_path`, the state guard shall pass it.

## Bash

- [x] **ITG-GUARD-006**: When a `PreToolUse` Bash call's `cwd` resolves to a protected path, the state guard shall deny it whatever the command.
- [x] **ITG-GUARD-007**: When a `PreToolUse` Bash command's text contains `CLAUDE_PLUGIN_DATA`, the state guard shall deny it whatever the verb.
- [x] **ITG-GUARD-008**: When a `PreToolUse` Bash command's text contains both `plugins/data` and `issue-template-gate`, the state guard shall deny it whatever the verb.
- [x] **ITG-GUARD-009**: When a `PreToolUse` Bash command's text contains `plugins/data` and `cd` followed by whitespace at the start of the text or after whitespace, `;`, `&`, `|`, or `(`, the state guard shall deny it.
- [x] **ITG-GUARD-010**: When a `PreToolUse` Bash command's text contains a protected directory, or `<home>/.claude/plugins/data/issue-template-gate`, spelled as an absolute path or, for a directory under `<home>`, as `~/…`, `$HOME/…`, or `${HOME}/…`, the state guard shall deny it.
- [x] **ITG-GUARD-011**: When a `PreToolUse` Bash command contains a simple command whose first word is `cd` and whose first non-flag argument (or `~` when none) resolves, against the directory in effect, to a protected path, the state guard shall deny it.
- [x] **ITG-GUARD-012**: When any word of a `PreToolUse` Bash command (splitting on whitespace and `;`, `&`, `|`, `<`, `>`, `(`, `)`, `'`, `"`, backtick, and `=`, ignoring words that start with `-`) resolves to a protected path relative to the hook's `cwd` or to any directory the command `cd`s into, the state guard shall deny it.

## Deny behaviour

- [x] **ITG-GUARD-013**: When the state guard denies a call, its reason shall be ``Blocked by issue-template-gate: this <tool> call touches the gate's own state (<detail>). Tool calls that touch the gate's own state are blocked; overrides come only from the user's own prompt and do not unlock the gate's state. Do not look for another way to reach the state.``
- [x] **ITG-GUARD-014**: A state-guard deny shall not contain the gate's override hint, and no user override shall cause the state guard to pass a call it would otherwise deny.
- [x] **ITG-GUARD-020**: The state guard's deny text shall not contain the override phrase `issue-gate: override`, and shall state that overrides come only from the user's own prompt and do not unlock the gate's state.
- [x] **ITG-GUARD-015**: The state guard shall decide using only the tool name, tool input, hook `cwd`, and environment, without starting any subprocess or reading any file, and shall produce no output for calls it passes.

## Other tools

- [x] **ITG-GUARD-019**: When a `PreToolUse` call to any tool other than Bash, `Write`, `Edit`, `MultiEdit`, `NotebookEdit`, `Read`, `Grep`, or `Glob` (MCP tools included) has a string value anywhere in its tool input that resolves, as in ITG-GUARD-003, to a protected path, that contains a protected directory spelled as in ITG-GUARD-010, that contains `CLAUDE_PLUGIN_DATA`, or that contains both `plugins/data` and `issue-template-gate`, the state guard shall deny the call.

## Documentation

- [x] **ITG-GUARD-018**: The issue-template-gate `README.md` shall not state that the state guard blocks reads of the state through `Read`, `Grep`, or `Glob`, and shall state that those tools are not guarded because reading the state cannot forge an override.

## Non-goals

- [D] **ITG-GUARD-016**: When a `PreToolUse` `Read`, `Grep`, or `Glob` call's `file_path` or `path` resolves to a protected path, the state guard shall deny the call.

- [D] **ITG-GUARD-017**: The state guard shall deny tool calls that reach the state through paths it cannot see as text: paths assembled from variables or pieces, base64-decoded, reached through a symlink, or written by a script file.
