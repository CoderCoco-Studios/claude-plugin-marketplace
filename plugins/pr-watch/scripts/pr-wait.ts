/**
 * Waits once on a GitHub PR's CI and exits with a code that says what to do next.
 * Intended to run as a background Bash task (not under Monitor).
 *
 * Usage: bun run pr-wait.ts <pr-number> [owner/name] [--sha <sha>|--sha=<sha>]
 *
 *   <pr-number>   PR number (digits only).
 *   owner/name    Repository to query. Defaults to the repo of the current directory;
 *                 owner/name for printed commands then comes from the PR URL.
 *   --sha <sha>   7-40 hex chars. Wait until the PR head starts with this SHA before
 *                 reading any check (use right after `git push`).
 *
 * Phases: merge state -> head match (--sha only) -> checks started and settled -> completion.
 *
 * Exit codes:
 *   0 every check passed or was skipped, or the PR is merged/closed
 *   1 a check failed or was cancelled
 *   2 bad arguments, or the PR could not be read
 *   3 merge conflict (CONFLICTING/DIRTY), at start or during the wait
 *   4 no check started within START_TIMEOUT
 *   5 head moved during the wait, or never reached --sha within START_TIMEOUT
 *   6 checks still pending after MAX_WAIT
 *
 * Env (integer seconds): START_TIMEOUT (300), POLL (30), MAX_WAIT (3600), SETTLE (15), MIN_WAIT (90).
 */

/** Parsed command-line options. */
export interface Options {
  /** PR number as a string of digits. */
  pr: string;
  /** owner/name, or null to let gh infer the repo from the current directory. */
  repo: string | null;
  /** Expected head SHA prefix (7-40 hex chars), or null when not waiting for a push. */
  sha: string | null;
}

/** Timing tunables, all in seconds. */
export interface Tunables {
  /** Bound on the head-match and checks-started phases. */
  startTimeout: number;
  /** Gap between completion-phase polls. */
  poll: number;
  /** Bound on the completion phase. */
  maxWait: number;
  /** Gap between checks-started polls, head-match reads, and before a confirmation poll. */
  settle: number;
  /** Earliest a pass is accepted, measured from the start of the checks-started phase. */
  minWait: number;
}

/** Defaults for the tunables (PRW-WAIT-013). */
export const DEFAULT_TUNABLES: Tunables = { startTimeout: 300, poll: 30, maxWait: 3600, settle: 15, minWait: 90 };

/** Captured result of one gh invocation. */
export interface GhResult {
  code: number;
  stdout: string;
  stderr: string;
}

/** Injected I/O, so tests can script gh and drive a fake clock. */
export interface Deps {
  /** Runs `gh` with the given args; never throws for a non-zero exit. */
  gh(args: string[]): Promise<GhResult>;
  /** Waits `ms` milliseconds. */
  sleep(ms: number): Promise<void>;
  /** Current time in milliseconds. */
  now(): number;
  /** Prints one line (already prefixed). */
  log(line: string): void;
}

/** One entry of `gh pr checks --json name,bucket,link,workflow`. */
export interface Check {
  name: string;
  /** pass, fail, pending, skipping, or cancel. */
  bucket: string;
  link: string;
  /** Workflow name; empty for checks not produced by a workflow. */
  workflow: string;
}

export const USAGE = 'usage: pr-wait.ts <pr-number> [owner/name] [--sha <sha>]';

/** Matches a plain owner/name repo slug. */
const REPO = /^[\w.-]+\/[\w.-]+$/;
/** Matches a --sha value. */
const SHA = /^[0-9a-fA-F]{7,40}$/;
/** Matches a tunable value. */
const TUNABLE = /^[1-9][0-9]*$/;

/**
 * Parses CLI args (without the bun/script prefix). Pure.
 * @spec PRW-WAIT-010, PRW-WAIT-011, PRW-WAIT-012
 * @param argv Arguments after the script name.
 * @returns Parsed Options, or `{ error }` describing the usage problem.
 */
export function parseArgs(argv: string[]): Options | { error: string } {
  const positionals: string[] = [];
  let sha: string | null = null;

  for (let i = 0; i < argv.length; i++) {
    const a = argv[i]!;
    if (a === '--sha' || a.startsWith('--sha=')) {
      const v = a === '--sha' ? argv[++i] : a.slice('--sha='.length);
      if (v === undefined || v === '') return { error: 'missing value for --sha' };
      if (!SHA.test(v)) return { error: `--sha must be 7-40 hex characters: ${v}` };
      sha = v;
    } else if (a.startsWith('--')) {
      return { error: `unknown flag: ${a}` };
    } else {
      positionals.push(a);
    }
  }

  const [pr, repo, ...extra] = positionals;
  if (pr === undefined) return { error: 'missing <pr-number>' };
  if (!/^\d+$/.test(pr)) return { error: `PR number must be digits: ${pr}` };
  if (repo !== undefined && !REPO.test(repo)) return { error: `invalid owner/name: ${repo}` };
  if (extra.length > 0) return { error: `unexpected argument: ${extra[0]}` };
  return { pr, repo: repo ?? null, sha };
}

/**
 * Reads the timing tunables from the environment; a value not matching
 * `^[1-9][0-9]*$` falls back to its default. Pure.
 * @spec PRW-WAIT-013
 * @param env Environment variables (e.g. process.env).
 */
export function readTunables(env: Record<string, string | undefined>): Tunables {
  const read = (key: string, def: number): number => {
    const v = env[key];
    return v !== undefined && TUNABLE.test(v) ? Number(v) : def;
  };
  return {
    startTimeout: read('START_TIMEOUT', DEFAULT_TUNABLES.startTimeout),
    poll: read('POLL', DEFAULT_TUNABLES.poll),
    maxWait: read('MAX_WAIT', DEFAULT_TUNABLES.maxWait),
    settle: read('SETTLE', DEFAULT_TUNABLES.settle),
    minWait: read('MIN_WAIT', DEFAULT_TUNABLES.minWait),
  };
}

/**
 * A check's identity: workflow name together with check name. Pure.
 * @spec PRW-WAIT-040
 */
export function checkIdentity(c: Check): string {
  // JSON keeps the two parts unambiguous even when a name contains "/".
  return JSON.stringify([c.workflow, c.name]);
}

/**
 * A check's printed label: `<workflow>/<name>`, or `<name>` when the workflow is empty. Pure.
 * @spec PRW-WAIT-016
 */
export function checkLabel(c: Check): string {
  return c.workflow ? `${c.workflow}/${c.name}` : c.name;
}

/** Counts each identity in a check list. */
function counts(checks: Check[]): Map<string, number> {
  const m = new Map<string, number>();
  for (const c of checks) {
    const k = checkIdentity(c);
    m.set(k, (m.get(k) ?? 0) + 1);
  }
  return m;
}

/**
 * How many identities were added and removed going from `prev` to `next`,
 * counting duplicates (multiset difference). Pure.
 * @spec PRW-WAIT-059
 */
export function multisetChange(prev: Check[], next: Check[]): { added: number; removed: number } {
  const a = counts(prev);
  const b = counts(next);
  let added = 0;
  let removed = 0;
  for (const [k, n] of b) added += Math.max(0, n - (a.get(k) ?? 0));
  for (const [k, n] of a) removed += Math.max(0, n - (b.get(k) ?? 0));
  return { added, removed };
}

/** Whether two check lists hold the same multiset of identities. Pure. */
export function sameMultiset(a: Check[], b: Check[]): boolean {
  const { added, removed } = multisetChange(a, b);
  return added === 0 && removed === 0;
}

/** Buckets that count as success. */
const OK_BUCKETS = new Set(['pass', 'skipping']);

/**
 * Outcome of one checks poll: `pending` when there are no checks or any is pending,
 * `pass` when every check passed or was skipped, else `fail`. Pure.
 */
export function outcome(checks: Check[]): 'pending' | 'pass' | 'fail' {
  if (checks.length === 0 || checks.some((c) => c.bucket === 'pending')) return 'pending';
  return checks.every((c) => OK_BUCKETS.has(c.bucket)) ? 'pass' : 'fail';
}

/**
 * The GitHub Actions run id in a check link (`/actions/runs/<id>`), or null. Pure.
 */
export function runIdOf(link: string): string | null {
  return /\/actions\/runs\/(\d+)/.exec(link)?.[1] ?? null;
}

/**
 * Exit-1 detail (unprefixed): one `  x <label>  <link>` line per check that neither
 * passed nor was skipped, then one `gh run view <id> --log-failed -R <owner/name>`
 * line per distinct Actions run among those checks. Pure.
 * @spec PRW-WAIT-065, PRW-WAIT-066
 * @param checks The accepted checks poll.
 * @param repo owner/name for the printed commands; `-R` is omitted when null.
 */
export function failureLines(checks: Check[], repo: string | null): string[] {
  const failed = checks.filter((c) => !OK_BUCKETS.has(c.bucket));
  const lines = failed.map((c) => `  x ${checkLabel(c)}  ${c.link}`);
  const ids = new Set<string>();
  for (const c of failed) {
    const id = runIdOf(c.link);
    if (id) ids.add(id);
  }
  for (const id of ids) lines.push(`gh run view ${id} --log-failed${repo ? ` -R ${repo}` : ''}`);
  return lines;
}

/**
 * The review-state lines (unprefixed): `review: <decision|NONE>, <n> unresolved thread(s)`,
 * followed by a CodeRabbit note when a coderabbit-named check passed but the review is not
 * clean; or `review: unavailable` (and no note) when either value is unknown. Pure.
 * @spec PRW-WAIT-070, PRW-WAIT-072, PRW-WAIT-073
 * @param decision reviewDecision ('' when none), or null when it could not be read.
 * @param unresolved Unresolved thread count, or null when it could not be read.
 * @param lastChecks The most recent successful checks poll.
 */
export function reviewLines(decision: string | null, unresolved: number | null, lastChecks: Check[]): string[] {
  if (decision === null || unresolved === null) return ['review: unavailable'];
  const lines = [`review: ${decision || 'NONE'}, ${unresolved} unresolved thread(s)`];
  const coderabbitPassed = lastChecks.some((c) => /coderabbit/i.test(c.name) && c.bucket === 'pass');
  if (coderabbitPassed && (decision !== 'APPROVED' || unresolved > 0)) {
    lines.push('note: a passing CodeRabbit check is not an approval: read the review threads');
  }
  return lines;
}

/** Paginated GraphQL query over the PR's review threads. */
const REVIEW_QUERY =
  'query($owner:String!,$name:String!,$number:Int!,$endCursor:String){repository(owner:$owner,name:$name){pullRequest(number:$number){reviewThreads(first:100,after:$endCursor){nodes{isResolved} pageInfo{hasNextPage endCursor}}}}}';

/** jq filter that prints the unresolved count of one page. */
const REVIEW_JQ = '[.data.repository.pullRequest.reviewThreads.nodes[]|select(.isResolved==false)]|length';

/** Subset of `gh pr view --json` that the waiter reads. */
interface PrView {
  state: string;
  mergeable: string;
  mergeStateStatus: string;
  headRefOid: string;
  url: string;
}

/** Parses JSON, returning null on failure. */
function tryJson(s: string): unknown {
  try {
    return JSON.parse(s);
  } catch {
    return null;
  }
}

/** Normalizes a gh field to a string. */
const str = (v: unknown): string => (typeof v === 'string' ? v : '');

/** Parses `owner/name` from a PR URL. */
function repoFromUrl(url: string): string | null {
  return /^https?:\/\/[^/]+\/([^/]+\/[^/]+)\/pull\/\d+/.exec(url)?.[1] ?? null;
}

/**
 * Drives the four phases and returns the exit code (PRW-WAIT-020..074).
 * @param opts Parsed options plus tunables (seconds).
 * @param deps Injected gh, sleep, clock, and log.
 * @returns The process exit code, 0-6.
 */
export async function run(opts: Options & Tunables, deps: Deps): Promise<number> {
  const { pr } = opts;
  const repoFlag = opts.repo ? ['-R', opts.repo] : [];
  const sec = (s: number) => s * 1000;
  // @spec PRW-WAIT-015: every printed line carries the prefix.
  const say = (msg: string) => deps.log(`[pr-wait #${pr}] ${msg}`);

  let nwo = opts.repo; // owner/name for printed commands and the GraphQL query
  let lastChecks: Check[] = []; // most recent successful checks poll

  /** Reads the PR with the given fields; null when gh fails or prints non-JSON. */
  const view = async (fields: string): Promise<PrView | null> => {
    const r = await deps.gh(['pr', 'view', pr, ...repoFlag, '--json', fields]);
    if (r.code !== 0) return null;
    const j = tryJson(r.stdout);
    if (!j || typeof j !== 'object') return null;
    const o = j as Record<string, unknown>;
    return {
      state: str(o.state),
      mergeable: str(o.mergeable),
      mergeStateStatus: str(o.mergeStateStatus),
      headRefOid: str(o.headRefOid),
      url: str(o.url),
    };
  };

  /**
   * One checks poll; null for a missed poll.
   * @spec PRW-WAIT-043, PRW-WAIT-044, PRW-WAIT-045
   */
  const pollChecks = async (): Promise<Check[] | null> => {
    const r = await deps.gh(['pr', 'checks', pr, ...repoFlag, '--json', 'name,bucket,link,workflow']);
    // gh exits 8 while checks are pending, but stdout is still the JSON array.
    const j = tryJson(r.stdout);
    let checks: Check[] | null = null;
    if (Array.isArray(j)) {
      checks = j.map((x) => {
        const o = (x ?? {}) as Record<string, unknown>;
        return { name: str(o.name), bucket: str(o.bucket), link: str(o.link), workflow: str(o.workflow) };
      });
    } else if (/no checks reported/i.test(r.stderr) || /no checks reported/i.test(r.stdout)) {
      checks = [];
    }
    if (checks) lastChecks = checks;
    return checks;
  };

  /**
   * Prints the review line (and CodeRabbit note) last, then returns `code`.
   * @spec PRW-WAIT-070, PRW-WAIT-071, PRW-WAIT-073, PRW-WAIT-074
   */
  const finish = async (code: number): Promise<number> => {
    let decision: string | null = null;
    const d = await deps.gh(['pr', 'view', pr, ...repoFlag, '--json', 'reviewDecision']);
    const dj = d.code === 0 ? tryJson(d.stdout) : null;
    if (dj && typeof dj === 'object' && !Array.isArray(dj)) {
      const v = (dj as Record<string, unknown>).reviewDecision;
      decision = typeof v === 'string' ? v : v == null ? '' : null;
    }

    let unresolved: number | null = null;
    if (decision !== null && nwo) {
      const [owner, name] = nwo.split('/') as [string, string];
      const g = await deps.gh([
        'api', 'graphql', '--paginate',
        // owner/name as strings (-f) so a numeric-looking slug is not sent as a JSON number.
        '-f', `owner=${owner}`, '-f', `name=${name}`, '-F', `number=${pr}`,
        '-f', `query=${REVIEW_QUERY}`,
        '--jq', REVIEW_JQ,
      ]);
      if (g.code === 0) {
        // --paginate with --jq prints one count per page; sum them.
        const pages = g.stdout.split('\n').map((l) => l.trim()).filter((l) => l !== '');
        if (pages.every((l) => /^\d+$/.test(l))) unresolved = pages.reduce((s, l) => s + Number(l), 0);
      }
    }

    // The exit code is fixed before the review is read and never depends on it.
    for (const line of reviewLines(decision, unresolved, lastChecks)) say(line);
    return code;
  };

  // ---- Phase 1: merge state. @spec PRW-WAIT-020, PRW-WAIT-021, PRW-WAIT-022, PRW-WAIT-023, PRW-WAIT-024
  let pv: PrView | null = null;
  for (let i = 1; i <= 6; i++) {
    pv = await view('state,mergeable,mergeStateStatus,headRefOid,url');
    if (!pv) {
      say('cannot read PR');
      return 2;
    }
    // A merged or closed PR often reports UNKNOWN mergeability forever; don't retry it.
    if (pv.state === 'MERGED' || pv.state === 'CLOSED') break;
    if (pv.mergeable !== 'UNKNOWN' && pv.mergeStateStatus !== 'UNKNOWN') break;
    if (i < 6) await deps.sleep(5000);
  }
  const start = pv!;
  // @spec PRW-WAIT-014: owner/name for printed commands comes from the PR URL when not given.
  nwo ??= repoFromUrl(start.url);
  say(`state: ${start.state} ${start.mergeable} ${start.mergeStateStatus}`);

  if (start.state === 'MERGED' || start.state === 'CLOSED') {
    say(`PR is ${start.state}`);
    return finish(0);
  }
  if (start.mergeable === 'CONFLICTING' || start.mergeStateStatus === 'DIRTY') {
    say('MERGE CONFLICT: CI will not run until the base is merged in (git merge origin/<base>), resolve, push, re-run.');
    return finish(3);
  }

  // ---- Phase 2: head match (--sha only). @spec PRW-WAIT-030, PRW-WAIT-031, PRW-WAIT-032, PRW-WAIT-033
  let head = start.headRefOid;
  if (opts.sha) {
    const want = opts.sha.toLowerCase();
    const t0 = deps.now();
    while (!head.toLowerCase().startsWith(want)) {
      if (deps.now() - t0 >= sec(opts.startTimeout)) {
        say(`head is ${head || 'unknown'}, expected ${opts.sha}: push not picked up yet or someone else pushed; re-run`);
        return finish(5);
      }
      await deps.sleep(sec(opts.settle));
      head = (await view('headRefOid'))?.headRefOid ?? '';
    }
  }
  const pinned = head;
  say(`head: ${pinned}`);

  // ---- Phase 3: checks started and settled.
  // @spec PRW-WAIT-041, PRW-WAIT-042, PRW-WAIT-045, PRW-WAIT-046
  const checksT0 = deps.now(); // start of the checks-started phase; MIN_WAIT counts from here
  {
    const t0 = checksT0;
    let prev: number | null = null; // count of the most recent poll that was not missed
    for (;;) {
      const checks = await pollChecks();
      if (checks) {
        const n = checks.length;
        if (n > 0 && n === prev) {
          say(`${n} check(s) registered`);
          break;
        }
        prev = n;
      }
      if (deps.now() - t0 >= sec(opts.startTimeout)) {
        if (prev !== null && prev > 0) {
          say(`${prev} check(s) registered, count still changing after ${opts.startTimeout}s: continuing`);
          break;
        }
        say(
          `NO CHECKS STARTED after ${opts.startTimeout}s. Likely: Actions policy blocking the event (e.g. pull_request_target), ` +
            'workflow triggers or paths filters, a disabled workflow, or the push not picked up.',
        );
        return finish(4);
      }
      await deps.sleep(sec(opts.settle));
    }
  }

  // ---- Phase 4: completion.
  // @spec PRW-WAIT-050, PRW-WAIT-051, PRW-WAIT-052, PRW-WAIT-053, PRW-WAIT-054, PRW-WAIT-055, PRW-WAIT-056,
  //       PRW-WAIT-057, PRW-WAIT-058, PRW-WAIT-059, PRW-WAIT-060, PRW-WAIT-061, PRW-WAIT-062, PRW-WAIT-063,
  //       PRW-WAIT-064, PRW-WAIT-067, PRW-WAIT-068, PRW-WAIT-069
  const t0 = deps.now();
  let prevPoll: Check[] | null = null; // previous completion poll that was not missed
  let pending = 0; // pending count at the last successful poll

  const timedOut = () => deps.now() - t0 >= sec(opts.maxWait);
  const timeout = () => {
    say(`timed out after ${opts.maxWait}s with ${pending} check(s) pending`);
    return finish(6);
  };

  /**
   * One full completion poll: the PR read and its exit conditions, then the checks.
   * Returns an exit code, or the checks (null for a missed poll).
   * @spec PRW-WAIT-050, PRW-WAIT-051, PRW-WAIT-067
   */
  const completionPoll = async (): Promise<{ exit: number } | { checks: Check[] | null }> => {
    const v = await view('state,mergeable,mergeStateStatus,headRefOid');
    // A failed PR read misses the whole poll: the checks are not read and the pinned head is kept.
    if (!v) return { checks: null };
    if (v.state === 'MERGED' || v.state === 'CLOSED') {
      say(`PR is ${v.state}`);
      return { exit: 0 };
    }
    if (v.headRefOid && v.headRefOid !== pinned) {
      say(`head moved to ${v.headRefOid}: re-run pr-wait`);
      return { exit: 5 };
    }
    if (v.mergeStateStatus === 'DIRTY' || v.mergeable === 'CONFLICTING') {
      say('PR became conflicting (base moved): merge the base in (git merge origin/<base>), resolve, push, re-run');
      return { exit: 3 };
    }
    const checks = await pollChecks();
    if (checks) {
      if (prevPoll && !sameMultiset(prevPoll, checks)) {
        const { added, removed } = multisetChange(prevPoll, checks);
        say(`check set changed: ${added} added, ${removed} removed`);
      }
      prevPoll = checks;
      pending = checks.filter((c) => c.bucket === 'pending').length;
    }
    return { checks };
  };

  // A rejected confirmation poll, carried over to be treated as the next completion poll.
  let carried: { checks: Check[] | null } | null = null;
  // Delay before the next confirmation poll: SETTLE, or longer for a pass held under MIN_WAIT.
  let confirmDelay = sec(opts.settle);

  for (;;) {
    // MAX_WAIT applies to every completion poll, including one carried forward.
    if (timedOut()) return timeout();
    let checks: Check[] | null;
    if (carried) {
      checks = carried.checks;
      carried = null;
    } else {
      const p = await completionPoll();
      if ('exit' in p) return finish(p.exit);
      checks = p.checks;
    }

    // Zero checks or a missed poll counts as still pending.
    if (!checks || outcome(checks) === 'pending') {
      await deps.sleep(sec(opts.poll));
      continue;
    }

    // No check pending: confirm SETTLE seconds later. A confirmation scheduled before MAX_WAIT is made
    // even if MAX_WAIT passes meanwhile; one that would be scheduled after it times out instead.
    if (timedOut()) return timeout();
    await deps.sleep(confirmDelay);
    confirmDelay = sec(opts.settle);
    const p = await completionPoll();
    if ('exit' in p) return finish(p.exit);
    const confirm = p.checks;
    if (!confirm || outcome(confirm) === 'pending' || !sameMultiset(checks, confirm)) {
      carried = { checks: confirm };
      continue;
    }

    // @spec PRW-WAIT-068: a pass is not accepted before MIN_WAIT, because some checks (review bots such as
    // CodeRabbit) register a minute or so after a push. Hold it as the next completion poll and re-confirm
    // it after the longer of SETTLE and the time left until MIN_WAIT. @spec PRW-WAIT-069: a failure is
    // accepted at once, since a check registering later cannot turn it into a pass.
    const left = sec(opts.minWait) - (deps.now() - checksT0);
    if (outcome(confirm) === 'pass' && left > 0) {
      say(`all ${confirm.length} check(s) passed; waiting until ${opts.minWait}s for late-registering checks`);
      carried = { checks: confirm };
      confirmDelay = Math.max(sec(opts.settle), left);
      continue;
    }

    for (const c of confirm) say(`  ${checkLabel(c)}: ${c.bucket}`);
    if (outcome(confirm) === 'pass') {
      say('ALL CHECKS PASSED');
      return finish(0);
    }
    say('CHECKS FAILED');
    for (const line of failureLines(confirm, nwo)) say(line);
    return finish(1);
  }
}

/**
 * Runs `gh` with the given args, capturing output; never throws for a non-zero exit.
 * @param args Arguments after `gh`.
 */
async function gh(args: string[]): Promise<GhResult> {
  try {
    const p = Bun.spawn(['gh', ...args], { stdout: 'pipe', stderr: 'pipe' });
    const [stdout, stderr, code] = await Promise.all([
      new Response(p.stdout).text(),
      new Response(p.stderr).text(),
      p.exited,
    ]);
    return { code, stdout, stderr };
  } catch (err) {
    // gh missing from PATH: report as a failed call.
    return { code: 127, stdout: '', stderr: err instanceof Error ? err.message : String(err) };
  }
}

/** Entry point: parses args and env, runs the waiter, and exits with its code. */
async function main(): Promise<void> {
  const argv = process.argv.slice(2);
  const opts = parseArgs(argv);
  if ('error' in opts) {
    // @spec PRW-WAIT-012, PRW-WAIT-015: usage errors go to stderr, still prefixed.
    const n = argv.find((a) => /^\d+$/.test(a)) ?? '?';
    console.error(`[pr-wait #${n}] ${opts.error}\n[pr-wait #${n}] ${USAGE}`);
    process.exit(2);
  }

  const code = await run(
    { ...opts, ...readTunables(process.env) },
    { gh, sleep: (ms) => Bun.sleep(ms), now: () => Date.now(), log: (line) => console.log(line) },
  );
  process.exit(code);
}

if (import.meta.main) await main();
