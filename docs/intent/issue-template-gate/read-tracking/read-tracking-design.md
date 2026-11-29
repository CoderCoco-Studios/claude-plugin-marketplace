---
parent: issue-template-gate
prefix: ITG-READ
---

# Read Tracking

## Context and Design Philosophy

Read tracking decides which template files Claude has read, and records each as a `read` event the gate compares against (gate.ts:145-146). It runs on `PostToolUse`, which fires only for successful tool calls (track.ts:1-2, README.md:11), for `Read`, `Bash`, `WebFetch`, and GitHub MCP `get_file_contents` (hooks.json:13).

Guiding principles visible in the code:

- **A read means the whole file was shown.** Paged reads, `head`/`tail` that cut the file, byte limits, `sed -n`, and output sent to `/dev/null` do not count (README.md:36-41; track.ts:99-113; bash-command.ts:64-110).
- **Credit the repo the file belongs to.** A local file is credited to every GitHub remote of its checkout, so reading a fork counts for upstream (README.md:35; track.ts:91-97).
- **Resolve placeholders the way `gh` does** (comment at track.ts:77).
- **Touch git only when it could matter.** Local paths are prefiltered by `/issue_template/i` before any `git` call (track.ts:68-71).

## Sources (ReadTracker.targets, track.ts:41-63)

| Tool | What counts | Repo credited |
|------|-------------|---------------|
| `Read` | `file_path` resolved against `cwd` is a template in its checkout, and the call covers the whole file | every GitHub remote of the checkout |
| `WebFetch` | `url` is a GitHub file URL whose path is a template (templates.ts:26-41) | `owner/repo` from the URL |
| MCP `get_file_contents` (`^mcp__.*github.*__get_file_contents$`) | string `owner`, `repo`, `path`, with `path` a template | `owner/repo` |
| `Bash` | local read verbs, `gh api` contents GETs, `curl`/`wget` of GitHub file URLs (below) | per form |

### Local files (track.ts:91-113, git-checkout.ts:43-57)

`localFileReads(file)` runs `git -C <dir> rev-parse --show-toplevel`, takes the path relative to the toplevel after resolving symlinks in the file's directory (the file itself is kept, since it may be a tracked symlink), rejects a relative path starting with `..`, and requires `isTemplatePath`. The read is recorded once per GitHub remote (`git remote -v`, deduplicated case-insensitively; git-checkout.ts:36-41).

`coversWholeFile(file, offset, limit)` (103-113): an `offset` greater than 1 fails; a non-numeric `limit` passes; otherwise the file's line count (a trailing newline does not add a line) must be at most `limit`, and an unreadable file fails.

### Bash (BashCommand.templateReads, bash-command.ts:254-288; track.ts:65-89)

`templateReads` walks the top-level simple commands with the same directory and `GH_REPO` tracking as detection (`walk`, bash-command.ts:145-178), but without recursing into `bash -c`, `eval`, or double-quoted substitutions (258). That asymmetry with detection is deliberate (ITG-READ-025 `[D]`): an untracked read only makes Claude read again plainly, which fails closed. A segment whose raw text matches `STDOUT_DISCARDED` (`>`, `>>`, `1>`, `1>>`, `&>`, `&>>` to `/dev/null`; 65) is skipped (262). Piped output counts (ITG-READ-024): `cat t | less` shows the file, and telling a viewer from a filter such as `wc -l` would need a list of every pager.

**Output that goes elsewhere (ITG-READ-018, ITG-READ-019; not yet in code).** README.md:36 says a command that shows none of a file does not count. A read verb redirected to a regular file (`cat t > /tmp/x`), `curl -o file`, and `sed -i` show none of it, so they are not to count either. Today only `/dev/null` redirects and `sed -n`/`Nq` are excluded (bash-command.ts:65, 108-110).

- **Read verbs** (61): `cat`, `head`, `tail`, `less`, `more`, `bat`, `batcat`, `sed`, `awk`, `gawk`, `jq`, `yq`, `base64`, matched on basename. Every non-flag argument is a file operand, except the values of `head`/`tail` `-n`, `-c`, `--lines`, `--bytes` (96-105). `sed` with `-n` in a flag cluster, `--quiet`, `--silent`, or an `Nq` script is skipped (107-110). Script arguments of `sed`/`awk`/`jq` are treated as operands too; the `/issue_template/i` prefilter makes that harmless.
- **head/tail limits** (`lineLimit`, 73-94): default 10 lines; `-n N`, `--lines N`, `--lines=N`, `-nN`, `-N` set it; `tail -n +K` covers the whole file when K ≤ 1 and none of it otherwise; any `-c`/`--bytes` form covers none. In `bashReads`, a limit counts only when the file's line count fits it (track.ts:72-73).
- **Globs** (track.ts:115-126): operands with `*`, `?`, or `[` are expanded with `Bun.Glob` against the step's directory (or `/` for absolute patterns), dotfiles included, files only.
- **`gh api` contents** (269-279): skipped when `--silent` is present, or when a `-q`/`--jq`/`-t`/`--template` filter (any spelling) does not contain the word `content` (`filtersOutContent`, 180-191). The effective method must be GET, and the cleaned endpoint must match `repos/<owner>/<repo>/contents/<path>`; the path is URL-decoded. `{owner}`/`{repo}` are filled from the command's `GH_REPO` in effect, else the step directory's default repo, memoised per directory (track.ts:77-87). The hook process's own `GH_REPO` is not consulted today, because `templateReads` starts with `ghRepo = null` (bash-command.ts:258; track.ts:66), while detection starts from it (gate.ts:45-46). `gh` fills placeholders from the session's `GH_REPO`, so the read can be credited to the wrong repo; ITG-READ-020 closes this.
- **`curl`/`wget`** (280-285): any argument that parses as a GitHub file URL.

### GitHub file URLs (templates.ts:26-41)

`github.com/<owner>/<repo>/blob|raw/<ref>/<path>` and `raw.githubusercontent.com/<owner>/<repo>/<ref>/<path>`, with optional scheme and `www.`. Because a ref may contain slashes, the shortest-prefix ref whose remaining path is a template wins (the loop starts at segment 1). Segments are URL-decoded.

## Recording (session-store.ts:116-131)

`track` appends one `read` event per target, all with the same timestamp (track.ts:35-39; session-store.ts:117-120). `readKeys()` returns the set of `templateKey`s of all `read` events in the session. Reads never expire within the session.

## Decisions & Alternatives

| Decision | Chosen | Alternatives Considered | Rationale |
|----------|--------|------------------------|-----------|
| Hook point | `PostToolUse` (successful calls only) | `PreToolUse` | track.ts:2. [inferred] A failed read must not count. |
| Whole-file rule | Paged and truncated reads do not count | Any read of the path counts | README.md:36-41; review-fixes.test.ts:115-124. |
| Fork credit | Every GitHub remote of the checkout, unrelated ones included | Only `origin`; only the remote matching the target | README.md:35: reading a fork counts for upstream. The file read is the same file whichever remote is asked about, so crediting every remote needs no guess about which one the create targets. |
| Placeholder resolution | Command `GH_REPO`, else the session's `GH_REPO`, else directory default repo | Always directory default repo; ignore the session `GH_REPO` | Comment at track.ts:77: "like gh does". `gh` reads the session `GH_REPO` too, and crediting a different repo can satisfy the gate for a template never read. |
| Output sent elsewhere | Redirect to a file, `curl -o`, `sed -i` do not count | Treat the README's bullet list as exhaustive (only `/dev/null` and `sed -n`) | README.md:36: a command that shows none of a file is not a read. |
| Piped output | Counts | Count only known pagers; never count piped reads | A pipe usually ends in something that shows the file; listing every viewer is not workable. |
| Nested reads (`bash -c`, `eval`, `$(…)`) | Not tracked | Recurse as detection does | Fails closed: Claude re-reads plainly. Detection must recurse because a missed create fails open; a missed read does not. |
| `ls`/`find` | Do not count | Count listings | README.md:36, SKILL.md:30: a listing is not a read. |
| Prefilter | `/issue_template/i` on resolved paths before git | Ask git for every operand | track.ts:68. [inferred] Keeps unrelated `cat` calls free of subprocesses. |

## Open Questions & Future Decisions

### Deferred

1. **Local reads are not tied to the default branch.** A `Read` of a locally modified template counts as reading the remote template at the same path. Inferred; README.md:31 treats the default branch as authoritative for discovery only.

## References

- Code: `src/track.ts`, `src/lib/bash-command.ts:40-110, 180-191, 254-288` (read side; `walk` at 145-178 shared with detection), `src/lib/templates.ts:26-49`, `src/lib/git-checkout.ts:36-57`, `src/lib/session-store.ts:116-131`
- Specs: [read-tracking-specs.md](read-tracking-specs.md)
- Parent: [../issue-template-gate-design.md](../issue-template-gate-design.md)
- Siblings: gate (compares `readKeys` with discovered templates), discovery (`isTemplatePath`, `templateKey`), detection (`walk`, `shell-tokenizer.ts`, `gh-api-args.ts`, `repo-name.ts`, `GitCheckout.defaultRepo`), hook-runtime (`PostToolUse` wiring, fail-silent)
- External: Claude Code `PostToolUse` hook and the Read, WebFetch tool inputs; `gh api` placeholders; GitHub MCP `get_file_contents`
