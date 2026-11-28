// TemplateDiscovery: which issue templates a repo requires. Remote default branch first, then a
// local checkout under cwd, then the org `.github` repo; a target repo gh cannot see fails closed.

import { readdirSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { GitCheckout } from './git-checkout.ts';
import { GitHubCli } from './github-cli.ts';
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
type RemoteResult = { ok: true; templates: Template[] } | { ok: false; error: string; repoMissing?: true };

export const repoMissingError = (repo: string) => `repo ${repo} not found or not accessible (private, or a typo?)`;

const ABSENT = new Set(['ENOENT', 'ENOTDIR']);

/** List a directory: [] when it does not exist; any other failure (e.g. EACCES) throws. */
function scan(dir: string): string[] {
  try {
    return readdirSync(dir);
  } catch (e) {
    if (ABSENT.has((e as NodeJS.ErrnoException).code ?? '')) return [];
    throw new Error(`could not scan ${dir}: ${(e as Error).message}`);
  }
}

/** Case-insensitive lookup of a child entry name in a directory. */
function findChild(dir: string, nameLower: string, kind: 'file' | 'dir'): string | null {
  const names = scan(dir);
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

export class TemplateDiscovery {
  constructor(
    private readonly gh: GitHubCli,
    private readonly run: Run,
    private readonly cwd: string,
  ) {}

  /** Full discovery for a target repo; `cwd` (default: the hook's) is where a local checkout is looked for. */
  async discover(repo: string, cwd: string = this.cwd): Promise<DiscoverResult> {
    const remote = await this.remote(repo);
    // Fail closed: a target repo gh cannot see is an error, not "no templates".
    if (!remote.ok && remote.repoMissing) return { ok: false, repoMissing: true, error: remote.error };
    if (!remote.ok) {
      const root = await this.localCheckout(repo, cwd);
      let local: string[] = [];
      try {
        local = root ? TemplateDiscovery.listLocal(root) : [];
      } catch (e) {
        // A partial scan could let one read satisfy the gate; fail closed instead.
        return { ok: false, error: `${remote.error} (local fallback: ${(e as Error).message})` };
      }
      if (root && local.length > 0) {
        return { ok: true, source: 'local', templates: local.map((path) => ({ repo, path })), localRoot: root };
      }
      return { ok: false, error: remote.error + (root ? ' (local checkout has no templates)' : ' (no local checkout of this repo under cwd)') };
    }
    if (remote.templates.length > 0) return { ok: true, source: 'remote', templates: remote.templates };

    const [owner, name] = repo.split('/');
    if (name.toLowerCase() === '.github') return { ok: true, source: 'none', templates: [] };
    const org = await this.remote(`${owner}/.github`);
    // No org `.github` repo simply means no org-wide templates.
    if (!org.ok && org.repoMissing) return { ok: true, source: 'none', templates: [] };
    if (!org.ok) return { ok: false, error: `org fallback: ${org.error}` };
    return org.templates.length > 0 ? { ok: true, source: 'org', templates: org.templates } : { ok: true, source: 'none', templates: [] };
  }

  /**
   * Templates on the default branch via the contents API. A 404 means "not there"; when
   * everything 404s, the repo itself is checked so a missing repo is reported as such.
   */
  async remote(repo: string): Promise<RemoteResult> {
    const fail = (what: string, r: { code: number; stderr: string }) => ({
      ok: false as const,
      error: `gh api ${what} failed: ${GitHubCli.firstLine(r.stderr) || `exit ${r.code}`}`,
    });
    const [first, ...legacy] = await Promise.all([
      this.gh.contents(repo, '.github/ISSUE_TEMPLATE'),
      ...LEGACY_PATHS.map((p) => this.gh.contents(repo, p, '.path')),
    ]);

    const templates: Template[] = [];
    let dir = first;
    let dirPath = '.github/ISSUE_TEMPLATE';
    if (dir.code !== 0 && GitHubCli.isNotFound(dir)) {
      // The contents API is case-sensitive; find a differently cased folder (`.github/issue_template`).
      const gh = await this.gh.contents(repo, '.github');
      if (gh.code !== 0 && !GitHubCli.isNotFound(gh)) return fail(`repos/${repo}/contents/.github`, gh);
      const alt = gh.code === 0 ? TemplateDiscovery.templateDirIn(gh.stdout) : null;
      if (alt) {
        dirPath = alt;
        const r = await this.gh.contents(repo, alt);
        if (r.code !== 0) return fail(`repos/${repo}/contents/${alt}`, r);
        dir = r;
      }
    }
    if (dir.code === 0) {
      let entries: unknown;
      try {
        entries = JSON.parse(dir.stdout);
      } catch {
        return { ok: false, error: `could not parse gh api output for ${repo}/${dirPath}` };
      }
      if (Array.isArray(entries)) {
        for (const e of entries as { type?: string; path?: string }[]) {
          if (e.type === 'file' && e.path && isTemplatePath(e.path)) templates.push({ repo, path: e.path });
        }
      }
    } else if (!GitHubCli.isNotFound(dir)) return fail(`repos/${repo}/contents/.github/ISSUE_TEMPLATE`, dir);

    for (let i = 0; i < LEGACY_PATHS.length; i++) {
      const r = legacy[i];
      if (r.code === 0) templates.push({ repo, path: r.stdout.trim() || LEGACY_PATHS[i] });
      else if (!GitHubCli.isNotFound(r)) return fail(`repos/${repo}/contents/${LEGACY_PATHS[i]}`, r);
    }
    if (templates.length === 0) {
      const r = await this.gh.repoInfo(repo);
      if (GitHubCli.isNotFound(r)) return { ok: false, repoMissing: true, error: repoMissingError(repo) };
      if (r.code !== 0) return fail(`repos/${repo}`, r);
    }
    return { ok: true, templates };
  }

  /** Path of an `issue_template` folder (any case) in a `.github` contents listing, else null. */
  static templateDirIn(listing: string): string | null {
    try {
      const entries = JSON.parse(listing) as { type?: string; name?: string; path?: string }[];
      if (!Array.isArray(entries)) return null;
      const hit = entries.find((e) => e.type === 'dir' && e.name?.toLowerCase() === 'issue_template');
      return hit?.path ?? null;
    } catch {
      return null;
    }
  }

  /** Toplevel of the checkout at cwd if its GitHub remotes include `repo`, else null. */
  async localCheckout(repo: string, cwd: string = this.cwd): Promise<string | null> {
    const top = await new GitCheckout(this.run, cwd).toplevel();
    if (!top) return null;
    const repos = (await new GitCheckout(this.run, top).githubRepos()).map((r) => r.toLowerCase());
    return repos.includes(repo.toLowerCase()) ? top : null;
  }

  /** Repo-relative template paths in a local checkout (case-insensitive). */
  static listLocal(root: string): string[] {
    const out: string[] = [];
    const gh = findChild(root, '.github', 'dir');
    if (gh) {
      const tdir = findChild(join(root, gh), 'issue_template', 'dir');
      if (tdir) {
        for (const n of scan(join(root, gh, tdir)).sort()) {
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
}
