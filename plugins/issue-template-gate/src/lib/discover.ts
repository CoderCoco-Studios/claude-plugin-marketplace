// Discover the issue templates a repo requires: remote (default branch) first,
// then a local checkout under cwd, then the org `.github` repo when the repo has none.

import { readdirSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { gitToplevel, remoteRepos } from './repo.ts';
import type { Run } from './run.ts';
import { isTemplatePath, LEGACY_PATHS } from './templates.ts';

export interface Template {
  repo: string;
  path: string;
}

export interface DiscoverOk {
  ok: true;
  source: 'remote' | 'local' | 'org' | 'none';
  templates: Template[];
  /** Checkout root when source is 'local'; used to build read commands. */
  localRoot?: string;
}

export type DiscoverResult = DiscoverOk | { ok: false; error: string; repoMissing?: true };

// Only gh's own `HTTP 404` counts as "absent". A missing gh binary ("Executable not found")
// or any other error must not, or discovery would fail open.
const isNotFound = (r: { code: number; stderr: string }) => r.code !== 127 && /\bHTTP 404\b/.test(r.stderr);
const firstLine = (s: string) => (s.trim().split('\n')[0] ?? '').slice(0, 300);

/**
 * List templates on the default branch via the contents API.
 * A 404 means "not there" (ok); any other failure is a discovery error.
 */
export async function discoverRemote(
  repo: string,
  run: Run,
): Promise<{ ok: true; templates: Template[] } | { ok: false; error: string; repoMissing?: true }> {
  const dirCall = run(['gh', 'api', `repos/${repo}/contents/.github/ISSUE_TEMPLATE`]);
  const legacyCalls = LEGACY_PATHS.map((p) => run(['gh', 'api', `repos/${repo}/contents/${p}`, '--jq', '.path']));
  const [dir, ...legacy] = await Promise.all([dirCall, ...legacyCalls]);

  const templates: Template[] = [];
  if (dir.code === 0) {
    let entries: unknown;
    try {
      entries = JSON.parse(dir.stdout);
    } catch {
      return { ok: false, error: `could not parse gh api output for ${repo}/.github/ISSUE_TEMPLATE` };
    }
    if (Array.isArray(entries)) {
      for (const e of entries as { type?: string; path?: string }[]) {
        if (e.type === 'file' && e.path && isTemplatePath(e.path)) templates.push({ repo, path: e.path });
      }
    }
  } else if (!isNotFound(dir)) {
    return { ok: false, error: `gh api repos/${repo}/contents/.github/ISSUE_TEMPLATE failed: ${firstLine(dir.stderr) || `exit ${dir.code}`}` };
  }

  for (let i = 0; i < LEGACY_PATHS.length; i++) {
    const r = legacy[i];
    if (r.code === 0) templates.push({ repo, path: r.stdout.trim() || LEGACY_PATHS[i] });
    else if (!isNotFound(r)) {
      return { ok: false, error: `gh api repos/${repo}/contents/${LEGACY_PATHS[i]} failed: ${firstLine(r.stderr) || `exit ${r.code}`}` };
    }
  }
  // Everything 404'd: tell "repo has no templates" apart from "repo not found / not visible".
  if (templates.length === 0) {
    const r = await run(['gh', 'api', `repos/${repo}`, '--jq', '.full_name']);
    if (isNotFound(r)) return { ok: false, repoMissing: true, error: repoMissingError(repo) };
    if (r.code !== 0) return { ok: false, error: `gh api repos/${repo} failed: ${firstLine(r.stderr) || `exit ${r.code}`}` };
  }
  return { ok: true, templates };
}

export const repoMissingError = (repo: string) => `repo ${repo} not found or not accessible (private, or a typo?)`;

/** Case-insensitive lookup of a child entry name in a directory. */
function findChild(dir: string, nameLower: string, kind: 'file' | 'dir'): string | null {
  let names: string[];
  try {
    names = readdirSync(dir);
  } catch {
    return null;
  }
  for (const n of names) {
    if (n.toLowerCase() !== nameLower) continue;
    try {
      const st = statSync(join(dir, n));
      if (kind === 'dir' ? st.isDirectory() : st.isFile()) return n;
    } catch {
      // skip
    }
  }
  return null;
}

/** Repo-relative template paths in a local checkout (case-insensitive). */
export function listLocalTemplates(root: string): string[] {
  const out: string[] = [];
  const gh = findChild(root, '.github', 'dir');
  if (gh) {
    const tdir = findChild(join(root, gh), 'issue_template', 'dir');
    if (tdir) {
      for (const n of readdirSync(join(root, gh, tdir)).sort()) {
        const rel = `${gh}/${tdir}/${n}`;
        try {
          if (statSync(join(root, rel)).isFile() && isTemplatePath(rel)) out.push(rel);
        } catch {
          // skip
        }
      }
    }
    const legacy = findChild(join(root, gh), 'issue_template.md', 'file');
    if (legacy) out.push(`${gh}/${legacy}`);
  }
  const rootLegacy = findChild(root, 'issue_template.md', 'file');
  if (rootLegacy) out.push(rootLegacy);
  const docs = findChild(root, 'docs', 'dir');
  if (docs) {
    const d = findChild(join(root, docs), 'issue_template.md', 'file');
    if (d) out.push(`${docs}/${d}`);
  }
  return out;
}

/** Local checkout under `cwd` whose GitHub remotes include `repo`, or null. */
export async function findLocalCheckout(repo: string, cwd: string, run: Run): Promise<string | null> {
  const top = await gitToplevel(cwd, run);
  if (!top) return null;
  const repos = (await remoteRepos(top, run)).map((r) => r.toLowerCase());
  return repos.includes(repo.toLowerCase()) ? top : null;
}

/** Full discovery for a target repo. */
export async function discover(repo: string, cwd: string, run: Run): Promise<DiscoverResult> {
  const remote = await discoverRemote(repo, run);
  // Fail closed: a target repo gh cannot see is an error, not "no templates".
  if (!remote.ok && remote.repoMissing) return { ok: false, repoMissing: true, error: remote.error };
  if (!remote.ok) {
    const root = await findLocalCheckout(repo, cwd, run);
    const local = root ? listLocalTemplates(root) : [];
    if (root && local.length > 0) {
      return { ok: true, source: 'local', templates: local.map((path) => ({ repo, path })), localRoot: root };
    }
    return { ok: false, error: remote.error + (root ? ' (local checkout has no templates)' : ' (no local checkout of this repo under cwd)') };
  }
  if (remote.templates.length > 0) return { ok: true, source: 'remote', templates: remote.templates };

  const [owner, name] = repo.split('/');
  if (name.toLowerCase() === '.github') return { ok: true, source: 'none', templates: [] };
  const org = await discoverRemote(`${owner}/.github`, run);
  // No org `.github` repo simply means no org-wide templates.
  if (!org.ok && org.repoMissing) return { ok: true, source: 'none', templates: [] };
  if (!org.ok) return { ok: false, error: `org fallback: ${org.error}` };
  return org.templates.length > 0 ? { ok: true, source: 'org', templates: org.templates } : { ok: true, source: 'none', templates: [] };
}
