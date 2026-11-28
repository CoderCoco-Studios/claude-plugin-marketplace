// BashCommand: one Bash tool command, parsed once. Owns finding gated issue creates
// (gh issue create, gh api POST issues, gh api graphql createIssue), template reads, and GH_REPO.

import { cleanEndpoint, effectiveMethod, parseGhApi, parseGraphql, repoFlag } from './gh-api-args.ts';
import { graphqlCreate } from './graphql-create.ts';
import { ASSIGN, quotedSubstitutions, type Segment, segments, stripHeredocs, tokenize, toSegment } from './shell-tokenizer.ts';
import { parseGithubFileUrl, safeDecode } from './templates.ts';

/**
 * A gated issue create. `repo` may hold `{owner}/{repo}` placeholders, or be null (resolve from cwd).
 * `repositoryId` is set for a GraphQL createIssue that names its repo by node id.
 */
export interface IssueCreate {
  via: 'gh-issue-create' | 'gh-api' | 'gh-graphql' | 'mcp';
  repo: string | null;
  repositoryId?: string;
  /** Directory the create runs in (tracks `cd`); absent for MCP. */
  cwd?: string;
  /** GH_REPO in effect for this command (prefix or earlier `export`); absent for MCP. */
  ghRepo?: string | null;
}

/** A simple command with the shell state in effect when it runs. */
interface Step {
  seg: Segment;
  cwd: string;
  ghRepo: string | null;
}

/** A local file argument to a read verb, with the effective cwd at that point (tracks `cd`). */
export interface FileArg {
  cwd: string;
  arg: string;
}

export interface RemoteRead {
  repo: string;
  path: string;
  /** For `{owner}/{repo}` placeholders: GH_REPO and directory in effect for that command. */
  ghRepo: string | null;
  cwd: string;
}

export interface BashReads {
  files: FileArg[];
  remote: RemoteRead[];
}

const READ_VERBS = new Set(['cat', 'head', 'tail', 'less', 'more', 'bat', 'batcat', 'sed', 'awk', 'gawk', 'jq', 'yq', 'base64']);
const basename = (p: string) => p.slice(p.lastIndexOf('/') + 1);

export class BashCommand {
  readonly segments: Segment[];

  constructor(readonly text: string) {
    this.segments = segments(text);
  }

  /** GH_REPO set anywhere in the command: as a prefix, a bare assignment, or `export GH_REPO=`. */
  ghRepoEnv(): string | null {
    let found: string | null = null;
    for (const words of tokenize(this.text)) {
      for (const w of words) {
        const m = w.match(ASSIGN);
        if (m && m[1] === 'GH_REPO') found = m[2];
      }
    }
    return found || null;
  }

  /**
   * Walk the simple commands in order with the shell state each one sees: the directory (after
   * `cd`) and GH_REPO (a prefix assignment applies to its own command only; `export GH_REPO=` and
   * bare assignments apply from that point on).
   */
  private steps(cwd: string, ghRepo: string | null = null): Step[] {
    const out: Step[] = [];
    let dir = cwd;
    let shellRepo = ghRepo;
    for (const words of tokenize(this.text)) {
      const seg = toSegment(words);
      if (seg.argv.length === 0) {
        if ('GH_REPO' in seg.env) shellRepo = seg.env.GH_REPO || null;
        continue;
      }
      if (seg.argv[0] === 'export') {
        for (const w of seg.argv.slice(1)) {
          const m = w.match(ASSIGN);
          if (m && m[1] === 'GH_REPO') shellRepo = m[2] || null;
        }
        continue;
      }
      if (seg.argv[0] === 'cd') {
        const target = seg.argv.slice(1).find((a) => !a.startsWith('-'));
        if (target) dir = target.startsWith('/') ? target : `${dir.replace(/\/+$/, '')}/${target}`;
        continue;
      }
      out.push({ seg, cwd: dir, ghRepo: 'GH_REPO' in seg.env ? seg.env.GH_REPO || null : shellRepo });
    }
    return out;
  }

  /** True for `gh issue create|new` argv (after `gh`), allowing `-R/--repo X` before the subcommand. */
  static isIssueCreate(args: string[]): boolean {
    const positional: string[] = [];
    for (let i = 0; i < args.length; i++) {
      const a = args[i];
      if (a === '-R' || a === '--repo') i++;
      else if (!a.startsWith('-')) positional.push(a);
    }
    return positional[0] === 'issue' && (positional[1] === 'create' || positional[1] === 'new');
  }

  /**
   * Every gated issue create, in command order, including those inside double-quoted command
   * substitutions. GraphQL query/input files resolve against the command's directory.
   */
  issueCreates(cwd = '.', ghRepo: string | null = null): IssueCreate[] {
    if (!/\bgh\b/.test(this.text)) return [];
    const out: IssueCreate[] = [];
    for (const step of this.steps(cwd, ghRepo)) {
      const seg = step.seg;
      if (basename(seg.argv[0]) !== 'gh') continue;
      const args = seg.argv.slice(1);
      if (BashCommand.isIssueCreate(args)) {
        out.push({ via: 'gh-issue-create', repo: repoFlag(args) ?? step.ghRepo, cwd: step.cwd, ghRepo: step.ghRepo });
        continue;
      }
      if (args[0] !== 'api') continue;
      const call = parseGhApi(args.slice(1));
      if (call.endpoint === 'graphql') {
        const g = graphqlCreate(parseGraphql(args.slice(1), this.text), step.cwd);
        if (g) out.push({ ...g, cwd: step.cwd, ghRepo: step.ghRepo });
        continue;
      }
      if (!call.endpoint || effectiveMethod(call) !== 'POST') continue;
      const m = cleanEndpoint(call.endpoint).match(/^repos\/([^/]+)\/([^/]+)\/issues\/?$/);
      if (m) out.push({ via: 'gh-api', repo: `${m[1]}/${m[2]}`, cwd: step.cwd, ghRepo: step.ghRepo });
    }
    for (const body of quotedSubstitutions(stripHeredocs(this.text))) {
      out.push(...new BashCommand(body).issueCreates(cwd, ghRepo));
    }
    return out;
  }

  /** Template reads: local file args of read verbs (tracking `cd`), gh api contents, curl/wget raw URLs. */
  templateReads(cwd: string): BashReads {
    const files: FileArg[] = [];
    const remote: RemoteRead[] = [];
    for (const { seg, cwd: dir, ghRepo } of this.steps(cwd)) {
      const verb = basename(seg.argv[0]);
      const args = seg.argv.slice(1);
      if (READ_VERBS.has(verb)) {
        for (const a of args) if (!a.startsWith('-') && a.length > 0) files.push({ cwd: dir, arg: a });
        continue;
      }
      if (verb === 'gh' && args[0] === 'api') {
        // --silent prints nothing, so the template was not actually seen.
        if (args.includes('--silent')) continue;
        const call = parseGhApi(args.slice(1));
        if (!call.endpoint || effectiveMethod(call) !== 'GET') continue;
        const m = cleanEndpoint(call.endpoint).match(/^repos\/([^/]+)\/([^/]+)\/contents\/(.+)$/);
        if (m) remote.push({ repo: `${m[1]}/${m[2]}`, path: safeDecode(m[3]), ghRepo, cwd: dir });
        continue;
      }
      if (verb === 'curl' || verb === 'wget') {
        for (const a of args) {
          const hit = parseGithubFileUrl(a);
          if (hit) remote.push({ ...hit, ghRepo, cwd: dir });
        }
      }
    }
    return { files, remote };
  }
}
