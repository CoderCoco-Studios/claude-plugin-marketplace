// GitHubCli: every `gh` call the plugin makes (contents listing, repo existence, repo view,
// GraphQL node lookup), plus how to read gh's errors.

import { normalizeRepo } from './repo-name.ts';
import type { Run, RunResult } from './run.ts';

const NODE_QUERY = 'query=query($id: ID!) { node(id: $id) { ... on Repository { nameWithOwner } } }';

export class GitHubCli {
  constructor(private readonly run: Run) {}

  /**
   * True only for gh's own `HTTP 404`. A missing gh binary ("Executable not found") or any
   * other error must not count as "absent", or discovery would fail open.
   */
  static isNotFound(r: RunResult): boolean {
    return r.code !== 127 && /\bHTTP 404\b/.test(r.stderr);
  }

  /** First line of an error message, capped at 300 chars. */
  static firstLine(s: string): string {
    return (s.trim().split('\n')[0] ?? '').slice(0, 300);
  }

  /** `gh api repos/O/R/contents/<path>` (optionally with `--jq`). */
  contents(repo: string, path: string, jq?: string): Promise<RunResult> {
    return this.run(['gh', 'api', `repos/${repo}/contents/${path}`, ...(jq ? ['--jq', jq] : [])]);
  }

  /** `gh api repos/O/R --jq .full_name`: distinguishes a missing repo from a template-less one. */
  repoInfo(repo: string): Promise<RunResult> {
    return this.run(['gh', 'api', `repos/${repo}`, '--jq', '.full_name']);
  }

  /** `gh repo view` in `cwd`: the default repo, or null. */
  async repoView(cwd: string): Promise<string | null> {
    const r = await this.run(['gh', 'repo', 'view', '--json', 'nameWithOwner', '-q', '.nameWithOwner'], cwd);
    return r.code === 0 ? normalizeRepo(r.stdout.trim()) : null;
  }

  /** Resolve a GraphQL repository node id to `owner/repo`, or null. */
  async repoFromNodeId(id: string): Promise<string | null> {
    const r = await this.run(['gh', 'api', 'graphql', '-f', NODE_QUERY, '-f', `id=${id}`, '--jq', '.data.node.nameWithOwner']);
    return r.code === 0 ? normalizeRepo(r.stdout.trim()) : null;
  }
}
