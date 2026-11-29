---
parent: high-level-design
prefix: ITG
---

# Issue Template Gate

## Problem

Claude files GitHub issues without reading the target repo's issue templates, so issues skip required fields, labels, and the sections maintainers ask for. A rule in a prompt or `CLAUDE.md` only reminds Claude, and Claude can forget it. The plugin enforces the rule with hooks instead (README.md:3).

## Approach

Hooks block an issue create until Claude has read every template of the target repo in the current session (README.md:9, plugin.json:3). One Bun process runs per hook event, and the hooks share a per-session state file. Six child segments carry the work:

- **hook-runtime** (`ITG-HOOK`, [hook-runtime/hook-runtime-design.md](hook-runtime/hook-runtime-design.md)): event wiring, output shapes, the fail-closed and fail-silent policy, deadlines, the subprocess runner, and session-state persistence and pruning. `hooks/hooks.json`, `src/main.ts`, `src/lib/run.ts`, `src/lib/session-store.ts` (storage half).
- **detection** (`ITG-DET`, [detection/detection-design.md](detection/detection-design.md)): which tool calls are gated issue creates, and which repo each one targets. `src/lib/bash-command.ts` (create half), `shell-tokenizer.ts`, `gh-api-args.ts`, `graphql-create.ts`, `repo-name.ts`, `git-checkout.ts`, `IssueGate.detect` and `resolveTarget` in `src/gate.ts`.
- **discovery** (`ITG-DISC`, [discovery/discovery-design.md](discovery/discovery-design.md)): which templates a repo requires. Remote, local-checkout, and org `.github` sources, the template path rules, and the per-session discovery cache. `src/lib/template-discovery.ts`, `github-cli.ts`, `templates.ts` (path rules).
- **gate** (`ITG-GATE`, [gate/gate-design.md](gate/gate-design.md)): the allow / context / deny decision, the deny texts and override hint, and the user override from phrase to atomic claim. `src/gate.ts` (`decide`), `src/override.ts`, the override half of `session-store.ts`, `skills/file-issue/SKILL.md`.
- **read-tracking** (`ITG-READ`, [read-tracking/read-tracking-design.md](read-tracking/read-tracking-design.md)): what counts as reading a template. `src/track.ts`, `BashCommand.templateReads`.
- **state-guard** (`ITG-GUARD`, [state-guard/state-guard-design.md](state-guard/state-guard-design.md)): keeping Claude's tool calls away from the plugin's own state. `src/state-guard.ts`.

This document holds the intent the six children share: the threat model, the fail-closed policy, the override philosophy, the hook protocol, and the known limits.

## Target Users

- **The user running Claude Code** installs the plugin and wants issues Claude files to follow each repo's templates. They need the gate to stay out of the way when templates were read, to explain itself when it blocks, and a way to skip it that only they can use (README.md:60-69).
- **Claude** is the party being gated. It needs deny messages that say exactly what to read and how (gate.ts:157-161), and a skill that walks through choosing and filling a template (`/file-issue`, SKILL.md:1-49).

## Goals

- No gated issue create reaches GitHub unless every template of its target repo was read in this session, the repo has no templates, or the user overrode the check.
- When the plugin cannot tell whether a create is allowed (a crash, a timeout, a failed discovery, an unknown repo), the create is blocked (README.md:51-56).
- Claude cannot grant itself an override, by prompt text or by editing the state (README.md:69, 73).
- Allowed creates still go through the user's normal permission prompt (README.md:58).

## Non-Goals

- Gating issue creation through a browser opened outside `gh`, and hosts other than github.com (README.md:129).
- Resisting determined evasion. The guard and the parsers match text, so obfuscated commands can get past them. The gate is aimed at an agent forgetting the templates, and the user's permission prompt is the backstop (README.md:84).
- Checking that the filed issue actually follows a template. The gate checks reads; `/file-issue` and the allow-context reminder only guide filling (gate.ts:148-155, SKILL.md:36-43).

## Tenets

- **Block over guess:** when information needed to judge an issue create is missing, deny and explain rather than let it through.

## System Design

```mermaid
flowchart TD
  CC["Claude Code"]
  subgraph run["one bun process per hook event (src/main.ts HookApp)"]
    PRE["PreToolUse"]
    POST["PostToolUse"]
    UPS["UserPromptSubmit"]
    GUARD["StateGuard (state-guard)"]
    DET["IssueGate.detect + resolveTarget (detection)"]
    DEC["IssueGate.decide (gate)"]
    DISC["TemplateDiscovery (discovery)"]
    TRK["ReadTracker (read-tracking)"]
    OVR["OverrideListener (gate)"]
  end
  STORE[("sessions/&lt;session_id&gt;.jsonl\n+ .claim-&lt;id&gt; markers")]
  GH["gh / git subprocesses"]

  CC -- "every tool call (MCP included)" --> PRE
  CC -- "successful Read / Bash / WebFetch / MCP get_file_contents" --> POST
  CC -- "user prompt" --> UPS
  PRE --> GUARD --> DET --> DEC
  DEC --> DISC
  DISC --> GH
  DET --> GH
  DEC -- "readKeys, overrides, claims, discovery cache" --> STORE
  POST --> TRK -- "read events" --> STORE
  TRK --> GH
  UPS --> OVR -- "override events" --> STORE
```

### Threat model

Claude is the party being gated, and Claude has tools that can run shell commands and write files. Two consequences shape every child:

1. **Overrides come only from the user's prompt.** The `UserPromptSubmit` hook is the only path that records an override (override.ts:1-2, README.md:69). No tool call Claude makes can trigger that hook.
2. **The state must be out of Claude's writing reach.** Overrides, reads, and the discovery cache live in a per-session JSONL file. If Claude could append to it, Claude could forge an override or a read. The state guard runs first on every `PreToolUse` call and denies calls that touch the state (state-guard.ts:1-3, main.ts:85-89). Its deny carries no override hint, because the override never unlocks state access (state-guard.ts:13, README.md:82). Reading the state cannot forge anything, so the read-only tools `Read`, `Grep`, and `Glob` are not guarded (state-guard child, ITG-GUARD-016).

The plugin does not try to stop a determined adversary. Text matching cannot see paths built from variables, symlinks, or script files (README.md:84).

### Fail-closed policy

| Hook | On error | Why |
|------|----------|-----|
| `PreToolUse` on a possible create | Deny with the override hint (main.ts:113-115) | An error must not let an unchecked create through. |
| `PreToolUse` that may touch the state | Deny with the guard text (main.ts:109-112) | A guard crash must not open the state. |
| `PreToolUse` on anything else | Pass silently (main.ts:114) | Unrelated tool calls must not break. |
| `PostToolUse`, `UserPromptSubmit` | Swallow, no output (main.ts:96-105) | Tracking and override errors must never disturb the session. |

Missing information also fails closed: an undeterminable target repo, a repo `gh` cannot see, and a failed discovery all deny (gate.ts:98-142, README.md:51-53). The gate stops at 20 s, before Claude Code's 30 s hook timeout, because a timed-out hook does not block (main.ts:19, 25).

### Override philosophy

The user types `issue-gate: override` (optionally with `owner/repo`) as a line on its own to allow the next gated create once. The phrase quoted inline inside other text, such as a pasted deny message, records nothing, so an override is always a deliberate line the user wrote. A generic override (no repo named) expires 30 minutes after it is recorded, so a forgotten one cannot clear an unrelated create much later. Every gate deny ends with the same hint (templates.ts:51-62). An override is consumed only when the whole tool call clears, and an exclusive-create marker file stops two concurrent hook runs from using one override (gate.ts:55-75, session-store.ts:150-163). When an override is recorded, the `UserPromptSubmit` hook confirms it. Details are in the gate child.

### Hook protocol

- One `bun run src/main.ts <Event>` process per event; the event name is also passed on argv so a crash on unreadable stdin still knows the event (hooks.json:7, 15, 22; main.ts:74-76).
- A deny uses `permissionDecision: "deny"`. An allow never sets `permissionDecision`; it either prints nothing or adds `additionalContext` (main.ts:44-54).
- Each run writes at most one line to stdout and exits 0 (main.ts:120-124).

### Shared rules

Rules that more than one child carries:

- **Every tool reaches the guard.** The `PreToolUse` matcher matches every tool, MCP tools included, except `Read`, `Grep`, and `Glob` (hook-runtime, ITG-HOOK-030), and the state guard denies any tool call whose input names a protected state path, whatever the tool (state-guard, ITG-GUARD-019). A write-capable MCP tool (for example a filesystem server's `write_file`) therefore cannot forge an override. The one exception is the read-only built-in tools `Read`, `Grep`, and `Glob`, which the hook skips and the guard would pass (ITG-GUARD-016 `[D]`), because reading the state cannot forge an override; the README says so instead of claiming reads are blocked (ITG-GUARD-018).
- **github.com only.** Creates on another host pass through ungated (detection, ITG-DET-028), matching the non-goal below.

### Shared state

`${CLAUDE_PLUGIN_DATA}/sessions/<session_id>.jsonl`, or a tmpdir fallback, holds four event types: `read`, `override`, `consume`, `discover` (session-store.ts:10-14, 61-64). Subagents share the parent's `session_id`, so their reads count for the parent (README.md:93). The file is append-only and loaded once per hook run. Files idle for 7 days are pruned (session-store.ts:16, 66-83).

### Known limits

- Text matching only: obfuscated paths, aliases, and indirect execution can get past both the guard and detection (README.md:84).
- `Read`, `Grep`, and `Glob` can read the state. Deliberate: a read cannot forge an override or a read event.
- Detection covers `gh` and the GitHub MCP tools only (README.md:16-21). See the detection child.
- Template reads are recognised from a fixed set of verbs and URL forms (README.md:33-43). See the read-tracking child.

## Key Design Decisions

| Decision | Chosen | Alternatives Considered | Rationale |
|----------|--------|------------------------|-----------|
| Enforcement mechanism | Hooks that deny tool calls | A prompt rule; a skill alone | README.md:3: a rule only reminds; hooks enforce. |
| Error policy for creates | Fail closed | Fail open on errors | main.ts:2-3, README.md:51-56, and the "block over guess" tenet: an unchecked create is the failure the plugin exists to prevent. |
| Tenet | Block over guess | Stay out of the way (when unsure, let the permission prompt decide) | An unchecked create is the failure the plugin exists to prevent; the permission prompt is a backstop, not the check. |
| Who can override | The user, through `UserPromptSubmit` only | A tool call; an env var; a config file | override.ts:1-2, README.md:69: so Claude cannot grant it to itself. |
| Override phrase | A whole line on its own (trimmed) | Accept the phrase anywhere in the prompt; keep that and only reword the hint | Every deny quotes the phrase, so a pasted deny message must not grant an override the user did not write. |
| Override scope | One use, optionally per repo; a generic override expires after 30 minutes | Session-wide with no expiry | Keeps one exception from turning into a permanent bypass, and a forgotten generic override from clearing an unrelated create later. Expiry of repo-scoped overrides is open. |
| Tools the guard sees | Every tool, MCP included; `Read`/`Grep`/`Glob` pass | The five built-in Bash and write tools only, with write-capable MCP tools recorded as a known limit | An MCP write into the state would forge an override, and it is not obfuscation. Reads cannot forge anything. |
| Allowed-create output | No `permissionDecision`; context only | `permissionDecision: allow` | main.ts:52, README.md:58: an explicit allow would bypass the user's permission prompt. |
| State protection | A text-and-path guard in the same `PreToolUse` hook | OS permissions; signed or HMAC'd state; state outside any path Claude can name | state-guard.ts:1-3. [inferred] Pure checks with no subprocesses keep every unrelated tool call cheap (state-guard.test.ts:104-110). |
| State format | Per-session append-only JSONL | One JSON document rewritten per event; SQLite | session-store.ts:1-2: one line per event, so appends are safe with parallel hooks. |
| Runtime | Bun/TypeScript with no npm dependencies | Node with packages; shell scripts | README.md:120. [inferred] Matches the marketplace's tooling and keeps install trivial. |
| Template source of truth | The default branch through `gh api`, local checkout only as a fallback | Local checkout first | README.md:31, SKILL.md:20: the default branch is authoritative. |

## Success Metrics

- `bun test` passes in `plugins/issue-template-gate` (README.md:116-118).
- Falsification signals: an issue is created on a repo with templates while the session state holds no read of one of them and no consumed override; Claude records an override or a read without the user typing the phrase or reading the file.

## Open Questions

1. **README drift.** Which document is canonical when the README and the code differ is not stated. Each child lists the differences in its scope and the specs that settle them.
2. **Expiry of repo-scoped overrides.** Generic overrides expire after 30 minutes. Whether an override naming a repo should expire too is not decided; see the gate child.

## References

- Children: [hook-runtime](hook-runtime/hook-runtime-design.md) (`ITG-HOOK`), [detection](detection/detection-design.md) (`ITG-DET`), [discovery](discovery/discovery-design.md) (`ITG-DISC`), [gate](gate/gate-design.md) (`ITG-GATE`), [read-tracking](read-tracking/read-tracking-design.md) (`ITG-READ`), [state-guard](state-guard/state-guard-design.md) (`ITG-GUARD`)
- Arrow docs: `docs/arrows/issue-template-gate/*.md`
- Sources: `plugins/issue-template-gate/README.md`, `.claude-plugin/plugin.json`, `hooks/hooks.json`, `skills/file-issue/SKILL.md`, `src/`, `tests/`
- Marketplace rules this plugin follows: [../marketplace/marketplace-design.md](../marketplace/marketplace-design.md)
- External: Claude Code hooks (`PreToolUse`, `PostToolUse`, `UserPromptSubmit`, `permissionDecision`, `additionalContext`); GitHub issue templates and the org `.github` repo fallback; `gh` CLI
