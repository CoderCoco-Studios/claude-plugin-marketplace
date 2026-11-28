import { afterEach, describe, expect, test } from 'bun:test';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { changedPlugins, compareSemver, runGate } from './version-gate';

describe('compareSemver', () => {
  test.each([
    ['1.0.0', '1.0.0', 0],
    ['1.0.1', '1.0.0', 1],
    ['1.0.0', '1.0.1', -1],
    ['0.10.0', '0.9.9', 1],
    ['2.0.0', '10.0.0', -1],
    ['1.0.0', '1.0.0-rc.1', 1],
    ['1.0.0-rc.1', '1.0.0', -1],
    ['1.0.0-rc.2', '1.0.0-rc.10', -1],
    ['1.0.0-alpha', '1.0.0-alpha.1', -1],
    ['1.0.0-beta', '1.0.0-alpha', 1],
    ['1.0.0+build.5', '1.0.0', 0],
  ])('%s vs %s -> %d', (a, b, want) => {
    expect(Math.sign(compareSemver(a, b))).toBe(want);
  });

  test('throws on non-semver', () => {
    expect(() => compareSemver('1.0', '1.0.0')).toThrow();
  });
});

describe('changedPlugins', () => {
  test('maps changed paths to plugin names, deduped and sorted', () => {
    expect(changedPlugins([
      'plugins/b/skills/x/SKILL.md',
      'plugins/a/.claude-plugin/plugin.json',
      'plugins/b/README.md',
      'README.md',
      '.github/workflows/ci.yml',
      'plugins/loose-file.md',
    ])).toEqual(['a', 'b']);
  });
});

// --- git fixtures -----------------------------------------------------------

const roots: string[] = [];
afterEach(() => {
  while (roots.length) rmSync(roots.pop()!, { recursive: true, force: true });
});

function git(cwd: string, ...args: string[]) {
  const r = Bun.spawnSync(['git', ...args], { cwd, env: { ...process.env, GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_SYSTEM: '/dev/null' } });
  if (r.exitCode !== 0) throw new Error(`git ${args.join(' ')}: ${r.stderr}`);
  return r.stdout.toString();
}

function write(root: string, rel: string, content: string) {
  mkdirSync(dirname(join(root, rel)), { recursive: true });
  writeFileSync(join(root, rel), content);
}

const manifest = (name: string, version: string) => JSON.stringify({ name, version });

/** Repo with plugins alpha@1.0.0 and beta@1.0.0 committed on `base`, then checked out on `feature`. */
function repo(): string {
  const root = mkdtempSync(join(tmpdir(), 'vgate-'));
  roots.push(root);
  git(root, 'init', '-q', '-b', 'base');
  git(root, 'config', 'user.email', 't@t');
  git(root, 'config', 'user.name', 't');
  git(root, 'config', 'commit.gpgsign', 'false');
  for (const n of ['alpha', 'beta']) {
    write(root, `plugins/${n}/.claude-plugin/plugin.json`, manifest(n, '1.0.0'));
    write(root, `plugins/${n}/skills/s/SKILL.md`, 'v1');
  }
  git(root, 'add', '-A');
  git(root, 'commit', '-qm', 'base');
  git(root, 'checkout', '-qb', 'feature');
  return root;
}

function commit(root: string) {
  git(root, 'add', '-A');
  git(root, 'commit', '-qm', 'change');
}

describe('runGate', () => {
  test('no plugin changes passes', () => {
    const root = repo();
    write(root, 'README.md', 'hi');
    commit(root);
    expect(runGate({ cwd: root, base: 'base' }).errors).toEqual([]);
  });

  test('changed plugin without bump fails', () => {
    const root = repo();
    write(root, 'plugins/alpha/skills/s/SKILL.md', 'v2');
    commit(root);
    const { errors } = runGate({ cwd: root, base: 'base' });
    expect(errors).toHaveLength(1);
    expect(errors[0]).toContain('alpha');
  });

  test('changed plugin with bump passes', () => {
    const root = repo();
    write(root, 'plugins/alpha/skills/s/SKILL.md', 'v2');
    write(root, 'plugins/alpha/.claude-plugin/plugin.json', manifest('alpha', '1.0.1'));
    commit(root);
    expect(runGate({ cwd: root, base: 'base' }).errors).toEqual([]);
  });

  test('version downgrade fails', () => {
    const root = repo();
    write(root, 'plugins/alpha/.claude-plugin/plugin.json', manifest('alpha', '0.9.0'));
    commit(root);
    expect(runGate({ cwd: root, base: 'base' }).errors[0]).toContain('alpha');
  });

  test('new plugin passes', () => {
    const root = repo();
    write(root, 'plugins/gamma/.claude-plugin/plugin.json', manifest('gamma', '0.1.0'));
    commit(root);
    expect(runGate({ cwd: root, base: 'base' }).errors).toEqual([]);
  });

  test('deleted plugin passes', () => {
    const root = repo();
    git(root, 'rm', '-rq', 'plugins/beta');
    commit(root);
    expect(runGate({ cwd: root, base: 'base' }).errors).toEqual([]);
  });

  test('invalid head version fails', () => {
    const root = repo();
    write(root, 'plugins/alpha/.claude-plugin/plugin.json', manifest('alpha', 'banana'));
    commit(root);
    expect(runGate({ cwd: root, base: 'base' }).errors[0]).toMatch(/alpha.*semver/);
  });

  test('base moved on after branching: only branch changes count (three-dot diff)', () => {
    const root = repo();
    write(root, 'plugins/alpha/skills/s/SKILL.md', 'feature');
    write(root, 'plugins/alpha/.claude-plugin/plugin.json', manifest('alpha', '1.0.1'));
    commit(root);
    git(root, 'checkout', '-q', 'base');
    write(root, 'plugins/beta/skills/s/SKILL.md', 'base moved');
    write(root, 'plugins/beta/.claude-plugin/plugin.json', manifest('beta', '1.1.0'));
    commit(root);
    git(root, 'checkout', '-q', 'feature');
    expect(runGate({ cwd: root, base: 'base' }).errors).toEqual([]);
  });

  test('working-tree mode sees uncommitted changes', () => {
    const root = repo();
    write(root, 'plugins/alpha/skills/s/SKILL.md', 'dirty');
    expect(runGate({ cwd: root, base: 'base' }).errors).toEqual([]);
    expect(runGate({ cwd: root, base: 'base', workingTree: true }).errors[0]).toContain('alpha');
    write(root, 'plugins/alpha/.claude-plugin/plugin.json', manifest('alpha', '1.0.1'));
    expect(runGate({ cwd: root, base: 'base', workingTree: true }).errors).toEqual([]);
  });

  test('working-tree mode sees untracked files in a plugin', () => {
    const root = repo();
    write(root, 'plugins/alpha/skills/new/SKILL.md', 'new');
    expect(runGate({ cwd: root, base: 'base', workingTree: true }).errors[0]).toContain('alpha');
  });
});
