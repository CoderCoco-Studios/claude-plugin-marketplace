// Per-session append-only JSONL state. One line per event; appends are safe with parallel hooks.

import { appendFileSync, existsSync, mkdirSync, readdirSync, readFileSync, statSync, unlinkSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { DiscoverOk } from './discover.ts';

export type StateEvent =
  | { t: 'read'; repo: string; path: string; ts: number }
  | { t: 'override'; id: string; repo: string | null; ts: number }
  | { t: 'consume'; id: string; ts: number }
  | { t: 'discover'; repo: string; ts: number; result: DiscoverOk };

export const PRUNE_AGE_MS = 7 * 24 * 60 * 60 * 1000;

/** `${CLAUDE_PLUGIN_DATA}/sessions`, or a tmpdir fallback. */
export function stateDir(env: Record<string, string | undefined> = process.env): string {
  const base = env.CLAUDE_PLUGIN_DATA || join(tmpdir(), 'issue-template-gate');
  return join(base, 'sessions');
}

export function sessionFile(dir: string, sessionId: string): string {
  const safe = (sessionId || 'unknown').replace(/[^A-Za-z0-9_-]/g, '_');
  return join(dir, `${safe}.jsonl`);
}

export function appendEvents(dir: string, sessionId: string, events: StateEvent[]): void {
  if (events.length === 0) return;
  mkdirSync(dir, { recursive: true });
  appendFileSync(sessionFile(dir, sessionId), events.map((e) => JSON.stringify(e) + '\n').join(''));
}

/** All events for a session; malformed lines are skipped. */
export function loadEvents(dir: string, sessionId: string): StateEvent[] {
  const f = sessionFile(dir, sessionId);
  if (!existsSync(f)) return [];
  const out: StateEvent[] = [];
  for (const line of readFileSync(f, 'utf8').split('\n')) {
    if (!line.trim()) continue;
    try {
      const e = JSON.parse(line);
      if (e && typeof e.t === 'string') out.push(e);
    } catch {
      // ignore a torn or corrupt line
    }
  }
  return out;
}

/** Delete session files not modified for more than `maxAgeMs`. Errors are ignored. */
export function prune(dir: string, now: number, maxAgeMs = PRUNE_AGE_MS): void {
  let names: string[];
  try {
    names = readdirSync(dir);
  } catch {
    return;
  }
  for (const n of names) {
    if (!n.endsWith('.jsonl')) continue;
    try {
      const f = join(dir, n);
      if (now - statSync(f).mtimeMs > maxAgeMs) unlinkSync(f);
    } catch {
      // concurrent prune or permission issue: skip
    }
  }
}

/** Unconsumed overrides, oldest first. */
export function pendingOverrides(events: StateEvent[]): { id: string; repo: string | null }[] {
  const consumed = new Set(events.filter((e) => e.t === 'consume').map((e) => (e as { id: string }).id));
  return events
    .filter((e): e is Extract<StateEvent, { t: 'override' }> => e.t === 'override' && !consumed.has(e.id))
    .map((e) => ({ id: e.id, repo: e.repo }));
}

/**
 * The override that applies to a create for `repo`: a repo-specific one first, else a generic one.
 */
export function matchOverride(events: StateEvent[], repo: string | null): { id: string; repo: string | null } | null {
  const pending = pendingOverrides(events);
  const lower = repo?.toLowerCase();
  return (
    pending.find((o) => o.repo !== null && lower !== undefined && o.repo.toLowerCase() === lower) ??
    pending.find((o) => o.repo === null) ??
    null
  );
}
