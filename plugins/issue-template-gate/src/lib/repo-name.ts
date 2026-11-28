// Pure helpers for GitHub repo names: parse remote URLs, normalize `owner/repo`, fill gh placeholders.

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
