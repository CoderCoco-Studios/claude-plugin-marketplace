---
parent: issue-template-gate
prefix: ITG-GUARD
---

# State Guard

## Context and Design Philosophy

The session state records overrides and reads. If Claude could write it, Claude could forge an override or a read and defeat the gate. The state guard runs first on every `PreToolUse` call the plugin sees (main.ts:85-89) and denies calls that could touch the state (state-guard.ts:1-3, README.md:71-84).

Guiding principles visible in the code:

- **Forging is the threat, not reading.** Any Bash command that names the state is blocked whatever the verb, because text cannot tell a read from a write (state-guard.ts:89). The read-only tools `Read`, `Grep`, and `Glob` are not guarded: reading the state cannot forge an override or a read event.
- **Every tool that could write is seen.** The guard checks every tool the `PreToolUse` matcher sends it, MCP tools included (parent "Shared rules").
- **Pure string and path checks.** No subprocesses and no file I/O, so unrelated tool calls stay fast and quiet (state-guard.ts:3; state-guard.test.ts:104-110).
- **No override unlocks the state.** The guard's deny has no override hint (state-guard.ts:13; main.ts:69).
- **Aimed at an agent drifting, not an adversary.** Text matching misses obfuscated paths; the permission prompt is the backstop (README.md:84).

## Protected locations (constructor and isProtected, state-guard.ts:29-65)

| Location | Source |
|----------|--------|
| `$CLAUDE_PLUGIN_DATA` (when set) | env (34-35) |
| `<os.tmpdir()>/issue-template-gate` | the session store's fallback (35; session-store.ts:63) |
| the parent of the configured sessions directory | `fromEnv(stateDir)` (41-43) |
| any path under `<home>/.claude/plugins/data/` whose remainder contains `issue-template-gate` | 37, 64 |

`<home>` is `$HOME`, else `os.homedir()` (42). Directories are resolved and deduplicated (36). A path is inside a directory when it equals it or starts with it plus the path separator (62).

`expand(p, cwd)` (50-58) replaces a leading `~`, every `$HOME`/`${HOME}`, and every `$CLAUDE_PLUGIN_DATA`/`${CLAUDE_PLUGIN_DATA}` (defaulting to `<home>/.claude/plugins/data/issue-template-gate` when unset), then resolves against `cwd` (or `/`), which normalises `..`.

## Checks (StateGuard.check, state-guard.ts:102-132)

**Write tools** (`Write`, `Edit`, `MultiEdit`, `NotebookEdit`; 11, 80-85): take `file_path`, else `notebook_path`; no string path passes. Deny when the expanded path is protected. The detail is the resolved path.

`Read`, `Grep`, and `Glob` return null first (13, 104).

**Bash** (112-118), in order, first hit denies:

1. The hook's `cwd` resolves inside a protected location (`runs inside <dir>`).
2. The command text contains `CLAUDE_PLUGIN_DATA`.
3. It contains both `plugins/data` and `issue-template-gate`.
4. It contains `plugins/data` and a `cd` followed by whitespace at the start or after whitespace, `;`, `&`, `|`, or `(` (`changes into the plugins data directory`).
5. It contains any protected directory, or `<home>/.claude/plugins/data/issue-template-gate`, spelled absolute or, under home, as `~/…`, `$HOME/…`, or `${HOME}/…` (spellings, mentions 92-100).
6. `relativeReach` (140-157): walk the tokenized simple commands; for each whose first word is exactly `cd`, expand its first non-flag argument (default `~`; `cd -` therefore counts as `cd ~`) against the current directory, and deny if it is protected. Then split the whole command on whitespace and `; & | < > ( ) ' " \` =`, drop words starting with `-`, and deny if any word expands into a protected location relative to the hook's `cwd` or any `cd` target.

Rules 2, 3, and 5 share `mentions` (92-100).

**Other tools (ITG-GUARD-019; checkOther, 125-132).** The hook matcher reaches every tool except `Read`/`Grep`/`Glob` (hook-runtime ITG-HOOK-030). For every tool other than Bash and the four write tools, the guard walks every string value in the tool input, at any nesting depth (`strings`, 16-20), and denies when one resolves (as `expand` does) to a protected path, or when `mentions` matches it (Bash rules 2, 3, and 5). The detail is the resolved path or the matched mention. This covers write-capable MCP tools such as a filesystem server's `write_file`, whose input keys the guard cannot know in advance.

**Read, Grep, Glob (ITG-GUARD-016, `[D]`).** These pass whatever their path, and the hook does not run for them. The README says they are not guarded because reading the state cannot forge an override (ITG-GUARD-018).

The deny text (`guardReason`, 22-33):

> Blocked by issue-template-gate: this `<Tool>` call touches the gate's own state (`<detail>`). Tool calls that touch the gate's own state are blocked; overrides come only from the user's own prompt and do not unlock the gate's state. Do not look for another way to reach the state.

It never contains the override phrase, so a pasted guard deny cannot read as an override (ITG-GUARD-020).

The guard also exposes `suspicious(raw)` (58-61), used by the hook runtime's crash handling: true when the raw hook input contains `CLAUDE_PLUGIN_DATA`, `issue-template-gate`, or `plugins/data`.

## Decisions & Alternatives

| Decision | Chosen | Alternatives Considered | Rationale |
|----------|--------|------------------------|-----------|
| Guard placement | First step of the same `PreToolUse` hook | A separate hook; OS permissions | main.ts:85-89. [inferred] One process, and the guard runs before any create logic can be confused. |
| Read access | `Read`, `Grep`, `Glob` not guarded; Bash blocked whatever the verb | Guard `Read`, `Grep`, and `Glob` too | Reading the state cannot forge an override or a read. Bash stays verb-agnostic because text matching cannot tell a read from a write. |
| Tools covered | Every tool except `Read`/`Grep`/`Glob`, by any input string naming the state | The five built-in tools only, with write-capable MCP tools recorded as a known limit | An MCP write into the state would forge an override, and it is not obfuscation. Input keys of MCP tools are unknown, so every string is checked. |
| Input strings checked (other tools) | Every string value at any depth of the tool input | Check only path-like keys (`path`, `file_path`, …) | Block over guess: input keys of other tools are unknown, so a key-based rule would have to guess which strings are paths. Blocking a call that merely mentions the state costs nothing, since no tool needs to name the state. |
| Matching | Text and resolved paths only | Run the command in a sandbox; inspect the filesystem | state-guard.ts:3. [inferred] No subprocesses keeps every guarded call cheap and side-effect free. |
| Broad text rules | Any mention of `CLAUDE_PLUGIN_DATA`, or `plugins/data` with the plugin name | Exact paths only | [inferred] Catches spellings path resolution cannot (globs like `issue-template-gate*`, state-guard.test.ts:63-65). |
| Deny text | Explicit "do not look for another way", no override hint | Reuse the gate's deny | state-guard.ts:13, README.md:82: the user override never unlocks state access. |
| Plugin source tree | Not protected | Protect any `issue-template-gate` path | state-guard.test.ts:86: `cd plugins/issue-template-gate && bun test` must work. |

## Open Questions & Future Decisions

### Deferred

1. **Known text-matching limits.** Paths built from variables or pieces, base64-decoded, reached through a symlink, or written by a script file get past the guard (README.md:84). Recorded as `[D]` ITG-GUARD-017. Whether any of these should be closed (for example by realpath-resolving Write targets) is open.
2. **Default `CLAUDE_PLUGIN_DATA` spelling.** When `CLAUDE_PLUGIN_DATA` is unset, `expand` substitutes `<home>/.claude/plugins/data/issue-template-gate` (state-guard.ts:52), while the session store falls back to tmpdir (session-store.ts:63). Both are protected, so no gap results; the two defaults differ.
3. **Broad denials.** Any Bash command that mentions `CLAUDE_PLUGIN_DATA` (for example `echo $CLAUDE_PLUGIN_DATA` while debugging another plugin) is denied (state-guard.ts:90). Intended per README.md:76; noted as a usability cost.

## References

- Code: `src/state-guard.ts`, `hooks/hooks.json:5`, `src/main.ts:69-72, 80, 85-89, 109-112`
- Specs: [state-guard-specs.md](state-guard-specs.md)
- Parent: [../issue-template-gate-design.md](../issue-template-gate-design.md)
- Siblings: hook-runtime (ordering, crash handling, state location), gate (the override state being protected), detection (`tokenize` from `shell-tokenizer.ts`)
- External: Claude Code `PreToolUse` tool inputs (`file_path`, `notebook_path`, `command`)
