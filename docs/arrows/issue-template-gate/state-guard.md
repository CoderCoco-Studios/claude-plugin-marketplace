# Arrow: state-guard

Keeps Claude's tool calls away from the plugin's own session state, so overrides and reads cannot be forged or inspected.

## Status

**MAPPED** — not yet audited (git SHA `null`). All active specs are implemented. `Read`/`Grep`/`Glob` are deliberately unguarded (ITG-GUARD-016 `[D]`). `@spec` annotations cover `check`, `guardReason`, and the new tests (state-guard-other-tools.test.ts); older tests are unannotated.

## References

### HLD
- docs/high-level-design.md
- docs/intent/issue-template-gate/issue-template-gate-design.md (threat model)

### LLD
- docs/intent/issue-template-gate/state-guard/state-guard-design.md

### EARS
- docs/intent/issue-template-gate/state-guard/state-guard-specs.md (20 specs: 18 `[x]`, 0 `[ ]`, 2 `[D]`)

### Tests
- plugins/issue-template-gate/tests/state-guard-other-tools.test.ts (MCP and other tools, nested strings, Read/Grep/Glob exempt, deny text, README)
- plugins/issue-template-gate/tests/override-phrase.test.ts (guard deny text has no override phrase)
- plugins/issue-template-gate/tests/state-guard.test.ts (write tools, Bash rules, relative reach, plugin source tree not protected, quiet pass, no hint, crash handling, `expand`)

### Code
- plugins/issue-template-gate/src/state-guard.ts
- plugins/issue-template-gate/hooks/hooks.json:5 (which tools the guard sees)
- plugins/issue-template-gate/src/main.ts:69-72, 80, 85-89, 109-112 (ordering and crash handling)

## Architecture

**Purpose:** Deny any guarded tool call that could read or write the session state, with no override path.

**Key Components:**
1. Protected set: `$CLAUDE_PLUGIN_DATA`, the tmpdir fallback, the sessions dir's parent, any `issue-template-gate*` path under `~/.claude/plugins/data/`.
2. `expand` / `isProtected`: `~`, `$HOME`, `${HOME}`, `$CLAUDE_PLUGIN_DATA` expansion, `cwd` resolution, prefix test.
3. `check`: `Read`/`Grep`/`Glob` pass; write-tool path test; ordered Bash text rules; `relativeReach` over every word against every `cd` target; `checkOther` over every input string of any other tool.
4. `mentions`: text rules shared by Bash and other tools.
5. `guardReason`: fixed deny text without the override hint or phrase.

## Spec Coverage

| Category | Spec IDs | Implemented | Deferred | Gaps |
|----------|----------|-------------|----------|------|
| Protected locations | ITG-GUARD-001 to ITG-GUARD-003 | 3 | 0 | 0 |
| Write tools | ITG-GUARD-004 to ITG-GUARD-005 | 2 | 0 | 0 |
| Bash | ITG-GUARD-006 to ITG-GUARD-012 | 7 | 0 | 0 |
| Deny behaviour | ITG-GUARD-013 to ITG-GUARD-015, ITG-GUARD-020 | 4 | 0 | 0 |
| Other tools | ITG-GUARD-019 | 1 | 0 | 0 |
| Documentation | ITG-GUARD-018 | 1 | 0 | 0 |
| Non-goals | ITG-GUARD-016, ITG-GUARD-017 | 0 | 2 | 0 |

**Summary:** 18 of 18 active specs implemented; 0 gaps; 2 deferred (Read/Grep/Glob unguarded by design; obfuscated paths, README.md:84).

## Key Findings

1. **Other tools are guarded by text** — `checkOther` (state-guard.ts:125-132) denies an MCP or other tool whose input has any string that resolves into the state or that `mentions` matches. `mentions` applies the same text rules as Bash (`CLAUDE_PLUGIN_DATA`; `plugins/data` with the plugin name), as ITG-GUARD-019 states.
2. **Broad denials** — any mention of `CLAUDE_PLUGIN_DATA` is denied, in Bash and in any other tool's input (state-guard.ts:93). Intended (block over guess).

## Work Required

1. Add `@spec` annotations to the older tests.
