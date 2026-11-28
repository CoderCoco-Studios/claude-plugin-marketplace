// BashCommand: one Bash tool command, parsed once. Owns finding gated issue creates
// (gh issue create, gh api POST issues, gh api graphql createIssue), template reads, and GH_REPO.

import { homedir } from 'node:os';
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
  /** The segment's raw text, quotes and redirections intact. */
  raw: string;
}

/** The body of a double-quoted command substitution, with the shell state in effect where it runs. */
interface Substitution {
  body: string;
  cwd: string;
  ghRepo: string | null;
}

/** A local file argument to a read verb, with the effective cwd at that point (tracks `cd`). */
export interface FileArg {
  cwd: string;
  arg: string;
  /** Set when the verb shows at most this many lines of the file (`head`, `tail`); 0 = part only. */
  maxLines?: number;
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
const SHELLS = new Set(['bash', 'sh', 'zsh', 'dash', 'ksh']);
const basename = (p: string) => p.slice(p.lastIndexOf('/') + 1);
/** Stdout sent to /dev/null: the output, and so the template, was never seen. */
const STDOUT_DISCARDED = /(^|[\s;&|])(1?>>?|&>>?)\s*\/dev\/null\b/;

/** Expand a leading `~` and `$HOME`/`${HOME}` in a `cd` target. */
function expandHome(p: string): string {
  const home = process.env.HOME || homedir();
  return p.replace(/^~(?=\/|$)/, home).replace(/\$\{HOME\}|\$HOME\b/g, home);
}

/**
 * How many lines a `head`/`tail` call shows: undefined when it is not one, 0 when only part of
 * any file (byte counts, `tail -n +K` with K > 1), else the line count (10 by default).
 */
function lineLimit(verb: string, args: string[]): number | undefined {
  if (verb !== 'head' && verb !== 'tail') return undefined;
  let n = 10;
  for (let i = 0; i < args.length; i++) {
    const a = args[i];
    let v: string | undefined;
    if (a === '-n' || a === '--lines') v = args[++i];
    else if (a.startsWith('--lines=')) v = a.slice('--lines='.length);
    else if (/^-n./.test(a)) v = a.slice(2);
    else if (/^-\d+$/.test(a)) v = a.slice(1);
    else if (a === '-c' || a === '--bytes' || /^-c./.test(a) || a.startsWith('--bytes=')) return 0;
    if (v === undefined) continue;
    if (verb === 'tail' && v.startsWith('+')) return Number(v.slice(1)) <= 1 ? Infinity : 0;
    n = Number(v.replace(/^-/, ''));
    if (!Number.isFinite(n)) return 0;
  }
  return n;
}

/** File operands of a read verb: non-flag words, skipping the values of `head`/`tail` -n/-c. */
function fileOperands(verb: string, args: string[]): string[] {
  const out: string[] = [];
  for (let i = 0; i < args.length; i++) {
    const a = args[i];
    if ((verb === 'head' || verb === 'tail') && ['-n', '-c', '--lines', '--bytes'].includes(a)) i++;
    else if (!a.startsWith('-') && a.length > 0) out.push(a);
  }
  return out;
}

/** `sed -n …` or a script that quits early (`5q`) prints only part of the file. */
function sedPartial(args: string[]): boolean {
  return args.some((a) => /^-[a-zA-Z]*n[a-zA-Z]*$/.test(a) || a === '--quiet' || a === '--silent' || /^\d+q$/.test(a));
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

  /**
   * Walk the simple commands in order with the shell state each one sees: the directory (after
   * `cd`) and GH_REPO (a prefix assignment applies to its own command only; `export GH_REPO=` and
   * bare assignments apply from that point on).
   */
  private steps(cwd: string, ghRepo: string | null = null): Step[] {
    return this.walk(cwd, ghRepo).steps;
  }

  /**
   * The steps, plus the double-quoted command substitutions of every segment (including `cd`,
   * `export` and bare assignments) with the state they run in. Heredoc bodies are stripped for
   * the substitution scan, so their text is not taken for commands.
   */
  private walk(cwd: string, ghRepo: string | null): { steps: Step[]; subs: Substitution[] } {
    const steps: Step[] = [];
    const subs: Substitution[] = [];
    let dir = cwd;
    let shellRepo = ghRepo;
    const text = stripHeredocs(this.text);
    const ranges: [number, number][] = [];
    const all = tokenize(text, ranges);
    for (let k = 0; k < all.length; k++) {
      const seg = toSegment(all[k]);
      // `&>` ends the segment at its `&`; keep the redirection with the command it belongs to.
      const raw = text.slice(ranges[k][0], ranges[k][1]) + (text.slice(ranges[k][1]).match(/^&>>?\s*\S+/)?.[0] ?? '');
      // Substitutions run before the command itself, so before its prefix GH_REPO or its `cd`.
      for (const body of quotedSubstitutions(raw)) subs.push({ body, cwd: dir, ghRepo: shellRepo });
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
        const target = expandHome(seg.argv.slice(1).find((a) => !a.startsWith('-')) ?? '~');
        dir = target.startsWith('/') ? target : `${dir.replace(/\/+$/, '')}/${target}`;
        continue;
      }
      steps.push({ seg, cwd: dir, ghRepo: 'GH_REPO' in seg.env ? seg.env.GH_REPO || null : shellRepo, raw });
    }
    return { steps, subs };
  }

  /** True when a gh api call's --jq/-q/--template filter does not select the file content. */
  static filtersOutContent(args: string[]): boolean {
    for (let i = 0; i < args.length; i++) {
      const a = args[i];
      let expr: string | undefined;
      if (['-q', '--jq', '-t', '--template'].includes(a)) expr = args[i + 1] ?? '';
      else if (/^--(jq|template)=/.test(a)) expr = a.slice(a.indexOf('=') + 1);
      else if (/^-[qt]./.test(a)) expr = a.slice(2);
      if (expr !== undefined && !/\bcontent\b/.test(expr)) return true;
    }
    return false;
  }

  /** The command text a `bash -c '…'` or `eval …` step runs, or null. */
  static innerCommand(argv: string[]): string | null {
    const verb = basename(argv[0]);
    if (verb === 'eval') return argv.slice(1).join(' ');
    if (!SHELLS.has(verb)) return null;
    for (let i = 1; i < argv.length; i++) {
      const a = argv[i];
      if (a === '--') return null;
      if (/^-[a-zA-Z]*c[a-zA-Z]*$/.test(a)) return argv[i + 1] ?? null;
      if (!a.startsWith('-') && !a.startsWith('+')) return null; // a script file
    }
    return null;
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
    const { steps, subs } = this.walk(cwd, ghRepo);
    for (const step of steps) {
      const seg = step.seg;
      const inner = BashCommand.innerCommand(seg.argv);
      if (inner !== null) {
        out.push(...new BashCommand(inner).issueCreates(step.cwd, step.ghRepo));
        continue;
      }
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
    for (const s of subs) out.push(...new BashCommand(s.body).issueCreates(s.cwd, s.ghRepo));
    return out;
  }

  /** Template reads: local file args of read verbs (tracking `cd`), gh api contents, curl/wget raw URLs. */
  templateReads(cwd: string): BashReads {
    const files: FileArg[] = [];
    const remote: RemoteRead[] = [];
    for (const { seg, cwd: dir, ghRepo, raw } of this.steps(cwd)) {
      const verb = basename(seg.argv[0]);
      const args = seg.argv.slice(1);
      // Output thrown away: nothing was seen.
      if (STDOUT_DISCARDED.test(raw)) continue;
      if (READ_VERBS.has(verb)) {
        if (verb === 'sed' && sedPartial(args)) continue;
        const maxLines = lineLimit(verb, args);
        for (const a of fileOperands(verb, args)) files.push({ cwd: dir, arg: a, ...(maxLines === undefined ? {} : { maxLines }) });
        continue;
      }
      if (verb === 'gh' && args[0] === 'api') {
        // --silent prints nothing, so the template was not actually seen.
        if (args.includes('--silent')) continue;
        // A --jq/--template filter shows only what it selects; it counts only if that is the content.
        if (BashCommand.filtersOutContent(args)) continue;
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
