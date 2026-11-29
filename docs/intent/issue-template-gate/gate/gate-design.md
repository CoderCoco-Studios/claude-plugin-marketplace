---
parent: issue-template-gate
prefix: ITG-GATE
---

# Gate

## Context and Design Philosophy

The gate turns detected creates, discovered templates, and recorded reads into one decision per `PreToolUse` call: pass silently, allow with a context reminder, or deny with a message that says exactly what to do. It also owns the user override, from the phrase in a prompt to the atomic claim that consumes it, and the `/file-issue` skill that teaches Claude how to satisfy the gate.

Guiding principles visible in the code:

- **Every gate deny carries the override hint.** All denies go through `deny()` (gate.ts:26-29), and the hint is built in one place (templates.ts:51-62).
- **A deny tells Claude how to proceed.** Unread templates are listed with ready-to-run read commands (gate.ts:120-124, 157-161).
- **Only the user overrides.** The listener runs on `UserPromptSubmit`; no tool path records an override (override.ts:1-2; templates.ts:53).
- **An override is used up only by a create that goes through.** Reservations are claimed after every create in the call clears (gate.ts:55-75).

## Decision (IssueGate.decide, gate.ts:58-77)

For a call's creates, in command order:

1. Resolve the target repo (detection child; gate.ts:65).
2. Known repo → `decideRepo` (126-163). Unknown repo → `decideUnknownRepo` (98-109).
3. The first deny is returned at once, and reserved overrides stay unconsumed (67).
4. Context messages are collected (68).

After all creates clear, each reserved override is claimed (71-75). The call then allows with the contexts joined by newlines, or passes silently if there are none (76).

### Per known repo (decideRepo)

| Situation | Result | Code |
|-----------|--------|------|
| A pending override applies | Context: `issue-template-gate: the user overrode the template check for this issue create on <repo> (one use). Still follow a template if one fits.` No discovery. | 127-128, 88-96 |
| Repo missing | Deny: `<prefix> <error>\nCheck the repo name, and that gh is authenticated with access to it. The gate fails closed; only the user can override it.` | 131-136 |
| Discovery failed | Deny: `<prefix> could not discover the issue templates for <repo>.\nCause: <error>\nThe gate fails closed; only the user can override it.` | 137-142 |
| Zero templates | Nothing for this create | 143 |
| All templates read | Context: `issue-template-gate: all <N> issue template(s) for <repo>[ (inherited from <owner>/.github)] were read. Use the best-fitting template: …` | 145-155 |
| Some unread | Deny: `<prefix> <M> of <N> issue template(s) for <repo>[ (inherited …)] have not been read this session.\nRead each one (including config.yml), pick the best fit (see the file-issue skill), then retry:` plus one line per unread template | 157-162 |

`<prefix>` is `Issue creation blocked by issue-template-gate:` (31). "Read" means the template's `templateKey` (discovery child) is among the session's `read` events (145-146; session-store.ts:128-131). Org templates are keyed under `<owner>/.github`, so only reads of that repo count.

Each unread template line is `  - <path>: <command>`, where the command is `Read <localRoot>/<path>` for a local-source result and otherwise `gh api -H "Accept: application/vnd.github.raw" repos/<template repo>/contents/<path>` (120-124). The remote command is the same one `/file-issue` uses (SKILL.md:27).

### Unknown repo (decideUnknownRepo)

Only a generic override (one with no repo) applies (100; session-store.ts:140-147). Otherwise deny: `<prefix> could not determine the target repository. ` followed by, for a GraphQL create with an unresolvable id, ``The repositoryId `<id>` could not be resolved to a repository; check it, or pass `owner`/`name` variables instead.``, else ``Pass it explicitly: `-R owner/repo` for gh issue create, or `owner`/`name` variables (or a resolvable `repositoryId`) for a gh api graphql createIssue mutation.`` (101-107).

### Override hint (templates.ts:51-64)

``Tell the user why issue creation was blocked. If they want to skip this check, they can reply with a line containing only `issue-gate: override` (or `issue-gate: override <repo>`). That allows the next issue create once. You cannot do this override yourself.`` `<repo>` is the target repo when known, else `<owner/repo>`. `deny(body, repo)` appends it after a blank line (gate.ts:27-29). The crash deny in the hook runtime uses `deny(…, null)` too (main.ts:115). The hint is a single line with the phrase inline in a sentence, so no line of it qualifies as an override (ITG-GATE-031): pasting a deny back records nothing.

## Override

### Recording (src/override.ts)

`LINE` (override.ts:9) is `/^issue-gate:\s*override(?:[ \t]+([A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+))?$/i`. `parse` (16-22) splits the prompt on newlines, trims each line, and returns the first line that matches in full: the phrase (any letter case, optional whitespace after the colon), optionally one `owner/repo` word after spaces or tabs, and nothing else (ITG-GATE-027). Anything else on the line disqualifies it: a sentence around the phrase, wrapping backticks, a `>` quote marker, a list bullet, a trailing word or `.` (`overrides` and `override-ish` fail too; review-fixes.test.ts:106-111). An `owner/repo` scopes the override, with trailing dots stripped (ITG-GATE-030). `onPrompt` records at most one override per prompt as `{t: 'override', id: '<ts>-<8 base36 chars>', repo, ts}` (26-31; session-store.ts:122-126).

**Why whole lines (ITG-GATE-027, ITG-GATE-028).** The gate hint quotes the phrase inline (templates.ts:59), so a user who pastes a deny message to ask "why?" must not grant an any-repo override by accident; nor must a prompt that mentions the phrase in a sentence. The state guard's deny text does not contain the phrase at all (ITG-GUARD-020).

### Matching (session-store.ts:133-148)

Pending overrides are those without a `consume` event with the same id, oldest first. `matchOverride(repo, exclude)` skips ids already reserved in this call and returns the oldest pending override scoped to `repo` (case-insensitive), else the oldest generic one. With `repo` null only generic overrides match. Overrides carry no expiry today; a pending override stays usable until consumed or its session file is pruned (hook-runtime child).

**Generic expiry (ITG-GATE-029; not yet in code).** A generic override stops matching 30 minutes after its `ts`, so an override recorded early in a session cannot clear a create on an unrelated repo much later. An expired override is simply skipped; no event is written. Repo-scoped overrides keep no expiry for now (see Open Questions).

The gate checks overrides before discovery, so an override clears a create without any `gh` call (gate.ts:127-128), including for a repo that would fail discovery. Each create in one call reserves a different override (89-91), so a call with two creates needs two overrides.

### Claiming (session-store.ts:150-163)

`claimOverride(id)` creates `<session file>.claim-<id sanitised>` with `open(…, 'wx')`. Success appends `{t: 'consume', id, ts}` and returns true. An existing marker means another hook run claimed it first. The gate then denies with `<prefix> the user override was already used by another issue create running at the same time.` and the generic hint (gate.ts:71-74). Pinned by review-fixes.test.ts:78-86.

## /file-issue skill (skills/file-issue/SKILL.md)

Five steps: find the templates (use the deny's list if blocked, else list the default branch and the legacy files, then the org repo) (10-20); read every template including `config.yml`, with the Read tool or the raw `gh api` command, noting that `ls`/`find` do not count (22-30); pick one and say which in one line, asking the user if none fits and blank issues are disabled, or pointing to a contact link (32-34); fill it in, keeping Markdown headings, writing YAML forms as `### <label>` sections, handling required checkboxes, and applying `labels`, `assignees`, and `title` prefix (36-43); write a free-form issue if none fits and blanks are allowed (45-47). It ends with: only the user can override, never bypass the gate (49).

## Decisions & Alternatives

| Decision | Chosen | Alternatives Considered | Rationale |
|----------|--------|------------------------|-----------|
| Hint placement | One `deny()` helper and one `overrideHint()` | Per-message hints | gate.ts:26, templates.ts:52: so no deny path can omit it. |
| Allowed create output | Context reminder, no allow | Silent allow; explicit allow | main.ts:52 (explicit allow bypasses prompts). [inferred] The reminder nudges Claude to follow the chosen template. |
| Override before discovery | Yes | Discover first | [inferred] The user's override is the way out of a failing discovery, so it must not depend on one. |
| Override consumption | Reserve per create, claim after the whole call clears | Consume on match | review-fixes.test.ts:67-76: a partial deny must not burn the override. |
| Concurrency | Exclusive-create marker file per override id | File lock; trust the JSONL | session-store.ts:150-152: concurrent hook runs cannot both use it. |
| Phrase matching | A whole line on its own (trimmed), case-insensitive | Accept the phrase anywhere in the prompt; keep that and only reword the hint and guard text | Every deny quotes the phrase, so inline matches turn a pasted deny into an override. A line on its own still lets the user add it to a longer reply. |
| Override examples in the README | README.md:65-66 keep `issue-gate: override` and `issue-gate: override owner/repo` on lines of their own | Decorate the examples (bullets, backticks) so a pasted README never qualifies | A user who pastes the README's example lines is choosing to send the phrase on its own line; the deny texts, which Claude relays, are what must never qualify (ITG-GATE-031, ITG-GUARD-020). |
| Override expiry | Generic overrides expire 30 minutes after recording | No expiry | A forgotten generic override must not clear an unrelated create much later. Repo-scoped expiry is open. |
| `SessionStore.takeOverride` | Remove | Keep as a convenience; use it in `decide` | Used only by its own test; `decide` needs reserve-then-claim, which `takeOverride` cannot express. |
| Unknown repo | Generic override only | Any override | [inferred] A repo-scoped override cannot be matched against an unknown repo. |
| Template-less repo | Silent pass | Context reminder | README.md:54. [inferred] Nothing to remind about. |

## Open Questions & Future Decisions

### Deferred

1. **Generic override from a repo-specific hint.** A deny for `o/r` suggests both `issue-gate: override` and `issue-gate: override o/r` (templates.ts:59). If the user types the first, the override applies to whichever gated create runs next, on any repo. Intended per README.md:69 ("or any repo if none is named"); noted for the security review.
2. **Expiry of repo-scoped overrides.** Generic overrides expire after 30 minutes (ITG-GATE-029). Nothing in the README or code says whether an override naming a repo should expire too. Until decided it stays usable until consumed or pruned.
3. **Two creates, two overrides.** A single call such as `gh issue create -R a/r; gh issue create -R a/r` needs two pending overrides (gate.ts:89-91). README.md:69 says one override allows "the next gated issue create once", which matches; users may find it surprising.
4. **Context reminder on override.** An override yields `additionalContext` (gate.ts:92-95), so the create still goes through the user's permission prompt. Consistent with README.md:58; noted because the override does not suppress the prompt.
5. **Reading is not filling.** The gate checks reads, not whether the issue body follows a template. The allow context and `/file-issue` only guide (gate.ts:151-154). Out of scope per the parent's non-goals; listed so it is not mistaken for enforcement.

## References

- Code: `src/gate.ts:24-39, 55-77, 88-164`, `src/override.ts`, `src/lib/session-store.ts:116-169` (override and read-key methods), `src/lib/templates.ts:51-62`, `skills/file-issue/SKILL.md`
- Specs: [gate-specs.md](gate-specs.md)
- Parent: [../issue-template-gate-design.md](../issue-template-gate-design.md)
- Siblings: detection (creates and target repos), discovery (templates, cache, `templateKey`), read-tracking (writes the `read` events compared here), hook-runtime (output shapes, crash deny, storage), state-guard (keeps the override state out of Claude's reach)
- External: Claude Code `UserPromptSubmit` and `PreToolUse` hooks; GitHub issue forms (`body`, `validations.required`, `labels`, `assignees`, `title`)
