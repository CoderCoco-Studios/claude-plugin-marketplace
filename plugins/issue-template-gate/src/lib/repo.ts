// Map local paths to git checkouts and their GitHub repos, and resolve the target repo of a command.

import type { Run } from './run.ts';

/** Parse a GitHub remote URL (https, ssh, scp-style) into `owner/repo`, or null. */
export function parseGithubRemote(url: string): string | null {
  const m = url.trim().match(/github\.com[:/]+([^/\s]+)\/([^/\s]+?)(?:\.git)?\/?$/i);
  return m ? `${m[1]}/${m[2]}` : null;
}

/** Normalize a repo argument (`O/R`, `HOST/O/R`, or a URL) to `owner/repo`, or null. */
export function normalizeRepo(s: string | null | undefined): string | null {
  if (!s) return null;
  const t = s.trim().replace(/\.git$/, '').replace(/\/+$/, '');
  const fromUrl = parseGithubRemote(t);
  if (fromUrl) return fromUrl;
  const parts = t.split('/').filter(Boolean);
  if (parts.length < 2) return null;
  const [owner, repo] = parts.slice(-2);
  return /^[\w.-]+$/.test(owner) && /^[\w.-]+$/.test(repo) ? `${owner}/${repo}` : null;
}

/** Absolute git toplevel containing `dir`, or null. */
export async function gitToplevel(dir: string, run: Run): Promise<string | null> {
  const r = await run(['git', '-C', dir, 'rev-parse', '--show-toplevel']);
  return r.code === 0 && r.stdout.trim() ? r.stdout.trim() : null;
}

/** GitHub remotes of the checkout containing `dir`, as [{name, repo}], unique by name. */
export async function githubRemotes(dir: string, run: Run): Promise<{ name: string; repo: string }[]> {
  const r = await run(['git', '-C', dir, 'remote', '-v']);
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

/** Unique GitHub repos (any remote) for the checkout containing `dir`. */
export async function remoteRepos(dir: string, run: Run): Promise<string[]> {
  const seen = new Map<string, string>();
  for (const { repo } of await githubRemotes(dir, run)) seen.set(repo.toLowerCase(), repo);
  return [...seen.values()];
}

/** Default repo for `cwd`: `gh repo view`, then the origin remote, then the first GitHub remote. */
export async function repoFromCwd(cwd: string, run: Run): Promise<string | null> {
  const r = await run(['gh', 'repo', 'view', '--json', 'nameWithOwner', '-q', '.nameWithOwner'], cwd);
  const viaGh = r.code === 0 ? normalizeRepo(r.stdout.trim()) : null;
  if (viaGh) return viaGh;
  const remotes = await githubRemotes(cwd, run);
  return (remotes.find((x) => x.name === 'origin') ?? remotes[0])?.repo ?? null;
}

/** Replace gh's `{owner}`/`{repo}` placeholders using a resolver for the default repo. */
export async function resolvePlaceholders(
  repo: string,
  fallback: () => Promise<string | null>,
): Promise<string | null> {
  if (!repo.includes('{owner}') && !repo.includes('{repo}')) return normalizeRepo(repo);
  const def = await fallback();
  if (!def) return null;
  const [owner, name] = def.split('/');
  return normalizeRepo(repo.replace('{owner}', owner).replace('{repo}', name));
}
