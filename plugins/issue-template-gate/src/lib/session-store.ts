// SessionStore: one session's append-only JSONL state (reads, overrides, consumptions, cached
// discovery). One line per event, so appends are safe with parallel hooks. Also prunes old sessions.

import { appendFileSync, existsSync, mkdirSync, readdirSync, readFileSync, statSync, unlinkSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { templateKey } from './templates.ts';
import type { DiscoverOk } from './template-discovery.ts';

export type StateEvent =
  | { t: 'read'; repo: string; path: string; ts: number }
  | { t: 'override'; id: string; repo: string | null; ts: number }
  | { t: 'consume'; id: string; ts: number }
  | { t: 'discover'; repo: string; ts: number; result: DiscoverOk };

export const PRUNE_AGE_MS = 7 * 24 * 60 * 60 * 1000;

export class SessionStore {
  private cache: StateEvent[] | null = null;

  constructor(
    readonly dir: string,
    readonly sessionId: string,
    private readonly now: () => number = () => Date.now(),
  ) {}

  /** `${CLAUDE_PLUGIN_DATA}/sessions`, or a tmpdir fallback. */
  static dirFromEnv(env: Record<string, string | undefined> = process.env): string {
    return join(env.CLAUDE_PLUGIN_DATA || join(tmpdir(), 'issue-template-gate'), 'sessions');
  }

  /** Delete session files not modified for more than `maxAgeMs`. Errors are ignored. */
  static prune(dir: string, now: number, maxAgeMs = PRUNE_AGE_MS): void {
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

  /** Path of this session's JSONL file (session id sanitized). */
  get file(): string {
    return join(this.dir, `${(this.sessionId || 'unknown').replace(/[^A-Za-z0-9_-]/g, '_')}.jsonl`);
  }

  /** All events for the session (loaded once); malformed lines are skipped. */
  events(): StateEvent[] {
    if (this.cache) return this.cache;
    const out: StateEvent[] = [];
    if (existsSync(this.file)) {
      for (const line of readFileSync(this.file, 'utf8').split('\n')) {
        if (!line.trim()) continue;
        try {
          const e = JSON.parse(line);
          if (e && typeof e.t === 'string') out.push(e);
        } catch {
          // ignore a torn or corrupt line
        }
      }
    }
    return (this.cache = out);
  }

  /** Append events to the file (and the loaded view). */
  append(events: StateEvent[]): void {
    if (events.length === 0) return;
    mkdirSync(this.dir, { recursive: true });
    appendFileSync(this.file, events.map((e) => JSON.stringify(e) + '\n').join(''));
    this.cache?.push(...events);
  }

  /** Record template reads. */
  addReads(reads: { repo: string; path: string }[]): void {
    const ts = this.now();
    this.append(reads.map((r) => ({ t: 'read', repo: r.repo, path: r.path, ts })));
  }

  /** Record a user override (null repo = any repo). */
  addOverride(repo: string | null): void {
    const ts = this.now();
    this.append([{ t: 'override', id: `${ts}-${Math.random().toString(36).slice(2, 10)}`, repo, ts }]);
  }

  /** Normalized keys of every template read this session. */
  readKeys(): Set<string> {
    return new Set(this.events().flatMap((e) => (e.t === 'read' ? [templateKey(e.repo, e.path)] : [])));
  }

  /** Unconsumed overrides, oldest first. */
  pendingOverrides(): { id: string; repo: string | null }[] {
    const consumed = new Set(this.events().flatMap((e) => (e.t === 'consume' ? [e.id] : [])));
    return this.events().flatMap((e) => (e.t === 'override' && !consumed.has(e.id) ? [{ id: e.id, repo: e.repo }] : []));
  }

  /** The override that applies to `repo`: repo-specific first, else generic. Does not consume. */
  matchOverride(repo: string | null): { id: string; repo: string | null } | null {
    const pending = this.pendingOverrides();
    const lower = repo?.toLowerCase();
    return (
      pending.find((o) => o.repo !== null && lower !== undefined && o.repo.toLowerCase() === lower) ??
      pending.find((o) => o.repo === null) ??
      null
    );
  }

  /** Consume the matching override, if any. Returns true when one was used. */
  takeOverride(repo: string | null): boolean {
    const ov = this.matchOverride(repo);
    if (!ov) return false;
    this.append([{ t: 'consume', id: ov.id, ts: this.now() }]);
    return true;
  }

  /** The newest cached discovery for `repo` younger than `ttlMs`, or null. */
  cachedDiscovery(repo: string, ttlMs: number): DiscoverOk | null {
    const now = this.now();
    const lower = repo.toLowerCase();
    const events = this.events();
    for (let i = events.length - 1; i >= 0; i--) {
      const e = events[i];
      if (e.t === 'discover' && e.repo.toLowerCase() === lower && now - e.ts < ttlMs) return e.result;
    }
    return null;
  }

  /** Cache a successful discovery. */
  saveDiscovery(repo: string, result: DiscoverOk): void {
    this.append([{ t: 'discover', repo, ts: this.now(), result }]);
  }
}
