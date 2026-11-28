import { expect, test } from 'bun:test';
import { appendFileSync, existsSync, utimesSync } from 'node:fs';
import { join } from 'node:path';
import { SessionStore, type StateEvent } from '../src/lib/session-store.ts';

const store = (dir: string, id: string) => new SessionStore(dir, id);
const sessionFile = (dir: string, id: string) => store(dir, id).file;
const appendEvents = (dir: string, id: string, ev: StateEvent[]) => store(dir, id).append(ev);
const loadEvents = (dir: string, id: string) => store(dir, id).events();
/** A store whose file holds exactly `ev`, for override matching. */
function matchOverride(ev: StateEvent[], repo: string | null) {
  const s = store(tmp(), 'm');
  s.append(ev);
  return s.matchOverride(repo);
}
import { tmp } from './helpers.ts';

test('stateDir uses CLAUDE_PLUGIN_DATA, else tmpdir', () => {
  expect(SessionStore.dirFromEnv({ CLAUDE_PLUGIN_DATA: '/d' })).toBe('/d/sessions');
  expect(SessionStore.dirFromEnv({})).toContain('issue-template-gate');
});

test('append/load round-trip, skipping corrupt lines; session id is sanitized', () => {
  const dir = tmp();
  appendEvents(dir, 's/../1', [{ t: 'read', repo: 'o/r', path: 'p', ts: 1 }]);
  appendFileSync(sessionFile(dir, 's/../1'), '{torn\n');
  appendEvents(dir, 's/../1', [{ t: 'override', id: 'a', repo: null, ts: 2 }]);
  expect(sessionFile(dir, 's/../1')).toBe(join(dir, 's____1.jsonl'));
  expect(loadEvents(dir, 's/../1').map((e) => e.t)).toEqual(['read', 'override']);
  expect(loadEvents(dir, 'other')).toEqual([]);
});

test('prune deletes sessions older than 7 days only', () => {
  const dir = tmp();
  appendEvents(dir, 'old', [{ t: 'consume', id: 'x', ts: 0 }]);
  appendEvents(dir, 'new', [{ t: 'consume', id: 'x', ts: 0 }]);
  const now = Date.now();
  const eightDays = (now - 8 * 864e5) / 1000;
  utimesSync(sessionFile(dir, 'old'), eightDays, eightDays);
  SessionStore.prune(dir, now);
  expect(existsSync(sessionFile(dir, 'old'))).toBe(false);
  expect(existsSync(sessionFile(dir, 'new'))).toBe(true);
  SessionStore.prune(join(dir, 'missing'), now); // no throw
});

test('matchOverride prefers repo-specific, falls back to generic, skips consumed', () => {
  const ev = [
    { t: 'override' as const, id: 'g', repo: null, ts: 1 },
    { t: 'override' as const, id: 's', repo: 'O/R', ts: 2 },
  ];
  expect(matchOverride(ev, 'o/r')?.id).toBe('s');
  expect(matchOverride(ev, 'x/y')?.id).toBe('g');
  expect(matchOverride([...ev, { t: 'consume', id: 'g', ts: 3 }], 'x/y')).toBeNull();
  expect(matchOverride([ev[1]], null)).toBeNull();
});

test('takeOverride consumes once; readKeys normalizes; cachedDiscovery honours the TTL', () => {
  const t = { now: 1000 };
  const dir = tmp();
  const s = new SessionStore(dir, 'x', () => t.now);
  s.addOverride(null);
  s.addReads([{ repo: 'O/R', path: './.github/ISSUE_TEMPLATE/Bug.yml' }]);
  s.saveDiscovery('o/r', { ok: true, source: 'none', templates: [] });
  // A fresh store over the same file sees the same state.
  const s2 = new SessionStore(dir, 'x', () => t.now);
  expect(s2.takeOverride('a/b')).toBe(true);
  expect(s2.takeOverride('a/b')).toBe(false);
  expect(s2.readKeys().has('o/r|.github/issue_template/bug.yml')).toBe(true);
  expect(s2.cachedDiscovery('O/R', 500)).toEqual({ ok: true, source: 'none', templates: [] });
  t.now += 600;
  expect(s2.cachedDiscovery('o/r', 500)).toBeNull();
});
