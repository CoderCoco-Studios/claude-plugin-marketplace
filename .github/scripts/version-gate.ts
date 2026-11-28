#!/usr/bin/env bun
/**
 * Version gate: every plugin changed relative to the base ref must bump the
 * `version` in its plugin.json to something semver-greater than on the base.
 * New plugins (no plugin.json on base) and deleted plugins (none on head) pass.
 *
 * Usage:
 *   bun .github/scripts/version-gate.ts [base-ref]           # compare HEAD (committed) to base
 *   bun .github/scripts/version-gate.ts [base-ref] --working-tree
 *                                                           # include uncommitted + untracked changes
 * base-ref defaults to $BASE_REF, then origin/main.
 */
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

const SEMVER =
  /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)(?:-([0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*))?(?:\+[0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*)?$/;

/** Semver precedence: negative if a < b, 0 if equal, positive if a > b. Build metadata is ignored. */
export function compareSemver(a: string, b: string): number {
  const pa = SEMVER.exec(a);
  const pb = SEMVER.exec(b);
  if (!pa) throw new Error(`not semver: ${a}`);
  if (!pb) throw new Error(`not semver: ${b}`);
  for (let i = 1; i <= 3; i++) {
    const d = Number(pa[i]) - Number(pb[i]);
    if (d !== 0) return d;
  }
  const ra = pa[4];
  const rb = pb[4];
  if (ra === undefined && rb === undefined) return 0;
  if (ra === undefined) return 1; // release > prerelease
  if (rb === undefined) return -1;
  const ia = ra.split('.');
  const ib = rb.split('.');
  for (let i = 0; i < Math.max(ia.length, ib.length); i++) {
    if (ia[i] === undefined) return -1;
    if (ib[i] === undefined) return 1;
    const na = /^\d+$/.test(ia[i]);
    const nb = /^\d+$/.test(ib[i]);
    if (na && nb) {
      const d = Number(ia[i]) - Number(ib[i]);
      if (d !== 0) return d;
    } else if (na !== nb) {
      return na ? -1 : 1; // numeric identifiers sort before alphanumeric
    } else if (ia[i] !== ib[i]) {
      return ia[i] < ib[i] ? -1 : 1;
    }
  }
  return 0;
}

/** Plugin directory names touched by a list of repo-relative paths. */
export function changedPlugins(paths: string[]): string[] {
  const names = new Set<string>();
  for (const p of paths) {
    const m = /^plugins\/([^/]+)\/./.exec(p);
    if (m) names.add(m[1]);
  }
  return [...names].sort();
}

function git(cwd: string, args: string[]): { ok: boolean; out: string; err: string } {
  const r = Bun.spawnSync(['git', ...args], { cwd });
  return { ok: r.exitCode === 0, out: r.stdout.toString(), err: r.stderr.toString() };
}

function lines(s: string): string[] {
  return s.split('\n').map((l) => l.trim()).filter(Boolean);
}

type Version = { kind: 'missing' } | { kind: 'ok'; version: string } | { kind: 'bad'; reason: string };

function parseVersion(text: string): Version {
  try {
    const v = JSON.parse(text)?.version;
    if (typeof v !== 'string') return { kind: 'bad', reason: 'no "version" string' };
    if (!SEMVER.test(v)) return { kind: 'bad', reason: `version "${v}" is not valid semver` };
    return { kind: 'ok', version: v };
  } catch (e) {
    return { kind: 'bad', reason: `plugin.json does not parse (${(e as Error).message})` };
  }
}

export interface GateOptions {
  cwd: string;
  base: string;
  /** Compare the working tree (incl. untracked files) instead of committed HEAD. */
  workingTree?: boolean;
}

export interface GateResult {
  errors: string[];
  checked: string[];
}

export function runGate({ cwd, base, workingTree = false }: GateOptions): GateResult {
  // Compare against the merge base, like a PR's three-dot diff: changes that landed on
  // the base branch after this branch forked are not this branch's responsibility.
  const mb = git(cwd, ['merge-base', base, 'HEAD']);
  if (!mb.ok) throw new Error(`git merge-base ${base} HEAD failed: ${mb.err.trim()}`);
  const baseRef = mb.out.trim();

  const diff = workingTree
    ? git(cwd, ['diff', '--name-only', baseRef])
    : git(cwd, ['diff', '--name-only', baseRef, 'HEAD']);
  if (!diff.ok) throw new Error(`git diff against ${base} failed: ${diff.err.trim()}`);
  const paths = lines(diff.out);
  if (workingTree) {
    const untracked = git(cwd, ['ls-files', '--others', '--exclude-standard']);
    if (untracked.ok) paths.push(...lines(untracked.out));
  }

  const manifest = (name: string) => `plugins/${name}/.claude-plugin/plugin.json`;
  const readBase = (name: string): Version => {
    const r = git(cwd, ['show', `${baseRef}:${manifest(name)}`]);
    return r.ok ? parseVersion(r.out) : { kind: 'missing' };
  };
  const readHead = (name: string): Version => {
    if (workingTree) {
      const p = join(cwd, manifest(name));
      return existsSync(p) ? parseVersion(readFileSync(p, 'utf8')) : { kind: 'missing' };
    }
    const r = git(cwd, ['show', `HEAD:${manifest(name)}`]);
    return r.ok ? parseVersion(r.out) : { kind: 'missing' };
  };

  const errors: string[] = [];
  const checked = changedPlugins(paths);
  for (const name of checked) {
    const head = readHead(name);
    if (head.kind === 'missing') continue; // deleted plugin
    if (head.kind === 'bad') {
      errors.push(`${name}: ${head.reason}`);
      continue;
    }
    const before = readBase(name);
    if (before.kind === 'missing') continue; // new plugin
    if (before.kind === 'bad') continue; // nothing valid to compare against; validate.ts covers head
    if (compareSemver(head.version, before.version) <= 0) {
      errors.push(
        `${name}: files changed but version ${head.version} is not greater than base ${before.version} — bump plugins/${name}/.claude-plugin/plugin.json`,
      );
    }
  }
  return { errors, checked };
}

if (import.meta.main) {
  const args = process.argv.slice(2);
  const workingTree = args.includes('--working-tree');
  const base = args.find((a) => !a.startsWith('--')) ?? process.env.BASE_REF ?? 'origin/main';
  const { errors, checked } = runGate({ cwd: process.cwd(), base, workingTree });
  console.log(`Changed plugins vs ${base}: ${checked.length ? checked.join(', ') : '(none)'}`);
  if (errors.length) {
    for (const e of errors) console.error(`error: ${e}`);
    process.exit(1);
  }
  console.log('Version gate passed.');
}
