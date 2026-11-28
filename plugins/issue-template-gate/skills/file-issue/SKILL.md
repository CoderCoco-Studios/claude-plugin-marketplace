---
name: file-issue
description: Use when filing a GitHub issue — "open an issue", "file a bug", "create an issue for this", `gh issue create` — or when issue-template-gate blocked an issue create. Finds and reads every issue template of the target repo (including config.yml), picks the best fit, and fills it in with its labels, assignees, and title prefix.
---

# File an issue from the repo's templates

The `issue-template-gate` hooks block issue creation until every template of the target repo has been read in this session. This skill is how to satisfy that properly: read them, choose one, and follow it.

## Step 1: Find the templates

If the gate already blocked a create, its message lists every unread template with a ready-to-run read command — use that list.

Otherwise determine the target repo (`-R owner/repo`, else `gh repo view --json nameWithOwner -q .nameWithOwner`) and list its templates on the default branch:

```bash
gh api repos/<owner>/<repo>/contents/.github/ISSUE_TEMPLATE --jq '.[] | select(.type=="file") | .path'
```

Also check the legacy single files `.github/ISSUE_TEMPLATE.md`, `ISSUE_TEMPLATE.md`, and `docs/ISSUE_TEMPLATE.md`. If the repo has none, GitHub uses the org's `<owner>/.github` repo; check there. In a local checkout, `.github/ISSUE_TEMPLATE/` works too, but the default branch is authoritative.

## Step 2: Read all of them

Read every template, including `config.yml` (it holds `blank_issues_enabled` and contact links). Use the Read tool for local files, or:

```bash
gh api -H "Accept: application/vnd.github.raw" repos/<owner>/<repo>/contents/<path>
```

`ls` and `find` do not count as reading.

## Step 3: Pick one

Choose the template that best fits the issue and say which one in a single line (e.g. `Using template: bug_report.yml`). If none fits and `config.yml` sets `blank_issues_enabled: false`, ask the user how to proceed instead of guessing. If a contact link fits better (e.g. security reports, support questions), tell the user instead of filing.

## Step 4: Fill it in

- **Markdown templates** (`.md`): keep the headings and section order; replace placeholder text; drop the HTML comments (`<!-- ... -->`).
- **YAML issue forms** (`.yml`/`.yaml`): write each `body` field as `### <label>` followed by its answer. Fill every field with `validations.required: true`. For a dropdown, use one of the listed options.
- **Checkbox groups**: render every option as a task-list item (`- [x] <label>` or `- [ ] <label>`). Each option with `required: true` (under `attributes.options[]`) must be addressed; check one only when it is actually true. If you can't tell whether a required confirmation holds, ask the user rather than ticking it.
- Apply the template's front matter / top-level keys: `labels` → `--label` (one per label), `assignees` → `--assignee`, `title` → use it as the title prefix.

Pass the body with `--body-file` or a quoted heredoc so formatting survives.

## Step 5: If none fits

When no template fits and blank issues are allowed, write the issue in your own format: a clear title, a short summary, and the sections a reader needs (context, steps to reproduce or proposal, expected vs actual). Mention in one line that no template fit.

If the gate cannot discover templates (network or auth failure), it blocks; tell the user why. Only the user can override it, by replying `issue-gate: override` (optionally with `owner/repo`) — never attempt to bypass it yourself.
