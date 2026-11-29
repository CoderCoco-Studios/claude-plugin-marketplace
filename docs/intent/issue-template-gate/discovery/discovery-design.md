---
parent: issue-template-gate
prefix: ITG-DISC
---

# Discovery

## Context and Design Philosophy

Discovery answers: which issue templates does a repo require? The gate calls it once per create whose target repo is known and that no override cleared (gate.ts:126-130). The result is a list of `{repo, path}` templates, the source they came from, and, for a local source, the checkout root (template-discovery.ts:11-24).

Guiding principles visible in the code:

- **The default branch is authoritative.** Templates come from `gh api …/contents` first; a local checkout is a fallback only (README.md:31, SKILL.md:20).
- **Follow GitHub's rules.** The same paths GitHub recognises, including `config.yml` and the legacy single files, and the org `.github` repo when the repo has none (README.md:29-31).
- **"Absent" means `HTTP 404` and nothing else.** A missing `gh` binary, an auth error, or a timeout must not read as "no templates", or discovery would fail open (github-cli.ts:12-18).
- **A repo `gh` cannot see is an error, not template-less** (template-discovery.ts:66-67).

## Template path rules (src/lib/templates.ts)

`normalizePath` (10-13) converts backslashes to `/`, collapses repeated slashes, strips leading `./` and `/`, and lower-cases. `isTemplatePath` (15-19) is true when the normalised path matches `^\.github/issue_template/[^/]+\.(md|ya?ml)$` (8) or equals one of `LEGACY_PATHS` lower-cased: `.github/ISSUE_TEMPLATE.md`, `ISSUE_TEMPLATE.md`, `docs/ISSUE_TEMPLATE.md` (5-7). `config.yml` in the template folder is a template. Nested folders are not. `templateKey(repo, path)` is `<repo lower-case>|<normalised path>` (21-24), the identity the gate compares reads against.

These rules are shared: read-tracking applies the same `isTemplatePath` to what Claude read, and the gate compares `templateKey`s.

## Discovery order (TemplateDiscovery.discover, template-discovery.ts:63-91)

```mermaid
flowchart TD
  R["remote(repo)"] -->|repoMissing| M["fail: repo missing"]
  R -->|other failure| L["localCheckout(repo, cwd)"]
  L -->|checkout with templates| LOK["ok: local"]
  L -->|scan error| LF["fail: remote error + local scan error"]
  L -->|none / empty| F["fail: remote error + suffix"]
  R -->|templates| ROK["ok: remote"]
  R -->|zero templates| N{"repo name is .github?"}
  N -->|yes| NONE["ok: none"]
  N -->|no| O["remote(owner/.github)"]
  O -->|templates| OOK["ok: org (keyed under owner/.github)"]
  O -->|zero, or repo missing| NONE
  O -->|other failure| OF["fail: org fallback: …"]
```

### Remote (template-discovery.ts:97-147)

Four `gh` calls run in parallel today (102-105; ITG-DISC-024 keeps the folder listing, ITG-DISC-022 governs the legacy lookups): `gh api repos/R/contents/.github/ISSUE_TEMPLATE` and, for each legacy path, `gh api repos/R/contents/<path> --jq .path` (github-cli.ts:25-28).

- **Folder, case variants.** When the folder lookup 404s, `gh api repos/R/contents/.github` is listed and searched for a `dir` entry whose name lower-cased is `issue_template` (110-121, 149-159). If found, that folder is listed instead. A non-404 failure of either call fails remote discovery.
- **Folder entries.** Entries with `type: "file"` whose `path` passes `isTemplatePath` are templates (122-133). Subfolders are ignored. Unparseable JSON fails (124-128).
- **Legacy files.** A successful lookup adds the path `gh` printed, or the legacy path when output is empty (136-140). A non-404 failure fails remote discovery. These lookups use the exact-case paths in `LEGACY_PATHS` today, so a differently cased legacy file is not found remotely.
- **Legacy files at any case (ITG-DISC-022; not yet in code).** Remote legacy lookups find each legacy file at any letter case, as local discovery does and as README.md:29 says, so `.github/issue_template.md` or `Docs/ISSUE_TEMPLATE.md` on the default branch is required like the exact-case spelling. Listing the parent directory (root, `.github`, `docs`) and matching names case-insensitively is one way; the spec fixes the behaviour, not the calls.
- **Zero templates.** `gh api repos/R --jq .full_name` (github-cli.ts:30-33) separates a missing repo (404 → `repoMissing`, error `repo R not found or not accessible (private, or a typo?)`, 27, 141-145) from a template-less one.
- **Path encoding (ITG-DISC-021; not yet in code).** `GitHubCli.contents` interpolates the path as is (github-cli.ts:27), so a path with a space or `#` breaks the call and discovery fails closed. Each path segment is to be URL-encoded.
- **Errors.** `gh api <endpoint> failed: <first stderr line, at most 300 chars>` or `exit <code>` when stderr is empty (98-101; github-cli.ts:20-23).

`GitHubCli.isNotFound` (github-cli.ts:16-18) is true only when the exit code is not 127 and stderr contains the word `HTTP 404`. A timeout (124) or a missing `gh` (127) is a failure.

### Local fallback (template-discovery.ts:68-80, 161-196)

Used only when remote discovery fails for a reason other than a missing repo. `localCheckout` finds the git toplevel of the create's directory (`git -C <cwd> rev-parse --show-toplevel`) and accepts it only if one of its GitHub remotes equals the target repo case-insensitively (161-167). `listLocal` (170-196) finds, each at any letter case: files in `.github/issue_template/` passing `isTemplatePath` (sorted), `.github/issue_template.md`, `issue_template.md`, and `docs/issue_template.md`. A directory read error other than `ENOENT`/`ENOTDIR` throws (31-39), and discovery fails rather than return a partial list (71-76), because a partial list would let fewer reads satisfy the gate. No matching checkout, or a checkout with no templates, fails with the remote error plus ` (no local checkout of this repo under cwd)` or ` (local checkout has no templates)` (80).

### Org fallback (template-discovery.ts:84-90)

When the repo has zero templates and is not itself named `.github` (case-insensitive), `remote(<owner>/.github)` runs. Templates found there are keyed under `<owner>/.github`, so Claude must read them from that repo (gate.ts:145-147). A missing org repo means `none`. Any other org failure fails discovery with `org fallback: <error>`. The org path never uses a local checkout.

## Discovery cache (gate.ts:111-118, session-store.ts:171-186)

`IssueGate.discover` looks for the newest `discover` event in the session state whose repo matches case-insensitively and whose age is under `DISCOVER_TTL_MS = 600 000` ms (gate.ts:13; session-store.ts:172-181). A hit is returned without any `gh`/`git` call. A successful result of any source, `none` included, is appended as `{t: 'discover', repo, ts, result}` (session-store.ts:184-186). Failures are not cached, so a failed discovery retries on the next create. The key is the repo only; the directory the result was found from is not part of it, so a `local` result and its `localRoot` are reused for that repo from any directory, and after `gh` recovers, for up to 10 minutes (ITG-DISC-023). Templates rarely change within 10 minutes, and keying by directory would repeat `gh` calls for every directory Claude works from.

## Decisions & Alternatives

| Decision | Chosen | Alternatives Considered | Rationale |
|----------|--------|------------------------|-----------|
| Primary source | Default branch via `gh api …/contents` | Local checkout first; `git show origin/HEAD:` | README.md:31, SKILL.md:20: the default branch is authoritative. |
| Local fallback trigger | Non-404 remote failure only, and only for a checkout whose remotes include the repo | Always merge local; any checkout under cwd | template-discovery.test.ts:73-90. [inferred] An unrelated checkout's templates must not satisfy another repo's gate. |
| Absent detection | Only `HTTP 404` from `gh` (exit ≠ 127) | Any non-zero exit | github-cli.ts:12-15: anything else would fail open. |
| Missing repo | Fail closed | Treat as template-less | template-discovery.ts:66, README.md:31: private repos, no access, or a typo must not slip through. |
| Partial local scan | Fail | Return what was read | template-discovery.ts:74: a partial list could let one read satisfy the gate. |
| Case-variant folder | One extra `.github` listing after a 404 | Always list `.github` | Comment at template-discovery.ts:111. [inferred] Saves a call in the common case. |
| Cache | Per session, per repo, 10 minutes, successes only | No cache; cache failures | gate.ts:111. Avoids repeated `gh` calls while Claude reads and retries; failures stay retryable. |
| Cache key | Repo only, reused across directories | Key by repo and directory; exclude `local` results | A repo's templates do not depend on the directory Claude runs from; the 10-minute bound limits how long a local list can stand in for the default branch. |
| Remote legacy-file case | Case-insensitive, like local discovery | Keep exact-case lookups and narrow README.md:29 instead | GitHub users commit these files at varied case; a missed legacy template is a template Claude never has to read. |
| Contents paths | URL-encode each path segment | Interpolate as is | An unencoded space or `#` breaks the call and fails discovery for a valid template. |

## Open Questions & Future Decisions

### Deferred

1. **Org templates and a local fallback.** The org repo is only ever discovered remotely (template-discovery.ts:86). With `gh` down and no local templates, a repo that relies on org templates fails discovery rather than using a local checkout of `<owner>/.github`. Consistent with fail closed; noted.
2. **SKILL.md and case variants.** `/file-issue` Step 1 (SKILL.md:14-20) lists only `.github/ISSUE_TEMPLATE`; discovery also finds differently cased folders. The deny message lists the actual paths, so Claude is not misled once blocked.

## References

- Code: `src/lib/template-discovery.ts`, `src/lib/github-cli.ts:1-33` (`isNotFound`, `firstLine`, `contents`, `repoInfo`), `src/lib/templates.ts:1-24`, `src/gate.ts:13, 111-118`, `src/lib/session-store.ts:171-186`
- Specs: [discovery-specs.md](discovery-specs.md)
- Parent: [../issue-template-gate-design.md](../issue-template-gate-design.md)
- Siblings: gate (calls `discover`, builds read commands from the result), read-tracking (shares `isTemplatePath` and `templateKey`), detection (owns `repoView`/`repoFromNodeId` in `github-cli.ts`, and `git-checkout.ts`, which `localCheckout` uses)
- External: GitHub issue template locations and the org `.github` default-files repo; REST `GET /repos/{owner}/{repo}/contents/{path}`
