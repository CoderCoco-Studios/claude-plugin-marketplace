import { expect, test } from 'bun:test';
import { realpathSync } from 'node:fs';
import { GitHubCli } from '../src/lib/github-cli.ts';
import type { Run } from '../src/lib/run.ts';
import { TemplateDiscovery } from '../src/lib/template-discovery.ts';

const discovery = (run: Run, cwd = '/nowhere') => new TemplateDiscovery(new GitHubCli(run), run, cwd);
const discoverRemote = (repo: string, run: Run) => discovery(run).remote(repo);
const discover = (repo: string, cwd: string, run: Run) => discovery(run, cwd).discover(repo);
const listLocalTemplates = (root: string) => TemplateDiscovery.listLocal(root);
import { defaultRun } from '../src/lib/run.ts';
import { BUG_YML, CONFIG_YML, fail, fakeRun, fixtureRepo, ok, tmp } from './helpers.ts';

const listing = (repo: string, names: string[]) =>
  ok(JSON.stringify([...names.map((n) => ({ type: 'file', name: n, path: `.github/ISSUE_TEMPLATE/${n}` })), { type: 'dir', name: 'sub', path: '.github/ISSUE_TEMPLATE/sub' }]));

test('discoverRemote: dir listing + legacy files; 404 is empty, other errors fail', async () => {
  const run = fakeRun({
    'gh api repos/o/r/contents/.github/ISSUE_TEMPLATE': listing('o/r', ['bug.yml', 'config.yml', 'notes.txt']),
    'gh api repos/o/r/contents/ISSUE_TEMPLATE.md': ok('ISSUE_TEMPLATE.md\n'),
  });
  expect(await discoverRemote('o/r', run)).toEqual({
    ok: true,
    templates: [
      { repo: 'o/r', path: '.github/ISSUE_TEMPLATE/bug.yml' },
      { repo: 'o/r', path: '.github/ISSUE_TEMPLATE/config.yml' },
      { repo: 'o/r', path: 'ISSUE_TEMPLATE.md' },
    ],
  });
  expect(await discoverRemote('o/r', fakeRun({ 'gh api repos/o/r': ok('o/r') }))).toEqual({ ok: true, templates: [] });
  const bad = await discoverRemote('o/r', fakeRun({ 'gh api repos/o/r/contents/.github/ISSUE_TEMPLATE': fail('HTTP 401: Bad credentials') }));
  expect(bad.ok).toBe(false);
  if (!bad.ok) expect(bad.error).toContain('Bad credentials');
  // A missing gh binary must be a failure, not "no templates" (fail closed).
  const missing = await discoverRemote('o/r', fakeRun({ 'gh api': { code: 127, stdout: '', stderr: 'Executable not found in $PATH: "gh"' } }));
  expect(missing.ok).toBe(false);
});

test('discoverRemote: finds a differently cased .github/issue_template folder', async () => {
  const run = fakeRun({
    'gh api repos/o/r/contents/.github': ok(JSON.stringify([{ type: 'dir', name: 'issue_template', path: '.github/issue_template' }])),
    'gh api repos/o/r/contents/.github/issue_template': ok(JSON.stringify([{ type: 'file', name: 'bug.yml', path: '.github/issue_template/bug.yml' }])),
  });
  expect(await discoverRemote('o/r', run)).toEqual({ ok: true, templates: [{ repo: 'o/r', path: '.github/issue_template/bug.yml' }] });
});

test('listLocalTemplates is case-insensitive and finds legacy files', () => {
  const root = fixtureRepo({ '.github/issue_template/Bug.yml': BUG_YML, '.github/issue_template/config.yml': CONFIG_YML, 'docs/ISSUE_TEMPLATE.md': 'x', 'README.md': 'x' });
  expect(listLocalTemplates(root)).toEqual(['.github/issue_template/Bug.yml', '.github/issue_template/config.yml', 'docs/ISSUE_TEMPLATE.md']);
  expect(listLocalTemplates(tmp())).toEqual([]);
});

test('discover: remote templates win', async () => {
  const run = fakeRun({ 'gh api repos/o/r/contents/.github/ISSUE_TEMPLATE': listing('o/r', ['a.md']) });
  expect(await discover('o/r', '/nowhere', run)).toEqual({ ok: true, source: 'remote', templates: [{ repo: 'o/r', path: '.github/ISSUE_TEMPLATE/a.md' }] });
});

test('discover: falls back to the org .github repo when the repo has none', async () => {
  const run = fakeRun({ 'gh api repos/o/r': ok('o/r'), 'gh api repos/o/.github/contents/.github/ISSUE_TEMPLATE': listing('o/.github', ['bug.yml']) });
  expect(await discover('o/r', '/nowhere', run)).toEqual({ ok: true, source: 'org', templates: [{ repo: 'o/.github', path: '.github/ISSUE_TEMPLATE/bug.yml' }] });
  // The org `.github` repo 404s entirely: that just means no org templates → allow.
  expect(await discover('o/r', '/nowhere', fakeRun({ 'gh api repos/o/r': ok('o/r') }))).toEqual({ ok: true, source: 'none', templates: [] });
});

test('discover: a target repo that 404s is a failure (fail closed), not "no templates"', async () => {
  const d = await discover('o/typo', '/nowhere', fakeRun({}));
  expect(d).toEqual({ ok: false, repoMissing: true, error: 'repo o/typo not found or not accessible (private, or a typo?)' });
  // Repo existence check failing for another reason is also a failure.
  const e = await discoverRemote('o/r', fakeRun({ 'gh api repos/o/r': fail('HTTP 502: Bad Gateway') }));
  expect(e.ok).toBe(false);
});

test('discover: remote failure falls back to a local checkout of that repo', async () => {
  const root = fixtureRepo({ '.github/ISSUE_TEMPLATE/bug.yml': BUG_YML, '.github/ISSUE_TEMPLATE/config.yml': CONFIG_YML });
  const run = fakeRun({ 'gh api': fail() }, defaultRun);
  const d = await discover('acme/widgets', root, run);
  expect(d).toEqual({
    ok: true,
    source: 'local',
    localRoot: realpathSync(root),
    templates: [
      { repo: 'acme/widgets', path: '.github/ISSUE_TEMPLATE/bug.yml' },
      { repo: 'acme/widgets', path: '.github/ISSUE_TEMPLATE/config.yml' },
    ],
  });
  // A checkout of a different repo does not count.
  const other = await discover('someone/else', root, run);
  expect(other.ok).toBe(false);
  if (!other.ok) expect(other.error).toContain('no local checkout');
});
