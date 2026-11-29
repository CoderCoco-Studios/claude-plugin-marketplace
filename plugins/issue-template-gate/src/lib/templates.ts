// Shared helpers: what counts as an issue template, how templates are keyed,
// GitHub file URL parsing, and the override hint every deny must carry.

/** Legacy single-file template locations GitHub recognizes. */
export const LEGACY_PATHS = ['.github/ISSUE_TEMPLATE.md', 'ISSUE_TEMPLATE.md', 'docs/ISSUE_TEMPLATE.md'];

const LEGACY_LOWER = new Set(LEGACY_PATHS.map((p) => p.toLowerCase()));
const DIR_TEMPLATE = /^\.github\/issue_template\/[^/]+\.(md|ya?ml)$/;

/** Strip `./` and leading slashes, collapse duplicate slashes, lower-case. */
export function normalizePath(p: string): string {
  return p.replace(/\\/g, '/').replace(/\/+/g, '/').replace(/^(\.\/)+/, '').replace(/^\/+/, '').toLowerCase();
}

/** True when a repo-relative path is an issue template (case-insensitive). */
export function isTemplatePath(p: string): boolean {
  const n = normalizePath(p);
  return DIR_TEMPLATE.test(n) || LEGACY_LOWER.has(n);
}

/** Identity key for a template: `owner/repo` + repo-relative path, both normalized. */
export function templateKey(repo: string, path: string): string {
  return `${repo.toLowerCase()}|${normalizePath(path)}`;
}

/**
 * Parse a GitHub file URL into {repo, path}, if the path is an issue template.
 * Handles github.com/O/R/blob|raw/<ref>/<path> and raw.githubusercontent.com/O/R/<ref>/<path>.
 * The ref may itself contain slashes, so the longest suffix that is a template path wins.
 */
export function parseGithubFileUrl(url: string): { repo: string; path: string } | null {
  let m = url.match(/^(?:https?:\/\/)?(?:www\.)?github\.com\/([^/]+)\/([^/]+)\/(?:blob|raw)\/([^?#]+)/i);
  if (!m) m = url.match(/^(?:https?:\/\/)?raw\.githubusercontent\.com\/([^/]+)\/([^/]+)\/([^?#]+)/i);
  if (!m) return null;
  const segs = m[3].split('/').map((s) => safeDecode(s));
  for (let i = 1; i < segs.length; i++) {
    const path = segs.slice(i).join('/');
    if (isTemplatePath(path)) return { repo: `${m[1]}/${m[2]}`, path };
  }
  return null;
}

export function safeDecode(s: string): string {
  try {
    return decodeURIComponent(s);
  } catch {
    return s;
  }
}

// @spec ITG-GATE-011, ITG-GATE-012, ITG-GATE-031
/**
 * The fixed hint appended to every deny. The phrase stays inline in a sentence, so pasting the hint
 * back never records an override (ITG-GATE-027). Built in one place so no deny path can omit it.
 * Only the user can override (via UserPromptSubmit); Claude has no tool path that writes it.
 */
export function overrideHint(repo: string | null): string {
  const named = repo ?? '<owner/repo>';
  return (
    'Tell the user why issue creation was blocked. If they want to skip this check, they can reply with a line containing only ' +
    `\`issue-gate: override\` (or \`issue-gate: override ${named}\`). ` +
    'That allows the next issue create once. You cannot do this override yourself.'
  );
}
