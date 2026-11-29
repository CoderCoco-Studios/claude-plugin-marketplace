---
parent: pr-watch
prefix: PRW-OPEN
---

# pr-open

## Context and Design Philosophy

`/pr-open` (`plugins/pr-watch/skills/pr-open/SKILL.md`) opens a pull request for the current branch and then hands off to the shared watcher described in [../pr-watch-design.md](../pr-watch-design.md). The skill file is the implementation: its eight numbered steps are the instructions Claude follows. It has no code of its own.

Guiding principles visible in the skill:

- **Lightweight and standalone; works in any repo** (SKILL.md:3, README.md:46). It needs only `git`, `gh`, and `bun`, and reads the repo's own default branch and PR template rather than assuming conventions.
- **Never assume.** The base is read from the repo ("never assume `main`", SKILL.md:21). The linked issue is asked for when not found (SKILL.md:45). The title is confirmed with the user (SKILL.md:55).
- **Hard gate on the title.** A non-conforming title is fixed before creation; the skill never creates a PR with one (SKILL.md:53).

## Flow

| Step | Lines | What Claude does |
|------|-------|------------------|
| 1 Preflight | SKILL.md:10-17 | Checks `command -v bun` and `gh auth status`; stops with a fix message if either fails. Same checks as the watcher skill (shared rule 1). |
| 2 Base branch | SKILL.md:19-27 | `gh repo view --json defaultBranchRef,nameWithOwner`. Keeps `nameWithOwner` for Step 7. If `gh stack --help` succeeds and `gh stack view` shows the branch in a stack, the base is the previous layer's branch. |
| 3 Context | SKILL.md:29-38 | In parallel: `git log origin/<base>..HEAD --oneline`, `git diff origin/<base>...HEAD --stat`, `git status --short`, `git rev-parse --abbrev-ref @{upstream}`. Warns on uncommitted work, stops when no commits are ahead, pushes with `git push -u origin HEAD` when there is no upstream. |
| 4 Linked issue | SKILL.md:40-45 | Scans the branch name and the log for `#123`, `fixes #123`, `closes #123`, `issue-123`. A match makes `Closes #N` the body's first line; no match means asking the user. |
| 5 Title | SKILL.md:47-55 | Derives `<type>(<scope>): <summary>` from the log and diff stat, using `$ARGUMENTS` as a hint. Validates against the regex and the length limit, fixes it if needed, and asks the user to confirm. |
| 6 Create | SKILL.md:57-65 | Follows the first PR template found, else writes the fallback body. Runs `gh pr create --base <base> --title "<title>" --body-file <file>` and captures the PR number and URL. |
| 7 Watch | SKILL.md:67-77 | Launches the Monitor tool on `bun run "${CLAUDE_PLUGIN_ROOT}/scripts/watch-pr.ts" <pr-number> --repo <owner/name>`, with `owner/name` from Step 2's `nameWithOwner`. Restates the untrusted-lines rule and points at the pr-watch skill's Step 4 for triage. |
| 8 Reply | SKILL.md:79-81 | Replies with the PR URL and a one-line note that the watcher is running. |

### Title rule

Allowed types: `feat`, `fix`, `refactor`, `docs`, `test`, `chore`, `perf`, `build`, `ci`, `style`, `revert`. A `!` breaking-change marker may follow the type or the scope (`type(scope)!: summary`, `type!: summary`). The title must match

```
^(feat|fix|refactor|docs|test|chore|perf|build|ci|style|revert)(\([^)]+\))?!?: .+$
```

and be under 70 characters (PRW-OPEN-014). The skill today lists the ten types without `revert` and a regex without `!?` (SKILL.md:49, 53).

### PR body

Template lookup order: `.github/pull_request_template.md`, `.github/PULL_REQUEST_TEMPLATE.md`, `docs/pull_request_template.md` (SKILL.md:59). The fallback body is `Closes #N` (if any), a summary of what changed and why, and a test plan as bullets (SKILL.md:59). The body is written to a temporary file, passed with `--body-file`, and the file is deleted once the PR exists (PRW-OPEN-029). The skill today shows only `--body-file <file>` (SKILL.md:62).

### Issue detection edges

- A `(#N)` at the end of a commit subject is the suffix a squash merge appends for the merged PR, not an issue reference, and is ignored (PRW-OPEN-025).
- When the branch name and the commit log yield different issue numbers, the skill asks the user which to link rather than picking one (PRW-OPEN-026).

### Base on the remote

Step 3 runs `git fetch origin <base>` before the `origin/<base>` comparisons so a stale remote-tracking ref cannot add or hide commits (PRW-OPEN-028). When the base is a stack layer that has no remote branch, the skill stops and tells the user to push the base branch first (PRW-OPEN-027); a PR cannot target a base that does not exist on GitHub.

### Watcher repo

Step 7 passes the `owner/name` parsed from the URL `gh pr create` prints, per shared rule 4 in [../pr-watch-design.md](../pr-watch-design.md) (PRW-OPEN-024). The skill today passes `nameWithOwner` from Step 2's `gh repo view` (SKILL.md:24, 27, 72).

## Decisions & Alternatives

| Decision | Chosen | Alternatives Considered | Rationale |
|----------|--------|------------------------|-----------|
| Base branch source | Repo default branch from `gh repo view`, or previous stack layer | Hard-coded `main`; current branch's upstream tracking base | Stated at SKILL.md:21: "never assume `main`". Stack support matches the `gh stack` workflow the author uses. |
| Base branch in a fork clone | Keep `defaultBranchRef` from `gh repo view` of the clone's repo (PRW-OPEN-003) | Read the upstream repo's default branch | A fork's default branch almost always matches upstream's; when it does not, the user sees the base in the confirmation and the created PR. Resolving the upstream repo adds a lookup for a rare edge. |
| Title convention | Conventional Commits with a fixed type list and a 70-character limit | Free-form titles; the repo's own lint config | [inferred] Squash-merge titles become commit subjects; the type list matches common Conventional Commits presets. |
| Title confirmation | Always ask the user before `gh pr create` | Create directly | [inferred] A PR is visible to others; a wrong title is cheap to fix before creation, awkward after. |
| Issue detection | Pattern scan of branch name and log, else ask | Always ask; never link | [inferred] Covers the common naming conventions without a GitHub search. |
| Body source | Repo PR template first, else a fixed three-part body | Always the fixed body | [inferred] Respects repo conventions when they exist ("works in any repo", SKILL.md:3). |
| Push timing | Push only when no upstream exists, before Step 6 | Always push; never push | [inferred] `gh pr create` needs the branch on the remote. |
| Watcher repo | `owner/name` parsed from the URL `gh pr create` prints | `nameWithOwner` from `gh repo view` | From a fork clone, `gh repo view` can name the fork while the PR lives upstream; the PR URL names the repo the PR lives in. Shared rule 4 in the sub-HLD. |
| Squash-merge suffix | A trailing `(#N)` on a commit subject is not a linked issue | Treat every `#N` as an issue | The suffix names an already-merged PR, not an issue the new PR resolves. |
| Conflicting issue numbers | Ask the user which to link | Pick the branch name's number; link all | Follows "never assume". |
| Unpushed stack base | Stop and tell the user to push the base branch | Fall back to the default branch; push the base automatically | A PR needs its base on the remote; pushing another branch is the user's call. |
| Remote base freshness | `git fetch origin <base>` before comparing | Compare against the existing remote-tracking ref | A stale `origin/<base>` shows extra or missing commits. |
| Body file | Temporary file, deleted after creation | Unspecified path; leave the file behind | Keeps the working tree clean and avoids committing the body by accident. |
| Title regex edges | Allow `!` and the `revert` type | Reject them | Both are part of Conventional Commits; a valid breaking-change or revert title should pass the gate unchanged. |
| Triage guidance | Pointer to the pr-watch skill's Step 4 | Repeat the line table here | [inferred] One table to maintain. |

## Open Questions & Future Decisions

### Deferred

1. **Skill listing shows no description.** In a Claude Code session's skill listing, `pr-watch:pr-open` appears without a description while `pr-watch:pr-watch` shows one, though both have a frontmatter `description` (SKILL.md:3). Cause unknown; see PRW-OPEN-023.

## References

- Skill: `plugins/pr-watch/skills/pr-open/SKILL.md`
- Specs: [pr-open-specs.md](pr-open-specs.md)
- Parent: [../pr-watch-design.md](../pr-watch-design.md)
- Sibling: [../watcher/watcher-design.md](../watcher/watcher-design.md). pr-open launches the watcher this segment does not own.
- External: GitHub CLI `gh repo view`, `gh pr create`, `gh stack` extension; Conventional Commits
