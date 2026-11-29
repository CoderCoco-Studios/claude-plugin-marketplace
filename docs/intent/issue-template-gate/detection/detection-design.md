---
parent: issue-template-gate
prefix: ITG-DET
---

# Detection

## Context and Design Philosophy

Detection answers two questions for every `PreToolUse` call that passed the state guard: is this call a gated issue create, and which repo does each create target? Its output is a list of `IssueCreate` records (bash-command.ts:10-22) that the gate decides one by one. A call with no creates passes without any subprocess (main.ts:92).

Guiding principles visible in the code:

- **Parse like the shell runs it.** Creates are found behind wrappers, inside `bash -c`/`eval`, and inside double-quoted command substitutions, each with the directory and `GH_REPO` in effect where it runs (README.md:23; bash-command.ts:131-178).
- **Resolve the repo like `gh` does.** `-R`, then `GH_REPO`, then the directory's default repo (README.md:25; gate.ts:79-86; git-checkout.ts:59-65).
- **Do not guess a named repo.** A GraphQL `repositoryId` that cannot be resolved does not fall back to the working directory (gate.ts:81-82).
- **Pure parsers, injected adapters.** `shell-tokenizer.ts`, `gh-api-args.ts`, and `repo-name.ts` are pure. `graphql-create.ts` reads query files. `git-checkout.ts` and `github-cli.ts` go through the injectable runner.

## Gated create forms

| Form | Where detected | `IssueCreate` |
|------|----------------|---------------|
| `gh issue create` / `gh issue new`, any flags, `-R/--repo X` allowed before the subcommand | `BashCommand.isIssueCreate` (bash-command.ts:207-216), used at 235-238 | `via: gh-issue-create`, `repo: -R value ?? GH_REPO in effect` |
| `gh api <repos/O/R/issues>` with effective method POST | bash-command.ts:246-248; gh-api-args.ts:17-58 | `via: gh-api`, `repo: O/R` |
| `gh api graphql` whose query contains the word `createIssue` | bash-command.ts:241-245; graphql-create.ts:43-70 | `via: gh-graphql`, `repositoryId` or `repo: owner/name` or `null` |
| MCP `mcp__*github*__create_issue` | gate.ts:47-52 | `via: mcp`, `repo: owner/repo` when both strings, else `null` |
| MCP `mcp__*github*__issue_write` with `method` equal to `create` (any case) | gate.ts:49 | as above |

A Bash command whose text has no `\bgh\b` match is skipped before tokenizing (bash-command.ts:223).

### gh api parsing (gh-api-args.ts)

`parseGhApi` (17-47) walks the args after `api`. `--name=value` forms set `method` for `--method` and `hasFields` for field flags. Attached short forms `-XPOST`, `-fk=v`, `-Fk=v`, `-Hx`, `-qx`, `-tx`, `-px` are consumed whole. Value flags (`-X --method -f --raw-field -F --field -H --header --input -q --jq -t --template --hostname -p --preview --cache`, 5-8) skip their value. The first remaining non-flag word is the endpoint. `effectiveMethod` (50-53): the explicit method upper-cased, else POST when any field flag was present, else GET. `cleanEndpoint` (56-58) strips an `http(s)://api.github.com/` prefix, leading slashes, and any query or fragment. `--hostname`'s value is consumed and discarded today, so `gh api --hostname ghe.example.com repos/O/R/issues -f title=x` is gated against github.com's `O/R`.

**Other hosts (ITG-DET-028; not yet in code).** A `gh api` call whose `--hostname` names a host other than `github.com` is not a gated create. Other hosts are a non-goal (README.md:129), so such a create passes through ungated rather than being checked against the wrong repo's templates.

`repoFlag` (61-69) returns the first `-R X`, `--repo X`, `--repo=X`, or `-RX` anywhere in the args.

### GraphQL createIssue (graphql-create.ts)

`parseGraphql` (gh-api-args.ts:86-123) collects `query` from `-f/-F query=…` (or `-F query=@file` as a query file), `--input file`, and every other `-f/-F key=value` as a variable. It also receives the whole Bash command text (bash-command.ts:242).

`graphqlCreate` (43-70) gathers query text from the inline query, the query file, and the `--input` body's `query` (or the raw body if it is not JSON), reading files relative to the step's directory and never reading stdin (`-`) (11-18). When none of these yields text, it uses the whole Bash command text instead today, which is how a heredoc on stdin is seen (59). It reports a create when the text contains `\bcreateIssue\b` (60).

**Step-own fallback (ITG-DET-027; not yet in code).** The fallback searches only that step's own text: its arguments and the body of any heredoc attached to it. Searching the whole command gates unrelated commands, such as `gh api graphql -F query=@missing.graphql; grep -r createIssue src/`.

The repo hint, in order: a `repositoryId` from the variables, searched under any key matching `^(?:.*\[)?(repositoryId|repoId)\]?$` up to nesting depth 5 (20-36), with CLI fields overriding `--input` variables (54); else a `repositoryId: "…"` literal in the query text (65); else `owner` plus one of `name`, `repo`, `repository` (67-69).

## Shell structure (shell-tokenizer.ts, BashCommand.walk)

`tokenize` (shell-tokenizer.ts:36-127) splits on `;`, `&`, `|`, newline, `(`, `)`, and backtick; honours single quotes, double quotes with `\"\\\$\`` escapes, backslash escapes, and `#` comments outside a word; and drops each redirection operator and the word after it, including a numeric fd prefix (111-120). Unterminated quotes run to the end of input (75-79).

`toSegment` (130-153) strips leading `VAR=value` assignments into `env` and strips wrapper commands, matched on basename, with their flags: `env`, `command`, `exec`, `time`, `sudo`, `doas`, `nohup`, `builtin`, `nice`, `ionice`, `stdbuf`, `timeout` (plus one positional duration), `xargs` (15-29).

`BashCommand.walk` (bash-command.ts:145-178) runs over the heredoc-stripped text (`stripHeredocs`, shell-tokenizer.ts:161-163) and tracks:

- **Directory.** `cd X` (first non-flag argument, default `~`; `~`, `$HOME`, `${HOME}` expanded) replaces the directory when absolute, else appends `/X` without normalising `..` (170-173).
- **GH_REPO.** A prefix `GH_REPO=x cmd` applies to that command only. `export GH_REPO=x` and a bare `GH_REPO=x` apply to every later command (159-168, 175). The starting value for a Bash tool call is the hook process's `GH_REPO` (gate.ts:45-46).
- **Substitutions.** Each segment's raw text is scanned for double-quoted `$(…)` and backtick bodies (`quotedSubstitutions`, shell-tokenizer.ts:170-206), recorded with the directory and `GH_REPO` in effect before the segment runs (bash-command.ts:157-158). Single-quoted text is never scanned. Unquoted substitutions are already split into segments by the tokenizer.

`issueCreates` (bash-command.ts:222-252) recurses into `eval` (joined args) and into `bash|sh|zsh|dash|ksh` with a flag cluster containing `c` (the next argument), passing the step's directory and `GH_REPO` (193-205, 228-232). A shell given `--` or a script file is not recursed into. Substitution bodies recurse after the top-level steps (250).

## Repo resolution (gate.ts:79-86, repo-name.ts, git-checkout.ts)

`IssueGate.resolveTarget`:

1. `repositoryId` set: `gh api graphql -f 'query=query($id: ID!) { node(id: $id) { ... on Repository { nameWithOwner } } }' -f id=<id> --jq .data.node.nameWithOwner` (github-cli.ts:7, 42-45). Failure gives `null`; no cwd fallback.
2. `repo` null: the default repo of the create's directory (`c.cwd ?? input.cwd`).
3. `repo` set: `resolvePlaceholders` (repo-name.ts:22-31). Without `{owner}`/`{repo}` the value is normalised. With them, the default comes from the create's `GH_REPO` (normalised), else the directory's default repo; only the first occurrence of each placeholder is replaced.

Default repo (`GitCheckout.defaultRepo`, git-checkout.ts:59-65): `gh repo view --json nameWithOwner -q .nameWithOwner` in the directory (github-cli.ts:36-39), else the `origin` GitHub remote, else the first GitHub remote from `git -C <dir> remote -v` (23-34). Non-GitHub remotes are dropped.

`normalizeRepo` (repo-name.ts:10-19) accepts a GitHub URL (https, ssh, scp-style; repo-name.ts:4-7), `owner/repo`, or `HOST/owner/repo` (last two parts), trims `.git` and trailing slashes, and requires both parts to match `[\w.-]+`. Anything else is `null`, which the gate treats as an undeterminable repo.

## Decisions & Alternatives

| Decision | Chosen | Alternatives Considered | Rationale |
|----------|--------|------------------------|-----------|
| Parsing approach | Hand-written shell-ish tokenizer | A full shell parser dependency; regex over raw text | [inferred] No npm dependencies (README.md:120); enough fidelity for the common forms. |
| Fast path | `\bgh\b` prefilter before tokenizing | Always tokenize | [inferred] Most Bash calls are unrelated and must stay cheap. |
| Substitutions | Recurse into double-quoted `$(…)`/backticks; ignore single-quoted text and heredoc bodies | Scan all text for `gh issue create` | review-fixes.test.ts:19-28 pins both directions. [inferred] Matches what bash executes. |
| GH_REPO scoping | Prefix = one command; export/bare assignment = from then on | One value for the whole command | Comment at bash-command.ts:131-135. [inferred] Matches shell semantics. |
| GraphQL fallback text | The step's own arguments and attached heredoc body | Fall back to the whole Bash command text | The tokenizer drops heredoc bodies, so the raw text is the only place a stdin query is visible (graphql-create.ts:40-41), but the rest of the command belongs to other steps and must not make this step a create. |
| Other GitHub hosts | `gh api --hostname <host other than github.com>` passes ungated | Deny such creates | Other hosts are a non-goal (README.md:129); the gate cannot discover their templates, and the README already says they are not gated. |
| Dead code (`BashCommand.segments`, `BashCommand.ghRepoEnv`, `IssueCreate.via`) | Remove | Keep as diagnostics | Never read in `src/` (`ghRepoEnv` only by its own test); keeping them invites drift. |
| Unresolvable `repositoryId` | Unknown repo (deny unless generic override) | Fall back to cwd | gate.ts:81: a `repositoryId` names the repo exactly; do not guess. |
| MCP repo | Requires both `owner` and `repo` | Fall back to cwd | [inferred] MCP calls carry no working directory semantics. |

## Open Questions & Future Decisions

### Deferred

1. **Creates outside `gh` and MCP.** `curl -X POST https://api.github.com/repos/O/R/issues`, a `gh` alias, `hub issue create`, or a script file that runs `gh issue create` are not detected. README.md:16-21 lists only the `gh` and MCP forms, so this is a known limit, not a violation. Inferred from the code.
2. **Unnormalised `cd` paths.** `cd ../b` yields `/w/a/../b` (bash-command.ts:172; pinned by bash-command.test.ts:101-110). Git and `gh` resolve it, so no known bug.
3. **Placeholder replacement is first-occurrence only** (repo-name.ts:30). `{owner}/{owner}` style inputs are not realistic; noted for completeness.

## References

- Code: `src/lib/bash-command.ts:1-38, 112-252`, `src/lib/shell-tokenizer.ts`, `src/lib/gh-api-args.ts`, `src/lib/graphql-create.ts`, `src/lib/repo-name.ts`, `src/lib/git-checkout.ts`, `src/gate.ts:41-53, 79-86`, `src/lib/github-cli.ts:35-45` (`repoView`, `repoFromNodeId`)
- Specs: [detection-specs.md](detection-specs.md)
- Parent: [../issue-template-gate-design.md](../issue-template-gate-design.md)
- Siblings: gate (consumes `IssueCreate[]`, handles unknown repos), read-tracking (shares `BashCommand.walk`, `shell-tokenizer.ts`, `gh-api-args.ts`, `repo-name.ts`, `git-checkout.ts`), state-guard (uses `tokenize`), discovery (owns the rest of `github-cli.ts`)
- External: `gh` CLI (`gh issue create`, `gh api`, `GH_REPO`, `{owner}/{repo}` placeholders); GitHub GraphQL `createIssue` and `node(id:)`; GitHub MCP server tool names
