// IssueGate: the PreToolUse decision. Detect gated issue creates → resolve the target repo →
// apply a user override → discover templates → compare with reads → allow, add context, or deny.

import { BashCommand, type IssueCreate } from './lib/bash-command.ts';
import { GitCheckout } from './lib/git-checkout.ts';
import type { GitHubCli } from './lib/github-cli.ts';
import { normalizeRepo, resolvePlaceholders } from './lib/repo-name.ts';
import type { Run } from './lib/run.ts';
import type { SessionStore } from './lib/session-store.ts';
import type { DiscoverOk, DiscoverResult, Template, TemplateDiscovery } from './lib/template-discovery.ts';
import { overrideHint, templateKey } from './lib/templates.ts';

export const DISCOVER_TTL_MS = 10 * 60 * 1000;

export interface HookInput {
  session_id: string;
  cwd: string;
  hook_event_name?: string;
  tool_name?: string;
  tool_input?: Record<string, unknown>;
  prompt?: string;
}

export type GateDecision = { decision: 'deny'; reason: string } | { decision: 'context'; context: string } | null;

/** Build a deny; every deny goes through here so the override hint is always present. */
export function deny(body: string, repo: string | null): GateDecision {
  return { decision: 'deny', reason: `${body}\n\n${overrideHint(repo)}` };
}

const PREFIX = 'Issue creation blocked by issue-template-gate:';

export class IssueGate {
  constructor(
    private readonly gh: GitHubCli,
    private readonly discovery: TemplateDiscovery,
    private readonly store: SessionStore,
    private readonly run: Run,
  ) {}

  /** Gated issue creates in a PreToolUse call (Bash or GitHub MCP), in order. */
  static detect(input: HookInput): IssueCreate[] {
    const name = input.tool_name ?? '';
    const ti = input.tool_input ?? {};
    if (name === 'Bash') return new BashCommand(typeof ti.command === 'string' ? ti.command : '').issueCreates(input.cwd);
    const mcp = name.match(/^mcp__.*github.*__(create_issue|issue_write)$/);
    if (!mcp) return [];
    if (mcp[1] === 'issue_write' && String(ti.method ?? '').toLowerCase() !== 'create') return [];
    const owner = typeof ti.owner === 'string' ? ti.owner : null;
    const repo = typeof ti.repo === 'string' ? ti.repo : null;
    return [{ via: 'mcp', repo: owner && repo ? `${owner}/${repo}` : null }];
  }

  /** Decide a PreToolUse call. Returns null to pass through silently. */
  async decide(input: HookInput): Promise<GateDecision> {
    const creates = IssueGate.detect(input);
    if (creates.length === 0) return null;
    const contexts: string[] = [];
    for (const c of creates) {
      const repo = await this.resolveTarget(c, input);
      const d = repo ? await this.decideRepo(repo) : this.decideUnknownRepo(c);
      if (d?.decision === 'deny') return d;
      if (d?.decision === 'context') contexts.push(d.context);
    }
    return contexts.length ? { decision: 'context', context: contexts.join('\n') } : null;
  }

  /** Target repo: repositoryId, else explicit/-R (placeholders via GH_REPO or cwd), else cwd. */
  private async resolveTarget(c: IssueCreate, input: HookInput): Promise<string | null> {
    // A repositoryId names the repo exactly; if it cannot be resolved, do not guess from cwd.
    if (c.repositoryId) return this.gh.repoFromNodeId(c.repositoryId);
    const fromCwd = () => new GitCheckout(this.run, input.cwd).defaultRepo(this.gh);
    if (!c.repo) return fromCwd();
    const cmd = typeof input.tool_input?.command === 'string' ? input.tool_input.command : '';
    return resolvePlaceholders(c.repo, async () => normalizeRepo(new BashCommand(cmd).ghRepoEnv()) ?? (await fromCwd()));
  }

  private overrideNote(repo: string | null): GateDecision {
    if (!this.store.takeOverride(repo)) return null;
    return {
      decision: 'context',
      context: `issue-template-gate: the user overrode the template check for this issue create${repo ? ` on ${repo}` : ''} (one use). Still follow a template if one fits.`,
    };
  }

  private decideUnknownRepo(c: IssueCreate): GateDecision {
    return (
      this.overrideNote(null) ??
      deny(
        `${PREFIX} could not determine the target repository. ` +
          (c.repositoryId
            ? `The repositoryId \`${c.repositoryId}\` could not be resolved to a repository; check it, or pass \`owner\`/\`name\` variables instead.`
            : 'Pass it explicitly: `-R owner/repo` for gh issue create, or `owner`/`name` variables (or a resolvable `repositoryId`) for a gh api graphql createIssue mutation.'),
        null,
      )
    );
  }

  /** Discovery with a 10-minute per-session cache (successful results only). */
  private async discover(repo: string): Promise<DiscoverResult> {
    const cached = this.store.cachedDiscovery(repo, DISCOVER_TTL_MS);
    if (cached) return cached;
    const result = await this.discovery.discover(repo);
    if (result.ok) this.store.saveDiscovery(repo, result);
    return result;
  }

  /** Ready-to-run read instruction for a template. */
  static readCommand(t: Template, d: DiscoverOk): string {
    if (d.source === 'local' && d.localRoot) return `Read ${d.localRoot}/${t.path}`;
    return `gh api -H "Accept: application/vnd.github.raw" repos/${t.repo}/contents/${t.path}`;
  }

  private async decideRepo(repo: string): Promise<GateDecision> {
    const ov = this.overrideNote(repo);
    if (ov) return ov;

    const d = await this.discover(repo);
    if (!d.ok && d.repoMissing) {
      return deny(
        `${PREFIX} ${d.error}\nCheck the repo name, and that gh is authenticated with access to it. The gate fails closed; only the user can override it.`,
        repo,
      );
    }
    if (!d.ok) {
      return deny(
        `${PREFIX} could not discover the issue templates for ${repo}.\nCause: ${d.error}\nThe gate fails closed; only the user can override it.`,
        repo,
      );
    }
    if (d.templates.length === 0) return null;

    const read = this.store.readKeys();
    const missing = d.templates.filter((t) => !read.has(templateKey(t.repo, t.path)));
    const from = d.source === 'org' ? ` (inherited from ${d.templates[0].repo})` : '';
    if (missing.length === 0) {
      return {
        decision: 'context',
        context:
          `issue-template-gate: all ${d.templates.length} issue template(s) for ${repo}${from} were read. ` +
          'Use the best-fitting template: keep its headings/sections (YAML forms: one `### <label>` per field, fill every required field), ' +
          "and apply its labels, assignees, and title prefix. If none fits and config.yml sets blank_issues_enabled: false, ask the user.",
      };
    }
    const lines = missing.map((t) => `  - ${t.path}: ${IssueGate.readCommand(t, d)}`).join('\n');
    return deny(
      `${PREFIX} ${missing.length} of ${d.templates.length} issue template(s) for ${repo}${from} have not been read this session.\n` +
        `Read each one (including config.yml), pick the best fit (see the file-issue skill), then retry:\n${lines}`,
      repo,
    );
  }
}
