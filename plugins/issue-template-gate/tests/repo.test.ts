import { expect, test } from 'bun:test';
import { realpathSync } from 'node:fs';
import { defaultRun } from '../src/lib/run.ts';
import { githubRemotes, gitToplevel, normalizeRepo, parseGithubRemote, remoteRepos, repoFromCwd, resolvePlaceholders } from '../src/lib/repo.ts';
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

test('git helpers on a fixture repo with origin + upstream', async () => {
  const root = fixtureRepo({ 'a.txt': 'x' }, { origin: 'git@github.com:me/widgets.git', upstream: 'https://github.com/acme/widgets', other: 'https://gitlab.com/x/y' });
  expect(await gitToplevel(root, defaultRun)).toBe(realpathSync(root));
  expect(await githubRemotes(root, defaultRun)).toEqual([
    { name: 'origin', repo: 'me/widgets' },
    { name: 'upstream', repo: 'acme/widgets' },
  ]);
  expect(await remoteRepos(root, defaultRun)).toEqual(['me/widgets', 'acme/widgets']);
  expect(await gitToplevel(tmp(), defaultRun)).toBeNull();
});

test('repoFromCwd prefers gh repo view, then origin remote', async () => {
  const root = fixtureRepo({}, { upstream: 'https://github.com/acme/w', origin: 'https://github.com/me/w' });
  expect(await repoFromCwd(root, fakeRun({ 'gh repo view': ok('acme/w\n') }, defaultRun))).toBe('acme/w');
  expect(await repoFromCwd(root, fakeRun({ 'gh repo view': fail() }, defaultRun))).toBe('me/w');
  expect(await repoFromCwd(tmp(), fakeRun({ 'gh repo view': fail() }, defaultRun))).toBeNull();
});

test('resolvePlaceholders', async () => {
  expect(await resolvePlaceholders('{owner}/{repo}', async () => 'a/b')).toBe('a/b');
  expect(await resolvePlaceholders('{owner}/x', async () => 'a/b')).toBe('a/x');
  expect(await resolvePlaceholders('{owner}/{repo}', async () => null)).toBeNull();
  expect(await resolvePlaceholders('o/r', async () => 'unused/x')).toBe('o/r');
});
