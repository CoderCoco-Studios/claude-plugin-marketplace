# Detection Specs

Specs for finding gated issue creates in `PreToolUse` tool calls and resolving each one's target repo: `src/lib/bash-command.ts` (create side), `src/lib/shell-tokenizer.ts`, `src/lib/gh-api-args.ts`, `src/lib/graphql-create.ts`, `src/lib/repo-name.ts`, `src/lib/git-checkout.ts`, and `IssueGate.detect` / `resolveTarget` in `src/gate.ts`. Design: [detection-design.md](detection-design.md).

## Bash create forms

- [x] **ITG-DET-001**: If the text of a Bash tool call's command does not match the regex `\bgh\b`, then issue-create detection shall report no creates for that call.
- [x] **ITG-DET-002**: When a Bash simple command, after leading `VAR=value` assignments and wrapper commands are stripped, has a first word whose basename is `gh` and whose first two positional arguments (skipping flags and the value after `-R` or `--repo`) are `issue` followed by `create` or `new`, issue-create detection shall report one `gh issue create` create.
- [x] **ITG-DET-003**: For a detected `gh issue create` create, issue-create detection shall take the target repo from the first `-R X`, `-RX`, `--repo X`, or `--repo=X` in the command's arguments, else from the `GH_REPO` in effect for that command, else leave it unset.
- [x] **ITG-DET-004**: When a Bash simple command is `gh api` with an endpoint that, after removing an `http://` or `https://` `api.github.com/` prefix, leading slashes, and any query string or fragment, matches `repos/<owner>/<repo>/issues` with an optional trailing slash, and its effective method is POST, issue-create detection shall report a create targeting `<owner>/<repo>`.
- [ ] **ITG-DET-028**: If a Bash `gh api` call has a `--hostname` value (separate or `=`-joined) other than `github.com` (compared case-insensitively), then issue-create detection shall report no create for that call.
- [x] **ITG-DET-005**: Issue-create detection shall take a `gh api` call's effective method from its `-X`, `-X<method>`, `--method`, or `--method=` value upper-cased; when none is given, POST if any `-f`, `--raw-field`, `-F`, `--field`, or `--input` flag is present, else GET.
- [x] **ITG-DET-006**: When a Bash simple command is `gh api graphql`, issue-create detection shall collect its query text from `-f`/`-F`/`--field`/`--raw-field` `query=<text>`, from the file named by `-F query=@<file>` or `--field query=@<file>`, and from the `query` of the JSON body in the `--input <file>` (or the whole file when it is not JSON), resolving files against that command's directory and never reading stdin.
- [ ] **ITG-DET-027**: When a `gh api graphql` call yields no query text from its fields or files, issue-create detection shall search only that simple command's own text (its arguments and the body of any heredoc attached to it) for the query, and not the rest of the Bash command.
- [x] **ITG-DET-008**: When the collected query text of a `gh api graphql` call (or the fallback text) contains the word `createIssue`, issue-create detection shall report a GraphQL create.
- [x] **ITG-DET-009**: For a detected GraphQL create, issue-create detection shall take a `repositoryId` from the first variable, at nesting depth at most 5, whose key matches `repositoryId` or `repoId` optionally written as `<prefix>[repositoryId]`, with `-f`/`-F` fields overriding `--input` variables; else from a `repositoryId: "<id>"` literal in the query text.
- [x] **ITG-DET-010**: For a detected GraphQL create without a `repositoryId`, issue-create detection shall take the target repo from the `owner` variable and the first of the `name`, `repo`, or `repository` variables, and leave the repo unset when either part is missing.

## MCP create forms

- [x] **ITG-DET-011**: When a `PreToolUse` tool name matches `^mcp__.*github.*__create_issue$`, issue-create detection shall report one create targeting `<owner>/<repo>` from the tool input when both are strings, else with the repo unset.
- [x] **ITG-DET-012**: When a `PreToolUse` tool name matches `^mcp__.*github.*__issue_write$`, issue-create detection shall report a create only when the tool input's `method`, lower-cased, equals `create`.
- [x] **ITG-DET-013**: Issue-create detection shall report no creates for `PreToolUse` tool calls other than Bash and the two GitHub MCP tool-name patterns, including `Write`, `Edit`, `MultiEdit`, and `NotebookEdit`.

## Shell structure

- [x] **ITG-DET-014**: Issue-create detection shall split a Bash command into simple commands at `;`, `&`, `|`, newline, `(`, `)`, and backtick outside quotes, treating single- and double-quoted text and backslash-escaped characters as literal word text, `#` outside a word as a comment to end of line, and dropping each redirection operator together with its target word and any numeric fd prefix.
- [x] **ITG-DET-015**: Issue-create detection shall strip, matched on basename, the wrapper commands `env`, `command`, `exec`, `time`, `sudo`, `doas`, `nohup`, `builtin`, `nice`, `ionice`, `stdbuf`, `timeout` (with its one duration argument), and `xargs`, together with each wrapper's flags and the values of its value-taking flags, before examining a simple command.
- [ ] **ITG-DET-029**: The issue-template-gate `README.md` shall list every wrapper command of ITG-DET-015 where it describes the wrappers that Bash creates are found behind.
- [x] **ITG-DET-016**: When a Bash simple command is `eval <args>`, or `bash`, `sh`, `zsh`, `dash`, or `ksh` with a flag cluster containing `c` before any `--` or script operand, issue-create detection shall detect creates in the inner command text (the joined `eval` arguments, or the argument after the `-c` cluster) with the directory and `GH_REPO` in effect for that simple command.
- [x] **ITG-DET-017**: Issue-create detection shall detect creates inside the bodies of double-quoted `$(…)` and backtick command substitutions, using the directory and `GH_REPO` in effect before the containing simple command runs, and shall not treat single-quoted text or heredoc bodies as commands.
- [x] **ITG-DET-018**: While walking a Bash command, issue-create detection shall set the directory for later simple commands from each `cd` (its first non-flag argument, or `~` when none), expanding a leading `~`, `$HOME`, and `${HOME}`, replacing the directory when the target is absolute and appending `/<target>` otherwise.
- [x] **ITG-DET-019**: While walking a Bash command, issue-create detection shall apply a `GH_REPO=<value>` prefix assignment only to its own simple command, and apply `export GH_REPO=<value>` or a bare `GH_REPO=<value>` to every later simple command, starting from the hook process's `GH_REPO` environment variable.

## Repo resolution

- [x] **ITG-DET-020**: When a detected create carries a `repositoryId`, the gate shall resolve its target repo with `gh api graphql` `node(id:)` → `nameWithOwner`, and treat the target repo as undetermined when that lookup fails, without falling back to the working directory.
- [x] **ITG-DET-021**: When a detected create has no target repo and no `repositoryId`, the gate shall use the default repo of the create's directory: `gh repo view --json nameWithOwner` in that directory, else the GitHub repo of the `origin` remote, else the GitHub repo of the first remote listed by `git remote -v`.
- [x] **ITG-DET-022**: When a detected create's target repo contains `{owner}` or `{repo}`, the gate shall fill the first occurrence of each from the create's `GH_REPO` in effect, else from the default repo of the create's directory, and treat the target repo as undetermined when neither yields a repo.
- [x] **ITG-DET-023**: The gate shall normalise a target repo given as `owner/repo`, `host/owner/repo` (last two parts), or a GitHub URL (https, ssh, or scp-style, optional `.git`) to `owner/repo`, and treat any value whose parts do not match `[A-Za-z0-9_.-]+` as an undetermined target repo.
- [x] **ITG-DET-024**: The gate shall recognise a git remote as a GitHub repo only when its URL contains `github.com` followed by `:` or `/` and an `owner/repo` path.

## Non-goals

- [D] **ITG-DET-025**: Where a `gh` call targets a GitHub host other than github.com (`gh api --hostname <host>`, `GH_HOST`, or a GitHub Enterprise remote), the gate shall gate the create against that host's templates.
- [D] **ITG-DET-026**: The gate shall detect issue creation through a web browser opened outside `gh`.
