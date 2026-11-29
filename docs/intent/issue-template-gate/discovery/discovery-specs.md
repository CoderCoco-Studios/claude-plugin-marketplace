# Discovery Specs

Specs for deciding which issue templates a target repo requires: template path rules (`src/lib/templates.ts`), remote, local, and org discovery (`src/lib/template-discovery.ts`, `src/lib/github-cli.ts`), and the per-session discovery cache (`src/gate.ts`, `src/lib/session-store.ts`). Design: [discovery-design.md](discovery-design.md).

## Template path rules

- [x] **ITG-DISC-001**: The issue-template-gate plugin shall treat a repo-relative path as an issue template when, after converting `\` to `/`, collapsing repeated `/`, stripping leading `./` and `/`, and lower-casing, it matches `.github/issue_template/<name>.md`, `.yml`, or `.yaml` with no further `/` in `<name>`, or equals `.github/issue_template.md`, `issue_template.md`, or `docs/issue_template.md`.
- [x] **ITG-DISC-002**: The issue-template-gate plugin shall identify a template by the key `<owner/repo lower-cased>|<normalised path>`, using the normalisation of ITG-DISC-001.

## Remote discovery

- [x] **ITG-DISC-024**: When discovering the templates of a repo R remotely, the gate shall list `gh api repos/R/contents/.github/ISSUE_TEMPLATE` in parallel with its legacy-file lookups (ITG-DISC-022).
- [x] **ITG-DISC-004**: When the remote `.github/ISSUE_TEMPLATE` listing of repo R returns HTTP 404, the gate shall list `gh api repos/R/contents/.github` and, if it holds a directory entry whose name lower-cased is `issue_template`, list that directory as R's template folder.
- [x] **ITG-DISC-005**: When listing a remote template folder, the gate shall count as templates only entries of type `file` whose `path` is an issue template per ITG-DISC-001, ignoring subdirectories.
- [x] **ITG-DISC-006**: When a remote legacy-file lookup succeeds, the gate shall count the path `gh` printed, or the looked-up legacy path when the output is empty, as a template.
- [x] **ITG-DISC-007**: The gate shall treat a `gh` result as "not found" only when its exit code is not 127 and its stderr contains the word `HTTP 404`; every other non-zero result, including a timeout (124) and a missing `gh` (127), is a failure.
- [x] **ITG-DISC-008**: If any remote folder, `.github`, or legacy-file lookup for repo R fails other than with "not found", then remote discovery of R shall fail with `gh api <endpoint> failed: <first stderr line, at most 300 characters>`, or `exit <code>` when stderr is empty.
- [ ] **ITG-DISC-021**: When the gate calls `gh api repos/R/contents/<path>`, it shall URL-encode each `/`-separated segment of `<path>`.
- [ ] **ITG-DISC-022**: When discovering the templates of a repo R remotely, the gate shall find each of the legacy files `.github/ISSUE_TEMPLATE.md`, `ISSUE_TEMPLATE.md`, and `docs/ISSUE_TEMPLATE.md` at any letter case of its directory and file names, as local discovery does (ITG-DISC-011).
- [x] **ITG-DISC-009**: When remote discovery of repo R finds zero templates, the gate shall run `gh api repos/R --jq .full_name`, and report R as missing with `repo R not found or not accessible (private, or a typo?)` when that call returns "not found".

## Local fallback

- [x] **ITG-DISC-010**: If remote discovery of repo R fails for a reason other than R being missing, then the gate shall look for the git toplevel of the create's directory and use it as a local source only when one of that checkout's GitHub remotes equals R case-insensitively.
- [x] **ITG-DISC-011**: When discovering templates in a local checkout, the gate shall find, each at any letter case, every file directly in `.github/issue_template/` that is an issue template per ITG-DISC-001, plus `.github/issue_template.md`, `issue_template.md`, and `docs/issue_template.md`.
- [x] **ITG-DISC-012**: If reading a directory during local discovery fails with an error other than ENOENT or ENOTDIR, then discovery shall fail with the remote error followed by `(local fallback: could not scan <dir>: <message>)` instead of returning a partial list.
- [x] **ITG-DISC-013**: If remote discovery of repo R fails, R is not missing, and no matching local checkout with at least one template exists, then discovery shall fail with the remote error followed by ` (no local checkout of this repo under cwd)` or ` (local checkout has no templates)`.

## Org fallback

- [x] **ITG-DISC-014**: When remote discovery of repo `<owner>/<name>` succeeds with zero templates and `<name>` lower-cased is not `.github`, the gate shall discover `<owner>/.github` remotely and, if it has templates, report them keyed under `<owner>/.github` with source `org`.
- [x] **ITG-DISC-015**: When org-fallback discovery finds `<owner>/.github` missing or without templates, the gate shall report that the target repo has no templates.
- [x] **ITG-DISC-016**: If org-fallback discovery of `<owner>/.github` fails other than by the repo being missing, then discovery shall fail with `org fallback: <error>`.
- [x] **ITG-DISC-017**: When remote discovery of a repo named `.github` (any case) succeeds with zero templates, the gate shall report that it has no templates without any org fallback.

## Discovery cache

- [x] **ITG-DISC-018**: When discovery of a repo succeeds (sources remote, local, org, or none), the gate shall append a `discover` event holding the repo and the result to the session state.
- [x] **ITG-DISC-019**: When the gate needs discovery for a repo and the session state holds a `discover` event for that repo (compared case-insensitively) younger than 600 000 ms, the gate shall use the newest such result without running any `gh` or `git` subprocess.
- [x] **ITG-DISC-020**: The gate shall not cache a failed discovery.
- [x] **ITG-DISC-023**: The gate shall key the discovery cache by target repo only, so that a cached result of any source (including a `local` result and its checkout root) is reused for that repo from any working directory while it is younger than 600 000 ms.
