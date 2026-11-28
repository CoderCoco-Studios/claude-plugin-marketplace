import { expect, test } from 'bun:test';
import { appendFileSync, existsSync, utimesSync } from 'node:fs';
import { join } from 'node:path';
import { appendEvents, loadEvents, matchOverride, prune, sessionFile, stateDir } from '../src/lib/state.ts';
import { tmp } from './helpers.ts';

test('stateDir uses CLAUDE_PLUGIN_DATA, else tmpdir', () => {
  expect(stateDir({ CLAUDE_PLUGIN_DATA: '/d' })).toBe('/d/sessions');
  expect(stateDir({})).toContain('issue-template-gate');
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
  prune(dir, now);
  expect(existsSync(sessionFile(dir, 'old'))).toBe(false);
  expect(existsSync(sessionFile(dir, 'new'))).toBe(true);
  prune(join(dir, 'missing'), now); // no throw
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
