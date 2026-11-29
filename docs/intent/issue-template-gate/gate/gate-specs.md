# Gate Specs

Specs for the issue gate's per-call decision, its deny and context texts, the user override (recording, matching, atomic claim), and the `/file-issue` skill: `src/gate.ts`, `src/override.ts`, the override methods of `src/lib/session-store.ts`, `overrideHint` in `src/lib/templates.ts`, and `skills/file-issue/SKILL.md`. Design: [gate-design.md](gate-design.md).

## Decision

- [x] **ITG-GATE-001**: When a `PreToolUse` call contains one or more gated issue creates, the gate shall decide each create in command order and return the first create's deny as the call's decision without deciding later creates.
- [x] **ITG-GATE-002**: When no create in a `PreToolUse` call is denied, the gate shall allow the call with the context messages of all creates joined by newlines, or pass it silently when no create produced a context message.
- [x] **ITG-GATE-003**: If a create's target repo cannot be determined and no generic user override is pending, then the gate shall deny with `Issue creation blocked by issue-template-gate: could not determine the target repository.` followed by guidance to pass `-R owner/repo` or GraphQL `owner`/`name` variables, or, for an unresolvable `repositoryId`, a message naming that id.
- [x] **ITG-GATE-004**: If template discovery reports a create's target repo as missing, then the gate shall deny with `Issue creation blocked by issue-template-gate: <error>` followed by advice to check the repo name and `gh` authentication and the statement that the gate fails closed and only the user can override it.
- [x] **ITG-GATE-005**: If template discovery for a create's target repo fails for any other reason, then the gate shall deny with `Issue creation blocked by issue-template-gate: could not discover the issue templates for <repo>.` followed by `Cause: <error>` and the statement that the gate fails closed and only the user can override it.
- [x] **ITG-GATE-006**: When template discovery finds no templates for a create's target repo (and none in its org `.github` repo), the gate shall add neither a deny nor a context message for that create.
- [x] **ITG-GATE-007**: When every discovered template of a create's target repo has a recorded read in the session (matched by template key: lower-cased repo plus normalised path), the gate shall add the context message `issue-template-gate: all <N> issue template(s) for <repo> were read.` followed by instructions to use the best-fitting template's sections, required fields, labels, assignees, and title prefix, and to ask the user when none fits and `config.yml` sets `blank_issues_enabled: false`.
- [x] **ITG-GATE-008**: When one or more discovered templates of a create's target repo have no recorded read in the session, the gate shall deny with `Issue creation blocked by issue-template-gate: <M> of <N> issue template(s) for <repo> have not been read this session.`, an instruction to read each (including `config.yml`) and pick the best fit, and one line `  - <path>: <read command>` per unread template.
- [x] **ITG-GATE-009**: In an unread-templates deny, the gate shall give the read command `Read <checkout root>/<path>` for templates discovered from a local checkout, and `gh api -H "Accept: application/vnd.github.raw" repos/<template repo>/contents/<path>` otherwise.
- [x] **ITG-GATE-010**: When a create's templates were discovered from the org `<owner>/.github` repo, the gate shall require reads recorded for `<owner>/.github` and add ` (inherited from <owner>/.github)` after the target repo in its context or deny message.

## Override hint

- [x] **ITG-GATE-011**: Every deny produced by the issue gate (including the hook-runtime crash and deadline denies) shall end with a blank line followed by the override hint: ``Tell the user why issue creation was blocked. If they want to skip this check, they can reply with a line containing only `issue-gate: override` (or `issue-gate: override <repo>`). That allows the next issue create once. You cannot do this override yourself.``
- [x] **ITG-GATE-031**: The gate's override hint shall tell the user to reply with a line containing only `issue-gate: override`, optionally followed by `owner/repo`, and shall contain no line that qualifies as an override under ITG-GATE-027.
- [x] **ITG-GATE-012**: The gate's override hint shall name the create's target repo in place of `<repo>` when it is known, and the literal `<owner/repo>` otherwise.

## Override recording

- [x] **ITG-GATE-013**: The issue-template-gate plugin shall record user overrides only from `UserPromptSubmit` hook input, and from no `PreToolUse` or `PostToolUse` tool input.
- [x] **ITG-GATE-027**: When a line of a `UserPromptSubmit` prompt, with leading and trailing whitespace removed, consists of `issue-gate:`, optional whitespace, and `override` (any letter case), optionally followed by one or more spaces or tabs and an `<owner>/<repo>` word, and nothing else, the override listener shall append one `override` event with a new unique id to the session state. A line that carries any other character, such as wrapping backticks, a leading quote marker (`>`), or a list bullet (`-`, `*`), does not qualify.
- [x] **ITG-GATE-028**: If the override phrase appears in a `UserPromptSubmit` prompt only inline, on a line that holds other text (for example a pasted deny message that quotes `` `issue-gate: override` ``), then the override listener shall record no override.
- [x] **ITG-GATE-030**: When the first prompt line that qualifies under ITG-GATE-027 ends with a word of the form `<[A-Za-z0-9_.-]+>/<[A-Za-z0-9_.-]+>`, the override listener shall scope the recorded override to that repo with trailing dots removed; when it ends at `override`, it shall record a generic override that applies to any repo.
- [x] **ITG-GATE-016**: The override listener shall record at most one override per `UserPromptSubmit` prompt.

## Override use

- [x] **ITG-GATE-017**: When a create's target repo is known, the gate shall check for a pending user override before running template discovery, and when one applies shall clear that create with the context message `issue-template-gate: the user overrode the template check for this issue create on <repo> (one use). Still follow a template if one fits.` without any `gh` or `git` subprocess for discovery.
- [x] **ITG-GATE-018**: When matching a pending user override for a create with a known target repo, the gate shall prefer the oldest unconsumed override scoped to that repo (compared case-insensitively) and otherwise use the oldest unconsumed generic override.
- [x] **ITG-GATE-019**: When a create's target repo cannot be determined, the gate shall clear it only with the oldest unconsumed generic user override.
- [x] **ITG-GATE-020**: Within one `PreToolUse` call, the gate shall reserve a different pending user override for each create it clears by override.
- [x] **ITG-GATE-021**: When a `PreToolUse` call is denied, the gate shall leave every user override reserved during that call unconsumed.
- [x] **ITG-GATE-022**: When every create in a `PreToolUse` call clears, the gate shall consume each reserved user override by exclusively creating the marker file `<session file>.claim-<id>` and appending a `consume` event for that id.
- [x] **ITG-GATE-023**: If the marker file for a reserved user override already exists when the gate tries to consume it, then the gate shall deny the call with `Issue creation blocked by issue-template-gate: the user override was already used by another issue create running at the same time.` and the override hint without a repo.
- [ ] **ITG-GATE-029**: When matching a pending user override, the gate shall skip a generic override (one with no repo) whose `override` event is more than 30 minutes old.

## /file-issue skill

- [x] **ITG-GATE-025**: The issue-template-gate plugin shall provide a `/file-issue` skill that instructs Claude to find every issue template of the target repo (using a gate deny's list when blocked), read each one including `config.yml`, name the chosen template in one line, and fill it in keeping its sections, filling required YAML form fields, and applying its `labels`, `assignees`, and `title` prefix.
- [x] **ITG-GATE-026**: The `/file-issue` skill shall instruct Claude never to bypass the gate and to tell the user that only they can override it by replying `issue-gate: override`.
