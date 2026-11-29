import { expect, test } from 'bun:test';
import { join } from 'node:path';
import {
  type Check,
  type Deps,
  type GhResult,
  DEFAULT_TUNABLES,
  checkIdentity,
  checkLabel,
  failureLines,
  multisetChange,
  outcome,
  parseArgs,
  readTunables,
  reviewLines,
  run,
  runIdOf,
  sameMultiset,
} from './pr-wait.ts';

// ---------------------------------------------------------------------------
// Test harness: a scripted fake `gh` and a fake clock where sleep advances now.
// ---------------------------------------------------------------------------

/** One scripted gh response; a function is called per use (for generated sequences). */
type Resp = GhResult | ((callIndex: number) => GhResult);

/** Per-call-type response sequences. The last entry of a sequence repeats forever. */
interface Script {
  /** Full PR reads (merge-state and completion polls). */
  view?: Resp[];
  /** `--json headRefOid` reads during head match. */
  head?: Resp[];
  /** `gh pr checks` polls. */
  checks?: Resp[];
  /** `--json reviewDecision` read. */
  decision?: Resp;
  /** `gh api graphql` unresolved-thread count. */
  threads?: Resp;
}

const SHA = 'abc1234def5678abc1234def5678abc1234def56';
const URL = 'https://github.com/o/r/pull/7';
const T = DEFAULT_TUNABLES;

const ok = (stdout: string): GhResult => ({ code: 0, stdout, stderr: '' });
const fail = (stderr = 'HTTP 502: Bad Gateway'): GhResult => ({ code: 1, stdout: '', stderr });

/** A full PR view response. */
const pv = (o: Partial<{ state: string; mergeable: string; mergeStateStatus: string; headRefOid: string; url: string }> = {}): GhResult =>
  ok(JSON.stringify({ state: 'OPEN', mergeable: 'MERGEABLE', mergeStateStatus: 'CLEAN', headRefOid: SHA, url: URL, ...o }));

/** A head-only PR view response. */
const hv = (headRefOid: string): GhResult => ok(JSON.stringify({ headRefOid }));

/** Builds a check: [workflow, name, bucket, link?]. */
const c = (workflow: string, name: string, bucket: string, link = `https://github.com/o/r/actions/runs/100/job/1`): Check => ({
  workflow, name, bucket, link,
});

/** A checks poll response; pending buckets make gh exit 8 like the real CLI. */
const ck = (...checks: Check[]): GhResult => ({
  code: checks.some((x) => x.bucket === 'pending') ? 8 : 0,
  stdout: JSON.stringify(checks),
  stderr: '',
});

const NO_CHECKS: GhResult = { code: 1, stdout: '', stderr: "no checks reported on the 'feat' branch" };

interface Call { args: string[]; t: number; kind: string }

function harness(script: Script, opts: { repo?: string | null; sha?: string | null; tunables?: Partial<typeof T> } = {}) {
  let t = 0;
  const lines: string[] = [];
  const calls: Call[] = [];
  const idx: Record<string, number> = {};

  const take = (kind: string, seq: Resp[] | undefined): GhResult => {
    if (!seq || seq.length === 0) throw new Error(`unscripted gh call: ${kind}`);
    const i = idx[kind] ?? 0;
    idx[kind] = i + 1;
    const r = seq[Math.min(i, seq.length - 1)]!;
    return typeof r === 'function' ? r(i) : r;
  };

  const deps: Deps = {
    async gh(args) {
      let kind: string;
      if (args[0] === 'pr' && args[1] === 'view') {
        const fields = args[args.indexOf('--json') + 1];
        kind = fields === 'reviewDecision' ? 'decision' : fields === 'headRefOid' ? 'head' : 'view';
      } else if (args[0] === 'pr' && args[1] === 'checks') {
        kind = 'checks';
      } else if (args[0] === 'api' && args[1] === 'graphql') {
        kind = 'threads';
      } else {
        throw new Error(`unexpected gh ${args.join(' ')}`);
      }
      calls.push({ args, t, kind });
      if (kind === 'decision') return take(kind, [script.decision ?? ok('{"reviewDecision":""}')]);
      if (kind === 'threads') return take(kind, [script.threads ?? ok('0\n')]);
      return take(kind, script[kind as 'view' | 'head' | 'checks']);
    },
    async sleep(ms) {
      t += ms;
    },
    now: () => t,
    log: (line) => lines.push(line),
  };

  const go = () =>
    run(
      { pr: '7', repo: opts.repo === undefined ? 'o/r' : opts.repo, sha: opts.sha ?? null, ...T, ...opts.tunables },
      deps,
    );

  return {
    go,
    lines,
    calls,
    time: () => t,
    of: (kind: string) => calls.filter((x) => x.kind === kind),
    /** Lines with the `[pr-wait #7] ` prefix removed. */
    text: () => lines.map((l) => l.replace(/^\[pr-wait #7\] /, '')),
  };
}

/** Harness options that disable the MIN_WAIT floor, for timing tests about something else. */
const NO_FLOOR = { tunables: { minWait: 1 } };

/** Asserts the review line (or `review: unavailable`) is the last line, or before the CodeRabbit note. */
const lastLine = (h: ReturnType<typeof harness>) => h.text()[h.text().length - 1];

// ---------------------------------------------------------------------------
// Argument parsing and tunables
// ---------------------------------------------------------------------------

/** @spec PRW-WAIT-010 */
test('parseArgs: PR number and optional owner/name', () => {
  expect(parseArgs(['42'])).toEqual({ pr: '42', repo: null, sha: null });
  expect(parseArgs(['42', 'my-org/my.repo_1'])).toEqual({ pr: '42', repo: 'my-org/my.repo_1', sha: null });
});

/** @spec PRW-WAIT-011 */
test('parseArgs: --sha before or after positionals, in both forms, 7-40 hex chars', () => {
  expect(parseArgs(['--sha', 'abcdef1', '42'])).toEqual({ pr: '42', repo: null, sha: 'abcdef1' });
  expect(parseArgs(['42', 'o/r', `--sha=${SHA}`])).toEqual({ pr: '42', repo: 'o/r', sha: SHA });
  expect(parseArgs(['42', '--sha', 'ABCDEF1'])).toMatchObject({ sha: 'ABCDEF1' });
});

/** @spec PRW-WAIT-012 */
test('parseArgs: rejects every invalid argument shape', () => {
  for (const argv of [
    [],
    ['abc'],
    ['4a'],
    ['42', 'not-a-repo'],
    ['42', 'o/r/x'],
    ['42', 'o/r', 'extra'],
    ['42', '--bogus'],
    ['42', '--sha'],
    ['42', '--sha', 'abc12'], // too short
    ['42', '--sha', 'a'.repeat(41)], // too long
    ['42', '--sha=xyz1234'], // not hex
    ['42', '--sha='],
  ]) {
    expect(parseArgs(argv)).toHaveProperty('error');
  }
});

/** @spec PRW-WAIT-012 */
test('CLI: invalid arguments print the problem and a usage line to stderr and exit 2', async () => {
  const p = Bun.spawn([process.execPath, 'run', join(import.meta.dir, 'pr-wait.ts'), 'abc'], {
    stdout: 'pipe',
    stderr: 'pipe',
  });
  const [out, err, code] = await Promise.all([new Response(p.stdout).text(), new Response(p.stderr).text(), p.exited]);
  expect(code).toBe(2);
  expect(out).toBe('');
  expect(err).toContain('abc');
  expect(err).toMatch(/usage: .*pr-wait\.ts <pr-number> \[owner\/name\] \[--sha <sha>\]/);
});

/** @spec PRW-WAIT-013 */
test('readTunables: defaults, valid overrides, and fallback for values not matching ^[1-9][0-9]*$', () => {
  expect(readTunables({})).toEqual({ startTimeout: 300, poll: 30, maxWait: 3600, settle: 15, minWait: 90 });
  expect(readTunables({ START_TIMEOUT: '60', POLL: '5', MAX_WAIT: '120', SETTLE: '2', MIN_WAIT: '45' })).toEqual({
    startTimeout: 60, poll: 5, maxWait: 120, settle: 2, minWait: 45,
  });
  for (const bad of ['0', '-5', '05', '1.5', ' 10', '10s', '', 'abc']) {
    expect(readTunables({ POLL: bad }).poll).toBe(30);
    expect(readTunables({ MIN_WAIT: bad }).minWait).toBe(90);
  }
});

// ---------------------------------------------------------------------------
// Check identity, labels, multisets, outcome, failure detail, review line
// ---------------------------------------------------------------------------

/** @spec PRW-WAIT-016 */
test('checkLabel: workflow/name, or name when the workflow is empty', () => {
  expect(checkLabel(c('CI', 'build', 'pass'))).toBe('CI/build');
  expect(checkLabel(c('', 'CodeRabbit', 'pass'))).toBe('CodeRabbit');
});

/** @spec PRW-WAIT-040 */
test('checkIdentity: workflow plus name, so reused job names in different workflows differ', () => {
  expect(checkIdentity(c('CI', 'build', 'pass'))).not.toBe(checkIdentity(c('Docs', 'build', 'pass')));
  expect(checkIdentity(c('CI', 'build', 'pass'))).toBe(checkIdentity(c('CI', 'build', 'fail', 'other')));
  // A workflow/name split must not collide with a name containing a slash.
  expect(checkIdentity(c('a', 'b/c', 'pass'))).not.toBe(checkIdentity(c('a/b', 'c', 'pass')));
});

/** @spec PRW-WAIT-057 */
test('sameMultiset: order-insensitive, counts duplicate identities', () => {
  const a = c('CI', 'build', 'pass');
  const b = c('CI', 'test', 'pass');
  expect(sameMultiset([a, a, b], [b, a, a])).toBe(true);
  expect(sameMultiset([a, a, b], [a, b, b])).toBe(false);
  expect(sameMultiset([a, b], [a, a, b])).toBe(false);
  expect(sameMultiset([a], [c('Docs', 'build', 'pass')])).toBe(false);
});

/** @spec PRW-WAIT-059 */
test('multisetChange: counts added and removed identities', () => {
  const a = c('CI', 'a', 'pass');
  const b = c('CI', 'b', 'pass');
  const d = c('CI', 'd', 'pass');
  expect(multisetChange([a, b], [a, b])).toEqual({ added: 0, removed: 0 });
  expect(multisetChange([a, b], [a, a, d])).toEqual({ added: 2, removed: 1 });
});

/** @spec PRW-WAIT-056 @spec PRW-WAIT-061 @spec PRW-WAIT-062 */
test('outcome: pending for none or any pending; pass only when all pass/skipping', () => {
  expect(outcome([])).toBe('pending');
  expect(outcome([c('', 'a', 'pass'), c('', 'b', 'pending')])).toBe('pending');
  expect(outcome([c('', 'a', 'pass'), c('', 'b', 'skipping')])).toBe('pass');
  expect(outcome([c('', 'a', 'pass'), c('', 'b', 'cancel')])).toBe('fail');
  expect(outcome([c('', 'a', 'fail')])).toBe('fail');
});

/** @spec PRW-WAIT-066 */
test('runIdOf: extracts the Actions run id from a check link', () => {
  expect(runIdOf('https://github.com/o/r/actions/runs/123456/job/789')).toBe('123456');
  expect(runIdOf('https://github.com/o/r/actions/runs/42')).toBe('42');
  expect(runIdOf('https://app.coderabbit.ai/x')).toBeNull();
  expect(runIdOf('')).toBeNull();
});

/** @spec PRW-WAIT-065 @spec PRW-WAIT-066 */
test('failureLines: one line per non-pass/skipping check, then deduped gh run view lines', () => {
  const checks = [
    c('CI', 'build', 'fail', 'https://github.com/o/r/actions/runs/111/job/1'),
    c('CI', 'test', 'cancel', 'https://github.com/o/r/actions/runs/111/job/2'),
    c('', 'lint', 'fail', 'https://github.com/o/r/actions/runs/222/job/3'),
    c('', 'ext', 'fail', 'https://ext.example/status/9'),
    c('CI', 'ok', 'pass', 'https://github.com/o/r/actions/runs/333/job/4'),
    c('CI', 'skip', 'skipping', 'https://github.com/o/r/actions/runs/444/job/5'),
  ];
  expect(failureLines(checks, 'o/r')).toEqual([
    '  x CI/build  https://github.com/o/r/actions/runs/111/job/1',
    '  x CI/test  https://github.com/o/r/actions/runs/111/job/2',
    '  x lint  https://github.com/o/r/actions/runs/222/job/3',
    '  x ext  https://ext.example/status/9',
    'gh run view 111 --log-failed -R o/r',
    'gh run view 222 --log-failed -R o/r',
  ]);
});

/** @spec PRW-WAIT-070 @spec PRW-WAIT-072 @spec PRW-WAIT-073 */
test('reviewLines: decision or NONE, CodeRabbit note rules, unavailable', () => {
  const cr = [c('', 'CodeRabbit', 'pass')];
  expect(reviewLines('CHANGES_REQUESTED', 2, [])).toEqual(['review: CHANGES_REQUESTED, 2 unresolved thread(s)']);
  expect(reviewLines('', 0, [])).toEqual(['review: NONE, 0 unresolved thread(s)']);
  expect(reviewLines('APPROVED', 0, cr)).toEqual(['review: APPROVED, 0 unresolved thread(s)']);
  expect(reviewLines('APPROVED', 1, cr)).toHaveLength(2);
  expect(reviewLines('', 0, cr)[1]).toMatch(/CodeRabbit.*not an approval/i);
  // Name match is case-insensitive and needs bucket pass.
  expect(reviewLines('', 0, [c('Bots', 'coderabbit review', 'pass')])).toHaveLength(2);
  expect(reviewLines('', 0, [c('', 'CodeRabbit', 'pending')])).toHaveLength(1);
  // Either part unreadable -> unavailable, and no note.
  expect(reviewLines(null, 0, cr)).toEqual(['review: unavailable']);
  expect(reviewLines('', null, cr)).toEqual(['review: unavailable']);
});

// ---------------------------------------------------------------------------
// run(): merge state
// ---------------------------------------------------------------------------

/** @spec PRW-WAIT-015 @spec PRW-WAIT-020 @spec PRW-WAIT-041 @spec PRW-WAIT-050 @spec PRW-WAIT-055 @spec PRW-WAIT-060 @spec PRW-WAIT-061 */
test('happy path: settles across polls (3 then 4 checks), confirms, exits 0', async () => {
  const a = c('CI', 'a', 'pass');
  const b = c('CI', 'b', 'pass');
  const d = c('CI', 'd', 'pass');
  const e = c('Docs', 'e', 'pending');
  const h = harness({
    view: [pv()],
    checks: [ck(a, b, e), ck(a, b, d, e), ck(a, b, d, e), ck(a, b, d, { ...e, bucket: 'pass' })],
  }, NO_FLOOR);
  expect(await h.go()).toBe(0);

  // The first view read asks for exactly the merge-state fields.
  expect(h.of('view')[0]!.args).toEqual(['pr', 'view', '7', '-R', 'o/r', '--json', 'state,mergeable,mergeStateStatus,headRefOid,url']);
  // Checks-started: 3 at t=0, 4 at t=15, 4 at t=30 -> settled; then completion polls immediately (t=30)
  // and confirms SETTLE later (t=45).
  expect(h.of('checks').map((x) => x.t)).toEqual([0, 15000, 30000, 30000, 45000]);
  expect(h.of('checks')[0]!.args).toEqual(['pr', 'checks', '7', '-R', 'o/r', '--json', 'name,bucket,link,workflow']);
  // The confirmation poll is a full completion poll, so it reads the PR too (PRW-WAIT-055).
  expect(h.of('view').map((x) => x.t)).toEqual([0, 30000, 45000]);
  // Every line prefixed; accepted result lists each label and bucket; review line last.
  expect(h.lines.every((l) => l.startsWith('[pr-wait #7] '))).toBe(true);
  for (const lbl of ['CI/a', 'CI/b', 'CI/d', 'Docs/e']) expect(h.text()).toContain(`  ${lbl}: pass`);
  expect(lastLine(h)).toBe('review: NONE, 0 unresolved thread(s)');
});

/** @spec PRW-WAIT-021 */
test('exit 2 when the PR cannot be read at start, with no review line', async () => {
  const h = harness({ view: [fail('could not resolve to a PullRequest')] });
  expect(await h.go()).toBe(2);
  expect(h.text().join('\n')).toMatch(/cannot read PR/i);
  expect(h.text().some((l) => l.startsWith('review:'))).toBe(false);
  expect(h.of('threads')).toHaveLength(0);
  expect(h.of('decision')).toHaveLength(0);
});

/** @spec PRW-WAIT-022 */
test('UNKNOWN is re-read every 5 s up to 6 reads, then continues with the last read', async () => {
  const unknown = pv({ mergeable: 'UNKNOWN', mergeStateStatus: 'UNKNOWN' });
  const h = harness({ view: [unknown, unknown, unknown, unknown, unknown, unknown, pv()], checks: [ck(c('', 'a', 'pass'))] });
  expect(await h.go()).toBe(0);
  // Six merge-state reads at 5 s spacing; the 7th view read is the completion poll.
  expect(h.of('view').slice(0, 6).map((x) => x.t)).toEqual([0, 5000, 10000, 15000, 20000, 25000]);
  expect(h.of('checks')[0]!.t).toBe(25000);
});

/** @spec PRW-WAIT-022 @spec PRW-WAIT-033 */
test('UNKNOWN resolving early stops re-reading; the last read head is pinned', async () => {
  const other = 'fff0000fff0000fff0000fff0000fff0000fff00';
  const h = harness({
    view: [pv({ mergeStateStatus: 'UNKNOWN', headRefOid: other }), pv(), pv()],
    checks: [ck(c('', 'a', 'pass'))],
  }, NO_FLOOR);
  // Completion sees SHA, which is the pinned head from the 2nd (last) merge-state read: no exit 5.
  expect(await h.go()).toBe(0);
  expect(h.of('view').map((x) => x.t)).toEqual([0, 5000, 20000, 35000]);
});

/** @spec PRW-WAIT-022 @spec PRW-WAIT-023 */
test('a MERGED PR reporting UNKNOWN mergeability is not re-read', async () => {
  const h = harness({ view: [pv({ state: 'MERGED', mergeable: 'UNKNOWN', mergeStateStatus: 'UNKNOWN' })] });
  expect(await h.go()).toBe(0);
  expect(h.of('view')).toHaveLength(1);
  expect(h.time()).toBe(0);
});

/** @spec PRW-WAIT-022 @spec PRW-WAIT-021 */
test('a failed UNKNOWN retry exits 2', async () => {
  const h = harness({ view: [pv({ mergeable: 'UNKNOWN' }), pv({ mergeable: 'UNKNOWN' }), fail()] });
  expect(await h.go()).toBe(2);
  expect(h.of('view')).toHaveLength(3);
  expect(h.text().some((l) => l.startsWith('review:'))).toBe(false);
});

/** @spec PRW-WAIT-023 @spec PRW-WAIT-070 */
test('already MERGED or CLOSED at start exits 0 with the review line', async () => {
  for (const state of ['MERGED', 'CLOSED']) {
    const h = harness({ view: [pv({ state })] });
    expect(await h.go()).toBe(0);
    expect(h.text().join('\n')).toContain(state);
    expect(h.of('checks')).toHaveLength(0);
    expect(lastLine(h)).toBe('review: NONE, 0 unresolved thread(s)');
  }
});

/** @spec PRW-WAIT-024 */
test('CONFLICTING or DIRTY at start exits 3 before reading checks', async () => {
  for (const o of [{ mergeable: 'CONFLICTING' }, { mergeStateStatus: 'DIRTY' }]) {
    const h = harness({ view: [pv(o)] });
    expect(await h.go()).toBe(3);
    expect(h.text().join('\n')).toMatch(/CI will not run until the base is merged in/i);
    expect(h.of('checks')).toHaveLength(0);
    expect(lastLine(h)).toMatch(/^review: /);
  }
});

/** @spec PRW-WAIT-014 */
test('without owner/name: no -R, and owner/name for printed commands comes from the PR URL', async () => {
  const h = harness(
    {
      view: [pv({ url: 'https://github.com/up/stream/pull/7' })],
      checks: [ck(c('CI', 'build', 'fail', 'https://github.com/up/stream/actions/runs/55/job/1'))],
    },
    { repo: null },
  );
  expect(await h.go()).toBe(1);
  for (const call of h.calls.filter((x) => x.kind !== 'threads')) expect(call.args).not.toContain('-R');
  expect(h.text()).toContain('gh run view 55 --log-failed -R up/stream');
  const g = h.of('threads')[0]!.args;
  expect(g).toContain('owner=up');
  expect(g).toContain('name=stream');
});

// ---------------------------------------------------------------------------
// run(): head match
// ---------------------------------------------------------------------------

const OLD = '0000000aaaaaaa0000000aaaaaaa0000000aaaaa';

/** @spec PRW-WAIT-030 @spec PRW-WAIT-032 */
test('--sha: stale head is re-read every SETTLE until it matches (case-insensitive prefix), then pinned', async () => {
  const h = harness(
    { view: [pv({ headRefOid: OLD }), pv()], head: [hv(OLD), hv(OLD), hv(SHA)], checks: [ck(c('', 'a', 'pass'))] },
    { sha: SHA.slice(0, 12).toUpperCase() },
  );
  expect(await h.go()).toBe(0);
  expect(h.of('head').map((x) => x.t)).toEqual([15000, 30000, 45000]);
  expect(h.of('head')[0]!.args).toEqual(['pr', 'view', '7', '-R', 'o/r', '--json', 'headRefOid']);
  // No checks were read before the head matched.
  expect(h.of('checks')[0]!.t).toBe(45000);
});

/** @spec PRW-WAIT-030 */
test('--sha already matching the merge-state head needs no head re-read', async () => {
  const h = harness({ view: [pv()], checks: [ck(c('', 'a', 'pass'))] }, { sha: SHA.slice(0, 7) });
  expect(await h.go()).toBe(0);
  expect(h.of('head')).toHaveLength(0);
});

/** @spec PRW-WAIT-031 */
test('--sha never matched within START_TIMEOUT exits 5 with current head and expected SHA', async () => {
  const h = harness({ view: [pv({ headRefOid: OLD })], head: [hv(OLD)] }, { sha: 'beef123' });
  expect(await h.go()).toBe(5);
  expect(h.time()).toBe(300_000);
  const out = h.text().join('\n');
  expect(out).toContain(OLD);
  expect(out).toContain('beef123');
  expect(h.of('checks')).toHaveLength(0);
  expect(lastLine(h)).toMatch(/^review: /);
});

/** @spec PRW-WAIT-032 @spec PRW-WAIT-053 */
test('--sha: completion compares against the matched head, so a later different head exits 5', async () => {
  const NEW = '1111111bbbbbbb1111111bbbbbbb1111111bbbbb';
  const h = harness(
    { view: [pv({ headRefOid: OLD }), pv({ headRefOid: NEW })], head: [hv(SHA)], checks: [ck(c('', 'a', 'pending'))] },
    { sha: SHA },
  );
  expect(await h.go()).toBe(5);
  expect(h.text().join('\n')).toContain(NEW);
});

// ---------------------------------------------------------------------------
// run(): checks started
// ---------------------------------------------------------------------------

/** @spec PRW-WAIT-043 @spec PRW-WAIT-044 */
test('non-zero gh exit with JSON stdout is used; "no checks reported" counts as zero checks', async () => {
  const a = c('', 'a', 'pending');
  const h = harness({
    view: [pv()],
    // zero, zero -> not settled (zero never settles); then 1, 1 (exit 8 JSON) -> settled.
    checks: [NO_CHECKS, NO_CHECKS, ck(a), ck(a), ck({ ...a, bucket: 'pass' })],
  }, NO_FLOOR);
  expect(await h.go()).toBe(0);
  expect(h.of('checks').map((x) => x.t)).toEqual([0, 15000, 30000, 45000, 45000, 60000]);
});

/** @spec PRW-WAIT-045 */
test('a failed checks poll is missed: it neither settles nor resets the count', async () => {
  const a = c('', 'a', 'pass');
  const h = harness({ view: [pv()], checks: [ck(a), fail(), fail(), ck(a), ck(a)] }, NO_FLOOR);
  expect(await h.go()).toBe(0);
  // 1 check at t=0, two misses, 1 check at t=45 settles against t=0; completion at 45, confirm at 60.
  expect(h.of('checks').map((x) => x.t)).toEqual([0, 15000, 30000, 45000, 45000, 60000]);
});

/** @spec PRW-WAIT-042 */
test('zero checks for START_TIMEOUT exits 4 with the likely causes', async () => {
  const h = harness({ view: [pv()], checks: [NO_CHECKS] });
  expect(await h.go()).toBe(4);
  expect(h.time()).toBe(300_000);
  // Polls at 0, 15, ..., 300.
  expect(h.of('checks')).toHaveLength(21);
  const out = h.text().join('\n');
  for (const cause of [/Actions policy/i, /paths/i, /disabled workflow/i, /push not picked up|push was not picked up/i]) {
    expect(out).toMatch(cause);
  }
  expect(lastLine(h)).toMatch(/^review: /);
});

/** @spec PRW-WAIT-042 @spec PRW-WAIT-045 */
test('a latest zero-check poll at START_TIMEOUT exits 4 even after earlier checks; misses are skipped over', async () => {
  const a = c('', 'a', 'pending');
  // One check early, then zero checks, then failures through the timeout.
  const h = harness({ view: [pv()], checks: [ck(a), NO_CHECKS, fail()] });
  expect(await h.go()).toBe(4);
});

/** @spec PRW-WAIT-046 */
test('START_TIMEOUT with a growing (unsettled) but non-zero count continues to completion', async () => {
  // Every checks-started poll adds one more check, so the count never settles.
  const grow = (i: number): GhResult => ck(...Array.from({ length: i + 1 }, (_, k) => c('CI', `j${k}`, 'pending')));
  const done = ck(...Array.from({ length: 22 }, (_, k) => c('CI', `j${k}`, 'pass')));
  const seq: Resp[] = Array.from({ length: 21 }, (_, i) => (n: number) => grow(n));
  seq.push(done);
  const h = harness({ view: [pv()], checks: seq });
  expect(await h.go()).toBe(0);
  // Completion began right after the poll at START_TIMEOUT (t=300 s).
  expect(h.of('view').map((x) => x.t)).toEqual([0, 300_000, 315_000]);
});

// ---------------------------------------------------------------------------
// run(): completion
// ---------------------------------------------------------------------------

/** Two identical polls that settle the checks-started phase quickly. */
const settled = (...checks: Check[]): Resp[] => [ck(...checks), ck(...checks)];

/** @spec PRW-WAIT-052 */
test('PR merged during completion exits 0', async () => {
  const a = c('', 'a', 'pending');
  const h = harness({ view: [pv(), pv(), pv({ state: 'MERGED' })], checks: [...settled(a)] });
  expect(await h.go()).toBe(0);
  expect(h.text().join('\n')).toContain('MERGED');
  expect(lastLine(h)).toMatch(/^review: /);
});

/** @spec PRW-WAIT-051 */
test('completion exit order: merged beats head moved beats conflict', async () => {
  const a = c('', 'a', 'pending');
  const h1 = harness({ view: [pv(), pv({ state: 'CLOSED', headRefOid: OLD, mergeStateStatus: 'DIRTY' })], checks: settled(a) });
  expect(await h1.go()).toBe(0);
  const h2 = harness({ view: [pv(), pv({ headRefOid: OLD, mergeStateStatus: 'DIRTY' })], checks: settled(a) });
  expect(await h2.go()).toBe(5);
  // The checks are not read on a poll that exits.
  expect(h2.of('checks')).toHaveLength(2);
});

/** @spec PRW-WAIT-053 */
test('head moved during completion exits 5 and prints the new head', async () => {
  const a = c('', 'a', 'pending');
  const h = harness({ view: [pv(), pv(), pv({ headRefOid: OLD })], checks: settled(a) });
  expect(await h.go()).toBe(5);
  expect(h.text().join('\n')).toContain(OLD);
  expect(lastLine(h)).toMatch(/^review: /);
});

/** @spec PRW-WAIT-054 */
test('becoming conflicting mid-wait exits 3', async () => {
  for (const o of [{ mergeStateStatus: 'DIRTY' }, { mergeable: 'CONFLICTING' }]) {
    const a = c('', 'a', 'pending');
    const h = harness({ view: [pv(), pv(), pv(o)], checks: settled(a) });
    expect(await h.go()).toBe(3);
    expect(h.text().join('\n')).toMatch(/became conflicting/i);
    expect(lastLine(h)).toMatch(/^review: /);
  }
});

/** @spec PRW-WAIT-050 @spec PRW-WAIT-056 */
test('zero checks or a missed poll during completion counts as pending', async () => {
  const a = c('', 'a', 'pass');
  const h = harness({ view: [pv()], checks: [...settled(a), NO_CHECKS, fail(), ck(a), ck(a)] });
  expect(await h.go()).toBe(0);
  // Completion polls at 15, 45, 75 (POLL apart), confirmation at 90.
  expect(h.of('checks').map((x) => x.t)).toEqual([0, 15000, 15000, 45000, 75000, 90000]);
  expect(h.of('view').map((x) => x.t)).toEqual([0, 15000, 45000, 75000, 90000]);
});

/** @spec PRW-WAIT-057 @spec PRW-WAIT-058 @spec PRW-WAIT-059 */
test('a check appearing on the confirmation poll (pending) is not a pass; next poll after POLL', async () => {
  const a = c('CI', 'a', 'pass');
  const late = c('CI', 'late', 'pending');
  const h = harness({
    view: [pv()],
    checks: [...settled(a), ck(a), ck(a, late), ck(a, { ...late, bucket: 'fail' }), ck(a, { ...late, bucket: 'fail' })],
  });
  expect(await h.go()).toBe(1);
  // completion 15, confirm 30 (rejected, pending -> becomes the poll), next poll at 60, confirm 75.
  expect(h.of('checks').map((x) => x.t)).toEqual([0, 15000, 15000, 30000, 60000, 75000]);
  expect(h.of('view').map((x) => x.t)).toEqual([0, 15000, 30000, 60000, 75000]);
  expect(h.text().join('\n')).toMatch(/1 added, 0 removed/);
});

/** @spec PRW-WAIT-057 @spec PRW-WAIT-058 */
test('a rejected confirmation with no pending check is itself confirmed after SETTLE', async () => {
  const a = c('CI', 'a', 'pass');
  const late = c('CI', 'late', 'pass');
  const h = harness({ view: [pv()], checks: [...settled(a), ck(a), ck(a, late), ck(a, late)] }, NO_FLOOR);
  expect(await h.go()).toBe(0);
  // completion 15, confirm 30 (different multiset, rejected), confirm-of-confirm 45.
  // Each confirmation is a full poll that reads the PR first; the carried poll adds no read.
  expect(h.of('checks').map((x) => x.t)).toEqual([0, 15000, 15000, 30000, 45000]);
  expect(h.of('view').map((x) => x.t)).toEqual([0, 15000, 30000, 45000]);
  expect(h.text()).toContain('  CI/late: pass');
});

/** @spec PRW-WAIT-057 */
test('confirmation must match the multiset including duplicate identities', async () => {
  const a = c('CI', 'build', 'pass');
  const h = harness({ view: [pv()], checks: [...settled(a), ck(a, a), ck(a), ck(a)] }, NO_FLOOR);
  expect(await h.go()).toBe(0);
  // [a,a] at 15, [a] at 30 differs (rejected), [a] at 45 accepted.
  expect(h.of('checks').map((x) => x.t)).toEqual([0, 15000, 15000, 30000, 45000]);
  expect(h.text().join('\n')).toMatch(/0 added, 1 removed/);
});

/** @spec PRW-WAIT-057 */
test('the outcome is decided from the confirmation poll buckets', async () => {
  const a = c('CI', 'a', 'pass');
  // First poll all pass, confirmation same identities but one failed (re-run) -> exit 1.
  const h = harness({ view: [pv()], checks: [...settled(a), ck(a), ck({ ...a, bucket: 'fail' })] });
  expect(await h.go()).toBe(1);
});

/** @spec PRW-WAIT-063 */
test('MAX_WAIT in completion exits 6 with the pending count', async () => {
  const p = c('', 'a', 'pending');
  const q = c('', 'b', 'pass');
  const h = harness({ view: [pv()], checks: [ck(p, q)] }, { tunables: { maxWait: 60, poll: 30 } });
  expect(await h.go()).toBe(6);
  // completion started at 15; polls at 15, 45; at 75 elapsed 60 >= MAX_WAIT.
  expect(h.of('view').map((x) => x.t)).toEqual([0, 15000, 45000]);
  expect(h.text().join('\n')).toMatch(/1 (check\(s\) )?pending/);
  expect(lastLine(h)).toMatch(/^review: /);
});

/** @spec PRW-WAIT-055 @spec PRW-WAIT-053 */
test('confirmation poll reads the PR first: a push during SETTLE exits 5 even with identical passing checks', async () => {
  const a = c('CI', 'a', 'pass');
  // Completion poll at 15 sees the pinned head and all-pass; the push lands before the confirmation at 30.
  const h = harness({ view: [pv(), pv(), pv({ headRefOid: OLD })], checks: [...settled(a), ck(a), ck(a)] });
  expect(await h.go()).toBe(5);
  expect(h.text().join('\n')).toContain(OLD);
  expect(h.text()).not.toContain('ALL CHECKS PASSED');
  expect(h.of('view').map((x) => x.t)).toEqual([0, 15000, 30000]);
  // The confirmation exits on its PR read, before reading the checks.
  expect(h.of('checks').map((x) => x.t)).toEqual([0, 15000, 15000]);
});

/** @spec PRW-WAIT-055 @spec PRW-WAIT-051 */
test('confirmation poll applies the merged and conflict exits in order', async () => {
  const a = c('CI', 'a', 'pass');
  const merged = harness({ view: [pv(), pv(), pv({ state: 'MERGED', mergeStateStatus: 'DIRTY' })], checks: [...settled(a), ck(a)] });
  expect(await merged.go()).toBe(0);
  expect(merged.text()).not.toContain('ALL CHECKS PASSED');
  expect(merged.text().join('\n')).toContain('MERGED');
  const dirty = harness({ view: [pv(), pv(), pv({ mergeStateStatus: 'DIRTY' })], checks: [...settled(a), ck(a)] });
  expect(await dirty.go()).toBe(3);
});

/** @spec PRW-WAIT-067 */
test('a failed completion PR read is a missed poll: no checks read, pinned head kept, retried after POLL', async () => {
  const a = c('CI', 'a', 'pass');
  // Pinned head SHA; the PR read at 15 fails; at 45 the head has moved and the checks (if read) would pass.
  const h = harness({ view: [pv(), fail(), pv({ headRefOid: OLD })], checks: [...settled(a), ck(a)] });
  expect(await h.go()).toBe(5);
  expect(h.text().join('\n')).toContain(OLD);
  expect(h.of('view').map((x) => x.t)).toEqual([0, 15000, 45000]);
  // Only the checks-started polls: the missed poll and the exiting poll read no checks.
  expect(h.of('checks').map((x) => x.t)).toEqual([0, 15000]);
});

/** @spec PRW-WAIT-067 @spec PRW-WAIT-058 */
test('a failed PR read on the confirmation poll rejects it and the next poll follows after POLL', async () => {
  const a = c('CI', 'a', 'pass');
  const h = harness({ view: [pv(), pv(), fail(), pv()], checks: [...settled(a), ck(a), ck(a)] }, NO_FLOOR);
  expect(await h.go()).toBe(0);
  // completion 15 (all pass), confirmation 30 (PR read fails: missed, rejected), poll 60, confirmation 75.
  expect(h.of('view').map((x) => x.t)).toEqual([0, 15000, 30000, 60000, 75000]);
  expect(h.of('checks').map((x) => x.t)).toEqual([0, 15000, 15000, 60000, 75000]);
});

/** @spec PRW-WAIT-063 @spec PRW-WAIT-058 @spec PRW-WAIT-064 */
test('MAX_WAIT bounds a check set that keeps changing on every confirmation', async () => {
  // Checks-started sees [a], [a]; completion then sees [a], [a,b], [a,b,c], ... all passing, so every
  // confirmation is rejected and carried forward. Without the MAX_WAIT check on carried polls this never ends.
  const grow = (i: number): GhResult => {
    if (i > 50) throw new Error('unbounded: MAX_WAIT not applied to carried-forward polls');
    return ck(...Array.from({ length: Math.max(1, i - 1) }, (_, k) => c('CI', `j${k}`, 'pass')));
  };
  const h = harness({ view: [pv()], checks: [grow] }, { tunables: { maxWait: 20, settle: 15 } });
  expect(await h.go()).toBe(6);
  const completionStart = 15000;
  expect(h.time() - completionStart).toBeLessThanOrEqual((20 + 15 + 30) * 1000);
  expect(h.text().join('\n')).toMatch(/0 check\(s\) pending/);
  expect(lastLine(h)).toMatch(/^review: /);
});

/** @spec PRW-WAIT-064 @spec PRW-WAIT-063 */
test('a confirmation that would be scheduled after MAX_WAIT exits 6 instead', async () => {
  const p = c('', 'a', 'pending');
  const a = c('', 'a', 'pass');
  // poll=20, maxWait=20: completion polls at 15 (pending) then 35 (no pending) - but elapsed is already
  // 20 when the poll at 35 would start, so it exits 6 there.
  const h1 = harness({ view: [pv()], checks: [ck(p), ck(p), ck(p), ck(a)] }, { tunables: { poll: 20, maxWait: 20 } });
  expect(await h1.go()).toBe(6);
  // A carried-forward poll with no pending check past MAX_WAIT is not confirmed: maxWait=20, settle=15.
  // completion 15 [a]; confirm 30 [a,b] (scheduled at 15, rejected); carried at 30 (15 elapsed) -> confirm 45
  // [a,b,c] (scheduled at 30, exempt, rejected); carried at 45 (30 elapsed) -> exit 6, no confirmation at 60.
  const x = c('CI', 'x', 'pass');
  const y = c('CI', 'y', 'pass');
  const z = c('CI', 'z', 'pass');
  const h2 = harness({ view: [pv()], checks: [ck(a), ck(a), ck(a), ck(a, x), ck(a, x, y), ck(a, x, y, z)] }, { tunables: { maxWait: 20, settle: 15 } });
  expect(await h2.go()).toBe(6);
  expect(h2.of('checks').map((q) => q.t)).toEqual([0, 15000, 15000, 30000, 45000]);
});

/** @spec PRW-WAIT-064 */
test('a confirmation due when MAX_WAIT passes is still evaluated', async () => {
  const p = c('', 'a', 'pending');
  const a = c('', 'a', 'pass');
  // poll=20, maxWait=30: completion polls at 15 (pending), 35 (no pending) -> confirmation at 50 > 15+30.
  const h = harness({ view: [pv()], checks: [ck(p), ck(p), ck(p), ck(a), ck(a)] }, { tunables: { poll: 20, maxWait: 30, minWait: 1 } });
  expect(await h.go()).toBe(0);
  expect(h.of('checks').map((x) => x.t)).toEqual([0, 15000, 15000, 35000, 50000]);
});

// ---------------------------------------------------------------------------
// run(): MIN_WAIT floor on accepting a pass
// ---------------------------------------------------------------------------

/** @spec PRW-WAIT-068 @spec PRW-WAIT-013 */
test('an all-pass confirmation before MIN_WAIT (default 90) is held and re-confirmed when MIN_WAIT is reached', async () => {
  const a = c('CI', 'a', 'pass');
  const h = harness({ view: [pv()], checks: [...settled(a), ck(a), ck(a), ck(a)] });
  expect(await h.go()).toBe(0);
  // Checks phase began at 0. completion 15, confirm 30 (all pass, 30 s < 90 s: held, carried),
  // its confirmation after max(SETTLE 15, 90 - 30 = 60) = 60 s, at 90: accepted.
  expect(h.of('checks').map((x) => x.t)).toEqual([0, 15000, 15000, 30000, 90000]);
  expect(h.of('view').map((x) => x.t)).toEqual([0, 15000, 30000, 90000]);
  expect(h.text().filter((l) => l === 'ALL CHECKS PASSED')).toHaveLength(1);
});

/** @spec PRW-WAIT-068 */
test('a held pass is re-confirmed after SETTLE when that is longer than the time left until MIN_WAIT', async () => {
  const a = c('CI', 'a', 'pass');
  const h = harness({ view: [pv()], checks: [...settled(a), ck(a), ck(a), ck(a)] }, { tunables: { minWait: 40 } });
  expect(await h.go()).toBe(0);
  // confirm at 30 held (10 s left < SETTLE 15), re-confirmed at 45.
  expect(h.of('checks').map((x) => x.t)).toEqual([0, 15000, 15000, 30000, 45000]);
});

/** @spec PRW-WAIT-068 */
test('a pass confirmed at or after MIN_WAIT is accepted without holding', async () => {
  const a = c('CI', 'a', 'pass');
  const h = harness({ view: [pv()], checks: [...settled(a), ck(a), ck(a)] }, { tunables: { minWait: 30 } });
  expect(await h.go()).toBe(0);
  expect(h.of('checks').map((x) => x.t)).toEqual([0, 15000, 15000, 30000]);
});

/** @spec PRW-WAIT-068 @spec PRW-WAIT-058 @spec PRW-WAIT-059 */
test('incident: CodeRabbit registering ~60 s after the push is waited for, not missed', async () => {
  // Three CI checks pass at once; a CodeRabbit status check (no workflow) appears pending from t=60 s
  // and passes from t=100 s. Without a floor, settle + confirm accepted a pass at t=30 s.
  const ci = [c('CI', 'build', 'pass'), c('CI', 'test', 'pass'), c('CI', 'lint', 'pass')];
  const cr = (bucket: string) => c('', 'CodeRabbit', bucket, 'https://app.coderabbit.ai/x');
  const byTime = (finalBucket: string) => () =>
    h.time() < 60_000 ? ck(...ci) : h.time() < 100_000 ? ck(...ci, cr('pending')) : ck(...ci, cr(finalBucket));
  let h = harness({ view: [pv()], checks: [byTime('pass')] });
  expect(await h.go()).toBe(0);
  // completion 15, confirm 30 (held), confirm 90 sees CodeRabbit pending (rejected, carried), poll 120
  // (all pass), confirm 135: accepted with CodeRabbit included.
  expect(h.of('checks').map((x) => x.t)).toEqual([0, 15000, 15000, 30000, 90000, 120000, 135000]);
  expect(h.text()).toContain('  CodeRabbit: pass');
  expect(h.text().join('\n')).toMatch(/1 added, 0 removed/);
  expect(h.text().indexOf('ALL CHECKS PASSED')).toBeGreaterThan(h.text().indexOf('  CodeRabbit: pass'));

  // The same timeline with CodeRabbit failing must exit 1, not 0.
  h = harness({ view: [pv()], checks: [byTime('fail')] });
  expect(await h.go()).toBe(1);
  expect(h.text()).toContain('  x CodeRabbit  https://app.coderabbit.ai/x');
});

/** @spec PRW-WAIT-069 @spec PRW-WAIT-062 */
test('a confirmed failure is accepted before MIN_WAIT', async () => {
  for (const bucket of ['fail', 'cancel']) {
    const a = c('CI', 'a', 'pass');
    const x = c('CI', 'x', bucket);
    const h = harness({ view: [pv()], checks: [...settled(a, x), ck(a, x), ck(a, x)] });
    expect(await h.go()).toBe(1);
    // completion 15, confirm 30: accepted at once, well before MIN_WAIT (90 s).
    expect(h.time()).toBe(30000);
    expect(h.of('checks').map((q) => q.t)).toEqual([0, 15000, 15000, 30000]);
  }
});

/** @spec PRW-WAIT-068 @spec PRW-WAIT-063 @spec PRW-WAIT-064 */
test('MAX_WAIT still applies to a held pass: carried past the deadline exits 6; scheduled before it, confirmed', async () => {
  const a = c('CI', 'a', 'pass');
  // maxWait=10: completion 15, confirm 30 (scheduled at 15, exempt) held; the carried poll at 30 starts
  // 15 s into completion >= MAX_WAIT -> exit 6.
  const late = harness({ view: [pv()], checks: [...settled(a), ck(a), ck(a), ck(a)] }, { tunables: { maxWait: 10 } });
  expect(await late.go()).toBe(6);
  expect(late.of('checks').map((x) => x.t)).toEqual([0, 15000, 15000, 30000]);

  // maxWait=60: carried poll at 30 (15 s in) schedules its confirmation for 90 (75 s in, past MAX_WAIT);
  // it was scheduled before the deadline, so it is still made and accepted.
  const exempt = harness({ view: [pv()], checks: [...settled(a), ck(a), ck(a), ck(a)] }, { tunables: { maxWait: 60 } });
  expect(await exempt.go()).toBe(0);
  expect(exempt.of('checks').map((x) => x.t)).toEqual([0, 15000, 15000, 30000, 90000]);
});

// ---------------------------------------------------------------------------
// run(): failure detail and review state
// ---------------------------------------------------------------------------

/** @spec PRW-WAIT-062 @spec PRW-WAIT-065 @spec PRW-WAIT-066 @spec PRW-WAIT-070 */
test('exit 1 prints failure lines, deduped gh run view lines, then the review line last', async () => {
  const checks = [
    c('CI', 'build', 'fail', 'https://github.com/o/r/actions/runs/111/job/1'),
    c('CI', 'test', 'cancel', 'https://github.com/o/r/actions/runs/111/job/2'),
    c('', 'lint', 'fail', 'https://github.com/o/r/actions/runs/222/job/3'),
    c('CI', 'ok', 'pass', 'https://github.com/o/r/actions/runs/333/job/4'),
  ];
  const h = harness({ view: [pv()], checks: [ck(...checks)], decision: ok('{"reviewDecision":"REVIEW_REQUIRED"}'), threads: ok('1\n') });
  expect(await h.go()).toBe(1);
  const tail = h.lines.slice(-6);
  expect(tail).toEqual([
    '[pr-wait #7]   x CI/build  https://github.com/o/r/actions/runs/111/job/1',
    '[pr-wait #7]   x CI/test  https://github.com/o/r/actions/runs/111/job/2',
    '[pr-wait #7]   x lint  https://github.com/o/r/actions/runs/222/job/3',
    '[pr-wait #7] gh run view 111 --log-failed -R o/r',
    '[pr-wait #7] gh run view 222 --log-failed -R o/r',
    '[pr-wait #7] review: REVIEW_REQUIRED, 1 unresolved thread(s)',
  ]);
});

/** @spec PRW-WAIT-071 */
test('unresolved threads: paginated graphql query, every page summed', async () => {
  const h = harness({
    view: [pv()],
    checks: [ck(c('', 'a', 'pass'))],
    decision: ok('{"reviewDecision":"CHANGES_REQUESTED"}'),
    threads: ok('2\n0\n3\n'),
  });
  expect(await h.go()).toBe(0);
  expect(lastLine(h)).toBe('review: CHANGES_REQUESTED, 5 unresolved thread(s)');
  const g = h.of('threads')[0]!.args;
  expect(g.slice(0, 3)).toEqual(['api', 'graphql', '--paginate']);
  const flagged = (flag: string, val: string) => g.some((x, i) => x === flag && g[i + 1] === val);
  expect(flagged('-f', 'owner=o')).toBe(true);
  expect(flagged('-f', 'name=r')).toBe(true);
  expect(flagged('-F', 'number=7')).toBe(true);
  expect(g.join(' ')).toContain('reviewThreads(first:100,after:$endCursor)');
  expect(g.join(' ')).toContain('isResolved');
  expect(h.of('decision')[0]!.args).toEqual(['pr', 'view', '7', '-R', 'o/r', '--json', 'reviewDecision']);
});

/** @spec PRW-WAIT-071 */
test('unresolved threads: a numeric-looking owner or repo name is passed as a string field (-f), not typed (-F)', async () => {
  const h = harness({ view: [pv({ url: 'https://github.com/42/123/pull/7' })], checks: [ck(c('', 'a', 'pass'))] }, { repo: '42/123' });
  expect(await h.go()).toBe(0);
  const g = h.of('threads')[0]!.args;
  const flagged = (flag: string, val: string) => g.some((x, i) => x === flag && g[i + 1] === val);
  expect(flagged('-f', 'owner=42')).toBe(true);
  expect(flagged('-f', 'name=123')).toBe(true);
  expect(flagged('-F', 'owner=42')).toBe(false);
  expect(flagged('-F', 'name=123')).toBe(false);
  expect(flagged('-F', 'number=7')).toBe(true);
});

/** @spec PRW-WAIT-072 */
test('CodeRabbit note follows the review line when a coderabbit check passed and review is not clean', async () => {
  const checks = [c('', 'CodeRabbit', 'pass', 'https://coderabbit.ai/x'), c('CI', 'build', 'pass')];
  const h = harness({ view: [pv()], checks: [ck(...checks)], threads: ok('0\n') });
  expect(await h.go()).toBe(0);
  const t = h.text();
  expect(t[t.length - 2]).toBe('review: NONE, 0 unresolved thread(s)');
  expect(t[t.length - 1]).toMatch(/CodeRabbit.*not an approval/i);

  const approved = harness({ view: [pv()], checks: [ck(...checks)], decision: ok('{"reviewDecision":"APPROVED"}') });
  expect(await approved.go()).toBe(0);
  expect(lastLine(approved)).toBe('review: APPROVED, 0 unresolved thread(s)');
});

/** @spec PRW-WAIT-073 */
test('review: unavailable (and no CodeRabbit note) when either review query fails', async () => {
  const checks = [c('', 'coderabbit', 'pass')];
  for (const s of [{ threads: fail() }, { decision: fail() }, { threads: ok('not a number\n') }]) {
    const h = harness({ view: [pv()], checks: [ck(...checks)], ...s });
    expect(await h.go()).toBe(0);
    expect(lastLine(h)).toBe('review: unavailable');
    expect(h.text().join('\n')).not.toMatch(/not an approval/i);
  }
});

/** @spec PRW-WAIT-074 */
test('the review state never changes the exit code', async () => {
  for (const [decision, threads] of [['APPROVED', '0'], ['CHANGES_REQUESTED', '9'], ['', '0']] as const) {
    const pass = harness({ view: [pv()], checks: [ck(c('', 'a', 'pass'))], decision: ok(JSON.stringify({ reviewDecision: decision })), threads: ok(threads) });
    expect(await pass.go()).toBe(0);
    const red = harness({ view: [pv()], checks: [ck(c('', 'a', 'fail'))], decision: ok(JSON.stringify({ reviewDecision: decision })), threads: ok(threads) });
    expect(await red.go()).toBe(1);
  }
});
