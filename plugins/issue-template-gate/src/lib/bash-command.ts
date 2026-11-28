// BashCommand: one Bash tool command, parsed once. Owns finding gated issue creates
// (gh issue create, gh api POST issues, gh api graphql createIssue), template reads, and GH_REPO.

import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { cleanEndpoint, effectiveMethod, type GraphqlCall, parseGhApi, parseGraphql, repoFlag } from './gh-api-args.ts';
import { ASSIGN, type Segment, segments, tokenize } from './shell-tokenizer.ts';
import { parseGithubFileUrl, safeDecode } from './templates.ts';

/**
 * A gated issue create. `repo` may hold `{owner}/{repo}` placeholders, or be null (resolve from cwd).
 * `repositoryId` is set for a GraphQL createIssue that names its repo by node id.
 */
export interface IssueCreate {
  via: 'gh-issue-create' | 'gh-api' | 'gh-graphql' | 'mcp';
  repo: string | null;
  repositoryId?: string;
}

/** A local file argument to a read verb, with the effective cwd at that point (tracks `cd`). */
export interface FileArg {
  cwd: string;
  arg: string;
}

export interface BashReads {
  files: FileArg[];
  remote: { repo: string; path: string }[];
}

const READ_VERBS = new Set(['cat', 'head', 'tail', 'less', 'more', 'bat', 'batcat', 'sed', 'awk', 'gawk', 'jq', 'yq', 'base64']);
const basename = (p: string) => p.slice(p.lastIndexOf('/') + 1);
const str = (v: unknown): string | undefined => (typeof v === 'string' && v ? v : undefined);

function readText(cwd: string, file: string | null): string | null {
  if (!file || file === '-') return null;
  try {
    return readFileSync(resolve(cwd, file), 'utf8');
  } catch {
    return null;
  }
}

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

  /** Every gated issue create, in command order. GraphQL query/input files resolve against `cwd`. */
  issueCreates(cwd = '.'): IssueCreate[] {
    if (!/\bgh\b/.test(this.text)) return [];
    const out: IssueCreate[] = [];
    const envRepo = this.ghRepoEnv();
    for (const seg of this.segments) {
      if (basename(seg.argv[0]) !== 'gh') continue;
      const args = seg.argv.slice(1);
      const positional = args.filter((a) => !a.startsWith('-'));
      if (positional[0] === 'issue' && (positional[1] === 'create' || positional[1] === 'new')) {
        out.push({ via: 'gh-issue-create', repo: repoFlag(args) ?? seg.env.GH_REPO ?? envRepo });
        continue;
      }
      if (args[0] !== 'api') continue;
      const call = parseGhApi(args.slice(1));
      if (call.endpoint === 'graphql') {
        const g = BashCommand.graphqlCreate(parseGraphql(args.slice(1), this.text), cwd);
        if (g) out.push(g);
        continue;
      }
      if (!call.endpoint || effectiveMethod(call) !== 'POST') continue;
      const m = cleanEndpoint(call.endpoint).match(/^repos\/([^/]+)\/([^/]+)\/issues\/?$/);
      if (m) out.push({ via: 'gh-api', repo: `${m[1]}/${m[2]}` });
    }
    return out;
  }

  /**
   * Is a `gh api graphql` call a createIssue mutation, and what repo hints does it carry?
   * Query text comes from -f/-F query=..., -F query=@file, or --input JSON; when none of those is
   * readable (e.g. a heredoc on stdin) the whole command text is searched instead.
   */
  static graphqlCreate(g: GraphqlCall, cwd: string): IssueCreate | null {
    const texts: string[] = [];
    let vars: Record<string, unknown> = { ...g.vars };
    if (g.query) texts.push(g.query);
    const qf = readText(cwd, g.queryFile);
    if (qf) texts.push(qf);
    const input = readText(cwd, g.inputFile);
    if (input) {
      try {
        const body = JSON.parse(input) as { query?: unknown; variables?: Record<string, unknown> };
        if (typeof body.query === 'string') texts.push(body.query);
        if (body.variables && typeof body.variables === 'object') vars = { ...body.variables, ...vars };
      } catch {
        texts.push(input);
      }
    }
    const text = texts.length ? texts.join('\n') : g.commandText;
    if (!/\bcreateIssue\b/.test(text)) return null;

    const nested = vars.input && typeof vars.input === 'object' ? (vars.input as Record<string, unknown>) : {};
    const repositoryId =
      str(vars.repositoryId) ?? str(nested.repositoryId) ?? str(vars.repoId) ?? text.match(/repositoryId\s*:\s*\\?"([^"\\]+)\\?"/)?.[1];
    if (repositoryId) return { via: 'gh-graphql', repo: null, repositoryId };
    const owner = str(vars.owner);
    const name = str(vars.name) ?? str(vars.repo) ?? str(vars.repository);
    return { via: 'gh-graphql', repo: owner && name ? `${owner}/${name}` : null };
  }

  /** Template reads: local file args of read verbs (tracking `cd`), gh api contents, curl/wget raw URLs. */
  templateReads(cwd: string): BashReads {
    const files: FileArg[] = [];
    const remote: { repo: string; path: string }[] = [];
    let dir = cwd;
    for (const seg of this.segments) {
      const verb = basename(seg.argv[0]);
      const args = seg.argv.slice(1);
      if (verb === 'cd') {
        const target = args.find((a) => !a.startsWith('-'));
        if (target) dir = target.startsWith('/') ? target : `${dir.replace(/\/+$/, '')}/${target}`;
        continue;
      }
      if (READ_VERBS.has(verb)) {
        for (const a of args) if (!a.startsWith('-') && a.length > 0) files.push({ cwd: dir, arg: a });
        continue;
      }
      if (verb === 'gh' && args[0] === 'api') {
        const call = parseGhApi(args.slice(1));
        if (!call.endpoint || effectiveMethod(call) !== 'GET') continue;
        const m = cleanEndpoint(call.endpoint).match(/^repos\/([^/]+)\/([^/]+)\/contents\/(.+)$/);
        if (m) remote.push({ repo: `${m[1]}/${m[2]}`, path: safeDecode(m[3]) });
        continue;
      }
      if (verb === 'curl' || verb === 'wget') {
        for (const a of args) {
          const hit = parseGithubFileUrl(a);
          if (hit) remote.push(hit);
        }
      }
    }
    return { files, remote };
  }
}
