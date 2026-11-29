# Arrow: state-guard

Keeps Claude's tool calls away from the plugin's own session state, so overrides and reads cannot be forged or inspected.

## Status

**MAPPED** — not yet audited (git SHA `null`). Specs describe the code as it stands, plus two `[ ]` specs: guard every other tool whose input names the state (ITG-GUARD-019) and correct the README's claim that reads are blocked (ITG-GUARD-018). `Read`/`Grep`/`Glob` are deliberately unguarded (ITG-GUARD-016 `[D]`). No `@spec` annotations yet.

## References

### HLD
- docs/high-level-design.md
- docs/intent/issue-template-gate/issue-template-gate-design.md (threat model)

### LLD
- docs/intent/issue-template-gate/state-guard/state-guard-design.md

### EARS
- docs/intent/issue-template-gate/state-guard/state-guard-specs.md (19 specs: 15 `[x]`, 2 `[ ]`, 2 `[D]`)

### Tests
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
3. `check`: write-tool path test; ordered Bash text rules; `relativeReach` over every word against every `cd` target.
4. `guardReason`: fixed deny text without the override hint.

## Spec Coverage

| Category | Spec IDs | Implemented | Deferred | Gaps |
|----------|----------|-------------|----------|------|
| Protected locations | ITG-GUARD-001 to ITG-GUARD-003 | 3 | 0 | 0 |
| Write tools | ITG-GUARD-004 to ITG-GUARD-005 | 2 | 0 | 0 |
| Bash | ITG-GUARD-006 to ITG-GUARD-012 | 7 | 0 | 0 |
| Deny behaviour | ITG-GUARD-013 to ITG-GUARD-015 | 3 | 0 | 0 |
| Other tools | ITG-GUARD-019 | 0 | 0 | 1 |
| Documentation | ITG-GUARD-018 | 0 | 0 | 1 |
| Non-goals | ITG-GUARD-016, ITG-GUARD-017 | 0 | 2 | 0 |

**Summary:** 15 of 17 active specs implemented; 2 gaps; 2 deferred (Read/Grep/Glob unguarded by design; obfuscated paths, README.md:84).

## Key Findings

1. **Write-capable MCP tools are not guarded** — a filesystem MCP `write_file` into the state would forge an override. hooks.json:5 does not match them and `check` passes every unknown tool (state-guard.ts:86). ITG-GUARD-019 with hook-runtime ITG-HOOK-030 closes it.
2. **README overstates read protection** — README.md:10, 78 say reads of the state are blocked; `Read`, `Grep`, and `Glob` are not guarded, by design (ITG-GUARD-016 `[D]`). ITG-GUARD-018 corrects the README.
3. **Broad Bash denials** — any mention of `CLAUDE_PLUGIN_DATA` is denied (state-guard.ts:90). Intended per README.md:76.

## Work Required

### Must Fix
1. ITG-GUARD-019: deny any other tool (MCP included, `Read`/`Grep`/`Glob` excepted) whose input strings name a protected path; ships with hook-runtime ITG-HOOK-030. Tests for an MCP write into the state and for a `Read` of it passing.

### Should Fix
2. ITG-GUARD-018: reword README.md:10 and :78 so they no longer say reads are blocked, and say why `Read`/`Grep`/`Glob` are not guarded.
3. Add `@spec` annotations.
