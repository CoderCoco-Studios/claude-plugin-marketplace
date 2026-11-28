import { expect, test } from 'bun:test';
import { realpathSync, symlinkSync } from 'node:fs';
import { defaultRun } from '../src/lib/run.ts';
import { GitCheckout } from '../src/lib/git-checkout.ts';
import { GitHubCli } from '../src/lib/github-cli.ts';
import { normalizeRepo, parseGithubRemote, resolvePlaceholders } from '../src/lib/repo-name.ts';
import type { Run } from '../src/lib/run.ts';

const defaultRepo = (dir: string, run: Run) => new GitCheckout(run, dir).defaultRepo(new GitHubCli(run));
import { fail, fakeRun, fixtureRepo, ok, tmp } from './helpers.ts';

test('parseGithubRemote handles ssh, scp, https, .git suffix; rejects others', () => {
  expect(parseGithubRemote('git@github.com:o/r.git')).toBe('o/r');
  expect(parseGithubRemote('https://github.com/o/r')).toBe('o/r');
  expect(parseGithubRemote('ssh://git@github.com/o/r.git/')).toBe('o/r');
  expect(parseGithubRemote('https://gitlab.com/o/r')).toBeNull();
});

test('normalizeRepo accepts O/R, HOST/O/R, URLs', () => {
  expect(normalizeRepo('o/r')).toBe('o/r');
  expect(normalizeRepo('github.com/o/r')).toBe('o/r');
  expect(normalizeRepo('https://github.com/o/r.git')).toBe('o/r');
  expect(normalizeRepo('nope')).toBeNull();
  expect(normalizeRepo(null)).toBeNull();
});

test('GitCheckout on a fixture repo with origin + upstream', async () => {
  const root = fixtureRepo({ 'a.txt': 'x' }, { origin: 'git@github.com:me/widgets.git', upstream: 'https://github.com/acme/widgets', other: 'https://gitlab.com/x/y' });
  const co = new GitCheckout(defaultRun, root);
  expect(await co.toplevel()).toBe(realpathSync(root));
  expect(await co.remotes()).toEqual([
    { name: 'origin', repo: 'me/widgets' },
    { name: 'upstream', repo: 'acme/widgets' },
  ]);
  expect(await co.githubRepos()).toEqual(['me/widgets', 'acme/widgets']);
  expect(await co.relativePath(`${realpathSync(root)}/a.txt`)).toEqual({ top: realpathSync(root), rel: 'a.txt' });
  expect(await new GitCheckout(defaultRun, tmp()).toplevel()).toBeNull();
});

test('GitCheckout.relativePath follows a symlinked directory to the real toplevel', async () => {
  const root = fixtureRepo({ '.github/ISSUE_TEMPLATE/bug.yml': 'x' });
  const link = `${tmp()}/link`;
  symlinkSync(root, link);
  const co = new GitCheckout(defaultRun, `${link}/.github/ISSUE_TEMPLATE`);
  expect(await co.relativePath(`${link}/.github/ISSUE_TEMPLATE/bug.yml`)).toEqual({ top: realpathSync(root), rel: '.github/ISSUE_TEMPLATE/bug.yml' });
});

test('GitCheckout.defaultRepo prefers gh repo view, then origin remote', async () => {
  const root = fixtureRepo({}, { upstream: 'https://github.com/acme/w', origin: 'https://github.com/me/w' });
  expect(await defaultRepo(root, fakeRun({ 'gh repo view': ok('acme/w\n') }, defaultRun))).toBe('acme/w');
  expect(await defaultRepo(root, fakeRun({ 'gh repo view': fail() }, defaultRun))).toBe('me/w');
  expect(await defaultRepo(tmp(), fakeRun({ 'gh repo view': fail() }, defaultRun))).toBeNull();
});

test('resolvePlaceholders', async () => {
  expect(await resolvePlaceholders('{owner}/{repo}', async () => 'a/b')).toBe('a/b');
  expect(await resolvePlaceholders('{owner}/x', async () => 'a/b')).toBe('a/x');
  expect(await resolvePlaceholders('{owner}/{repo}', async () => null)).toBeNull();
  expect(await resolvePlaceholders('o/r', async () => 'unused/x')).toBe('o/r');
});
