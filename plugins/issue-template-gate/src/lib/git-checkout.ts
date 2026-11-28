// GitCheckout: the git checkout containing a directory — its toplevel, its GitHub remotes,
// repo-relative paths, and its default repo.

import { realpathSync } from 'node:fs';
import { basename, dirname, join, relative } from 'node:path';
import type { GitHubCli } from './github-cli.ts';
import { parseGithubRemote } from './repo-name.ts';
import type { Run } from './run.ts';

export class GitCheckout {
  constructor(
    private readonly run: Run,
    readonly dir: string,
  ) {}

  /** Absolute git toplevel containing `dir`, or null. */
  async toplevel(): Promise<string | null> {
    const r = await this.run(['git', '-C', this.dir, 'rev-parse', '--show-toplevel']);
    return r.code === 0 && r.stdout.trim() ? r.stdout.trim() : null;
  }

  /** GitHub remotes as [{name, repo}], unique by name, in `git remote -v` order. */
  async remotes(): Promise<{ name: string; repo: string }[]> {
    const r = await this.run(['git', '-C', this.dir, 'remote', '-v']);
    if (r.code !== 0) return [];
    const out: { name: string; repo: string }[] = [];
    for (const line of r.stdout.split('\n')) {
      const [name, url] = line.split(/\s+/);
      if (!name || !url) continue;
      const repo = parseGithubRemote(url);
      if (repo && !out.some((o) => o.name === name)) out.push({ name, repo });
    }
    return out;
  }

  /** Unique GitHub repos (any remote), case-insensitively deduplicated. */
  async githubRepos(): Promise<string[]> {
    const seen = new Map<string, string>();
    for (const { repo } of await this.remotes()) seen.set(repo.toLowerCase(), repo);
    return [...seen.values()];
  }

  /** `file` relative to the toplevel, or null when outside any checkout. */
  async relativePath(file: string): Promise<{ top: string; rel: string } | null> {
    const top = await this.toplevel();
    if (!top) return null;
    // git reports the real toplevel; resolve symlinks in the file's directory too, or a path through
    // a symlinked directory looks outside it. The file itself is kept (it may be a tracked symlink).
    let real = file;
    try {
      real = join(realpathSync(dirname(file)), basename(file));
    } catch {
      // keep the path as given (e.g. the directory is gone)
    }
    const rel = relative(top, real);
    return rel.startsWith('..') ? null : { top, rel };
  }

  /** Default repo: `gh repo view`, then the origin remote, then the first GitHub remote. */
  async defaultRepo(gh: GitHubCli): Promise<string | null> {
    const viaGh = await gh.repoView(this.dir);
    if (viaGh) return viaGh;
    const remotes = await this.remotes();
    return (remotes.find((x) => x.name === 'origin') ?? remotes[0])?.repo ?? null;
  }
}
