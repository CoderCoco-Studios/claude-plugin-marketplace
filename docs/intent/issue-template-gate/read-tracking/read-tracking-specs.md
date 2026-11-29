# Read Tracking Specs

Specs for recognising and recording template reads on `PostToolUse`: `src/track.ts`, `BashCommand.templateReads` and its helpers in `src/lib/bash-command.ts`, GitHub file URL parsing in `src/lib/templates.ts`, and the read methods of `src/lib/session-store.ts`. Design: [read-tracking-design.md](read-tracking-design.md).

## Scope

- [x] **ITG-READ-001**: The issue-template-gate read tracker shall record template reads only from `PostToolUse` input for the tools `Read`, `Bash`, `WebFetch`, and names matching `^mcp__.*github.*__get_file_contents$`.
- [x] **ITG-READ-002**: When the read tracker recognises template reads in a tool call, it shall append one `read` event `{repo, path}` per read to the session state.

## Read tool

- [x] **ITG-READ-003**: When a `Read` tool call's `file_path`, resolved against the call's `cwd`, lies inside a git checkout and its path relative to the checkout toplevel (with symlinks in its directory resolved) is an issue template, the read tracker shall record a read of that path for every distinct GitHub repo among the checkout's remotes.
- [x] **ITG-READ-004**: If a `Read` tool call has a numeric `offset` greater than 1, or a numeric `limit` smaller than the file's line count, or a numeric `limit` for a file that cannot be read, then the read tracker shall not record a read for it.

## Bash local reads

- [x] **ITG-READ-005**: When a top-level Bash simple command's first word has basename `cat`, `head`, `tail`, `less`, `more`, `bat`, `batcat`, `sed`, `awk`, `gawk`, `jq`, `yq`, or `base64`, the read tracker shall treat each non-flag argument (other than the value of a `head`/`tail` `-n`, `-c`, `--lines`, or `--bytes` flag) as a file operand resolved against the directory in effect after earlier `cd` commands.
- [x] **ITG-READ-006**: When a Bash read-verb file operand contains `*`, `?`, or `[`, the read tracker shall expand it as a glob against the directory in effect (or `/` when absolute), including dotfiles and matching files only.
- [x] **ITG-READ-007**: When a resolved Bash read-verb file operand contains `issue_template` (any case) and is an issue template in its git checkout, the read tracker shall record a read of it for every distinct GitHub repo among the checkout's remotes.
- [x] **ITG-READ-008**: The read tracker shall not count Bash commands other than the read verbs of ITG-READ-005 as reading a local file, including `ls` and `find`.
- [x] **ITG-READ-009**: When a Bash `head` or `tail` reads a template, the read tracker shall count it only if the file's line count is at most the lines shown: 10 by default, or the value of `-n N`, `-nN`, `--lines N`, `--lines=N`, or `-N`.
- [x] **ITG-READ-010**: When a Bash `tail` uses `-n +K`, the read tracker shall count the read when K is at most 1 and not count it otherwise.
- [x] **ITG-READ-011**: If a Bash `head` or `tail` uses a byte limit (`-c`, `-cN`, `--bytes`, or `--bytes=N`), then the read tracker shall not count it as reading any file.
- [x] **ITG-READ-012**: If a Bash `sed` has a flag cluster containing `n`, `--quiet`, `--silent`, or a `<digits>q` argument, then the read tracker shall not count it as reading any file.
- [x] **ITG-READ-013**: If a top-level Bash simple command's stdout is redirected to `/dev/null` with `>`, `>>`, `1>`, `1>>`, `&>`, or `&>>`, then the read tracker shall not count any read in that simple command.

## Bash remote reads

- [x] **ITG-READ-014**: When a top-level Bash simple command is `gh api` with effective method GET and a cleaned endpoint `repos/<owner>/<repo>/contents/<path>` whose URL-decoded `<path>` is an issue template, the read tracker shall record a read of `<path>` for `<owner>/<repo>`.
- [x] **ITG-READ-015**: If a Bash `gh api` contents call includes `--silent`, or a `-q`, `--jq`, `-t`, or `--template` filter (separate, `=`-joined, or attached) whose expression does not contain the word `content`, then the read tracker shall not count it as a read.
- [x] **ITG-READ-016**: When a Bash `gh api` contents read uses `{owner}` or `{repo}` placeholders, the read tracker shall fill them from the `GH_REPO` in effect in the command (a prefix assignment, or an earlier `export` or bare assignment), else from the default repo of the command's directory, and record nothing when neither yields a repo.
- [x] **ITG-READ-017**: When a top-level Bash `curl` or `wget` command has an argument that is a GitHub file URL (`github.com/<owner>/<repo>/blob|raw/<ref>/<path>` or `raw.githubusercontent.com/<owner>/<repo>/<ref>/<path>`) whose path is an issue template, the read tracker shall record a read of that path for `<owner>/<repo>`.

## Gaps

- [ ] **ITG-READ-018**: If a top-level Bash simple command's stdout is redirected to a file other than `/dev/null` (`>`, `>>`, `1>`, `&>`, or a tool's own output flag such as `curl -o`), then the read tracker shall not count any read in that simple command.
- [ ] **ITG-READ-019**: If a Bash `sed` command edits in place (`-i`, `-i<suffix>`, or `--in-place`), then the read tracker shall not count it as reading any file.
- [ ] **ITG-READ-020**: When a Bash `gh api` contents read uses `{owner}` or `{repo}` placeholders and the command sets no `GH_REPO`, the read tracker shall fill them from the hook process's `GH_REPO` environment variable before falling back to the default repo of the command's directory.

## Accepted edge cases

- [x] **ITG-READ-024**: When a read verb of ITG-READ-005 reads a template and its stdout is piped into another command, the read tracker shall count the read as if the output were not piped.
- [D] **ITG-READ-025**: The read tracker shall record template reads made inside `bash -c`, `sh -c`, `eval`, or `$(…)`/backtick command substitutions.
- [x] **ITG-READ-026**: When the read tracker records a read of a template in a local checkout, it shall credit it to every distinct GitHub repo among the checkout's remotes, including remotes that are neither the fork nor the upstream of the repo later targeted by a create.

## Documentation

- [ ] **ITG-READ-023**: The issue-template-gate `README.md` shall list every read verb of ITG-READ-005, including `batcat` and `gawk`, where it describes what counts as reading.

## WebFetch and MCP

- [x] **ITG-READ-021**: When a `WebFetch` tool call's `url` is a GitHub file URL (as in ITG-READ-017) whose path is an issue template, the read tracker shall record a read of that path for the URL's `<owner>/<repo>`.
- [x] **ITG-READ-022**: When a GitHub MCP `get_file_contents` tool call has string `owner`, `repo`, and `path` inputs and `path` is an issue template, the read tracker shall record a read of `path` for `<owner>/<repo>`.
