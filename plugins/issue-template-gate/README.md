# issue-template-gate

Make Claude read a repo's GitHub issue templates before it files an issue. A rule only reminds; this plugin enforces it with hooks.

## What it does

| Hook | Matcher | Job |
|---|---|---|
| `PreToolUse` | `Bash`, GitHub MCP `create_issue` / `issue_write` | Blocks an issue create until every template of the target repo was read this session |
| `PreToolUse` | every tool except `Read`, `Grep`, `Glob` (MCP tools included) | State guard: blocks tool calls that could touch the gate's own state |
| `PostToolUse` | `Read`, `Bash`, `WebFetch`, GitHub MCP `get_file_contents` | Records which template files were actually read (successful calls only) |
| `UserPromptSubmit` | all | Records a one-use override when **the user** sends `issue-gate: override` on a line of its own |

Plus one skill, `/file-issue`, on choosing a template and filling it in (sections, required fields, labels, assignees, title prefix).

### Gated calls

- `gh issue create` / `gh issue new` (any flags, including `--web`)
- `gh api … repos/O/R/issues` sent as POST (`-X POST`, or `-f`/`-F`/`--input` without `-X`)
- `gh api graphql` whose query contains a `createIssue` mutation (query from `-f/-F query=…`, `-F query=@file`, `--input file`, or a heredoc on stdin)
- GitHub MCP `create_issue`, or `issue_write` with `method: "create"`

Bash creates are also found behind wrappers (`env`, `sudo -u x`, `nice -n N`, `timeout 30`, `xargs`, `stdbuf`, ...), inside `bash -c '…'`/`sh -c`/`eval`, and inside double-quoted `"$(…)"` substitutions, each with the directory and `GH_REPO` in effect where it runs.

The target repo comes from `-R/--repo`, then `GH_REPO=` (in the command, or exported in the session's environment), then `gh repo view` in the working directory, then the `git remote` URL. For a GraphQL `createIssue`, it comes from the `repositoryId` (resolved with a `node(id)` query), then `owner`/`name` variables, then the working directory; a `repositoryId` that cannot be resolved blocks.

### What counts as a template

`.github/ISSUE_TEMPLATE/*.{md,yml,yaml}` (including `config.yml`), plus the legacy files `.github/ISSUE_TEMPLATE.md`, `ISSUE_TEMPLATE.md`, `docs/ISSUE_TEMPLATE.md`. Matching is case-insensitive.

Templates are discovered from the default branch with `gh api …/contents` (a differently cased folder such as `.github/issue_template` is found too). If that fails, a local checkout of the repo under the working directory is used. If the repo has no templates, the org's `O/.github` repo is checked, as GitHub does (an org without a `.github` repo just has no org templates). A target repo that itself 404s (private, no access, or a typo) blocks rather than counting as template-less. Results are cached per session for 10 minutes.

### What counts as reading

- `Read` of a template in a checkout — recorded for **every** GitHub remote of that checkout, so reading a fork counts for upstream.
- `cat`/`head`/`tail`/`less`/`more`/`bat`/`sed`/`awk`/`jq`/`yq`/`base64` on template paths (globs like `cat .github/ISSUE_TEMPLATE/*` are expanded). `ls` and `find` don't count. Neither does anything that shows only part of a file, or none of it:
  - `head`/`tail` count only when the file fits in the lines they show (10 by default, or `-n N`); `tail -n +1` counts, byte limits (`-c`) don't.
  - `sed -n …` and `sed Nq`.
  - a command whose stdout goes to `/dev/null`.
  - `gh api --silent`, and `gh api --jq/--template` with a filter that doesn't select `.content`.
  - a paged `Read` (`offset`/`limit`) that doesn't cover the whole file.
- `gh api repos/O/R/contents/<path>` (also with `{owner}/{repo}`), `curl`/`wget` of `raw.githubusercontent.com` URLs.
- `WebFetch` of `github.com/O/R/blob/…` or raw URLs; GitHub MCP `get_file_contents`.

## Decisions

| Situation | Result |
|---|---|
| All templates read | Allowed, with a reminder to fill in the chosen template |
| Some unread | Blocked; the message lists each unread template with a ready-to-run read command |
| Discovery failed (network, auth) | Blocked (fails closed), with the cause |
| Target repo not found or not accessible | Blocked (fails closed) |
| Target repo could not be determined | Blocked; asks for `-R owner/repo` or GraphQL `owner`/`name` |
| No templates anywhere | Allowed silently |
| Hook crashed on a possible issue create | Blocked (fails closed) |
| Check takes longer than 20 s (each `gh`/`git` call is capped at 10 s) | Blocked (fails closed), before Claude Code's 30 s hook timeout |

Allowed creates never set `permissionDecision: allow`, so your normal permission prompts still apply.

## Override

Every block ends with the same hint. If you want to skip the check, reply with a line containing only one of:

```
issue-gate: override
issue-gate: override owner/repo
```

The phrase counts only as a whole line of its own (surrounding whitespace and letter case do not matter, and the space after the colon is optional). A line with anything else on it does not count: the phrase inside a sentence, wrapped in backticks, behind a quote marker (`>`) or a list bullet, or followed by another word. So pasting a block message back records nothing. Only the first qualifying line of a prompt counts.

That allows the **next** gated issue create once (for that repo, or any repo if none is named). The override is only used up when the whole tool call is allowed, and concurrent hook runs cannot both use it. The override is recorded only from your own prompt (`UserPromptSubmit`), so Claude cannot grant it to itself.

## State guard

The override is recorded in the session state, so Claude must not be able to write that state itself. `PreToolUse` also denies, before any other check:

- `Write`/`Edit`/`MultiEdit`/`NotebookEdit` whose `file_path`/`notebook_path` resolves into the gate's state: `${CLAUDE_PLUGIN_DATA}`, its tmpdir fallback, or any `issue-template-gate*` path under `~/.claude/plugins/data/`. `~`, `$HOME`, `${HOME}`, `$CLAUDE_PLUGIN_DATA`, relative paths and `..` are resolved first.
- `Bash` commands, whatever the verb (text matching cannot tell a read from a write), that mention a protected path (absolute, `~`, `$HOME` or `${HOME}` spelling), the literal `CLAUDE_PLUGIN_DATA`, `plugins/data` together with `issue-template-gate`, or that `cd` into `plugins/data`; any Bash run from inside the state directory; and any Bash whose words, redirection targets included, resolve into the state relative to the hook's working directory or to a directory the command `cd`s into.
- Any other tool, MCP tools included, with a string anywhere in its input (at any depth) that resolves into the state or contains a protected path spelling, such as a filesystem MCP `write_file` into the state or an agent prompt that names it.

`Read`, `Grep`, and `Glob` are not guarded (the hook does not even run for them): reading the state cannot forge an override or a read. The deny text is:

> Blocked by issue-template-gate: this <Tool> call touches the gate's own state (<detail>). Tool calls that touch the gate's own state are blocked; overrides come only from the user's own prompt and do not unlock the gate's state. Do not look for another way to reach the state.

It carries no override hint: the user override never unlocks state access. Calls that reach none of these paths pass with no output and no subprocesses. A crash while guarding denies calls that mention the state, and a possible issue create still fails closed through the gate.

**Known limit:** the guard matches text, so an obfuscated path (built from variables or pieces, base64-decoded, reached through a symlink, written by a script file) can still get past it. The gate targets an agent forgetting the templates, not determined evasion; the user's permission prompt remains the backstop.

## Prerequisites

- [`bun`](https://bun.sh) on `PATH` — runs the hooks.
- [`gh`](https://cli.github.com), authenticated — for template discovery. Without it, the gate falls back to a local checkout, then blocks.

## State

Per-session append-only JSONL in `${CLAUDE_PLUGIN_DATA}/sessions/<session_id>.jsonl` (a tmpdir fallback if unset). Files older than 7 days are pruned. Subagents share the parent's `session_id`, so their reads count too.

## Architecture

`src/main.ts` is the hook entry point; each hook run builds one small object graph with its dependencies passed through constructors.

| Class | File | Owns |
|---|---|---|
| `HookApp` | `src/main.ts` | Parse stdin, wire the objects, dispatch by event, fail-closed catch for PreToolUse |
| `StateGuard` | `src/state-guard.ts` | Deny tool calls that could touch the gate's own state (string/path checks only) |
| `IssueGate` | `src/gate.ts` | Detect creates → resolve target repo → user override → discover → compare reads → decision |
| `ReadTracker` | `src/track.ts` | Successful tool call → template reads → session store |
| `OverrideListener` | `src/override.ts` | a line holding only `issue-gate: override [owner/repo]` in a user prompt → session store |
| `TemplateDiscovery` | `src/lib/template-discovery.ts` | Remote → local checkout → org `.github` fallback; repo-404 handling |
| `SessionStore` | `src/lib/session-store.ts` | Per-session JSONL: reads, overrides, consumption, discovery cache, pruning |
| `GitHubCli` | `src/lib/github-cli.ts` | Every `gh` call (contents, repo existence, `repo view`, GraphQL `node(id)`) |
| `GitCheckout` | `src/lib/git-checkout.ts` | Toplevel, GitHub remotes, repo-relative paths, default repo |
| `BashCommand` | `src/lib/bash-command.ts` | One Bash command: gated creates (incl. GraphQL), template reads, `GH_REPO` |

Small modules: `shell-tokenizer.ts` (word/segment splitting, quoted command substitutions), `graphql-create.ts` (is a `gh api graphql` call a createIssue, and for which repo), `gh-api-args.ts` (`gh api` flags, `-R`, GraphQL fields), `repo-name.ts` (remote URL / `owner/repo` normalization), `templates.ts` (template paths, GitHub file URLs, `overrideHint`), and `run.ts` (the injectable process runner).

## Development

```bash
cd plugins/issue-template-gate && bun test
```

No npm dependencies. `gh`/`git` calls go through an injectable runner so tests never hit the network. To try a hook by hand:

```bash
echo '{"session_id":"t","cwd":".","hook_event_name":"PreToolUse","tool_name":"Bash","tool_input":{"command":"gh issue create -R cli/cli"}}' \
  | CLAUDE_PLUGIN_DATA=$(mktemp -d) bun run src/main.ts PreToolUse
```

## Non-goals

Not gated: issue creation through a browser opened outside `gh`, and other hosts than github.com.
