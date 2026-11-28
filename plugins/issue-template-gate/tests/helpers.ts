// Test helpers: a fake process runner and temp fixture repos (local git only, never network).

import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import type { Run, RunResult } from '../src/lib/run.ts';

export const ok = (stdout = ''): RunResult => ({ code: 0, stdout, stderr: '' });
export const notFound = (): RunResult => ({ code: 1, stdout: '', stderr: 'gh: Not Found (HTTP 404)' });
export const fail = (msg = 'error connecting to api.github.com'): RunResult => ({ code: 1, stdout: '', stderr: msg });

/**
 * Fake runner: `routes` maps a command prefix (joined with spaces) to a result or a function.
 * Unmatched gh calls 404; unmatched git calls fall through to `fallback` (real runner for fixtures) or fail.
 */
export function fakeRun(routes: Record<string, RunResult | ((cwd?: string) => RunResult)>, fallback?: Run): Run & { calls: string[] } {
  const calls: string[] = [];
  const fn = (async (cmd: string[], cwd?: string) => {
    const key = cmd.join(' ');
    calls.push(key);
    const hit = Object.keys(routes)
      .filter((k) => key === k || key.startsWith(k + ' '))
      .sort((a, b) => b.length - a.length)[0];
    if (hit !== undefined) {
      const r = routes[hit];
      return typeof r === 'function' ? r(cwd) : r;
    }
    if (cmd[0] === 'git' && fallback) return fallback(cmd, cwd);
    if (cmd[0] === 'gh') return notFound();
    return fail('unrouted');
  }) as Run & { calls: string[] };
  fn.calls = calls;
  return fn;
}

export function tmp(prefix = 'itg-'): string {
  return mkdtempSync(join(tmpdir(), prefix));
}

/** Create a git repo with files and a GitHub-looking origin remote (never fetched). */
export function fixtureRepo(files: Record<string, string>, remotes: Record<string, string> = { origin: 'git@github.com:acme/widgets.git' }): string {
  const root = tmp('itg-repo-');
  for (const [rel, body] of Object.entries(files)) {
    mkdirSync(dirname(join(root, rel)), { recursive: true });
    writeFileSync(join(root, rel), body);
  }
  Bun.spawnSync(['git', 'init', '-q', root]);
  for (const [name, url] of Object.entries(remotes)) Bun.spawnSync(['git', '-C', root, 'remote', 'add', name, url]);
  return root;
}

export const BUG_YML = 'name: Bug\ndescription: report a bug\nbody: []\n';
export const CONFIG_YML = 'blank_issues_enabled: false\n';
