// HookApp: the hook entry point. Parses stdin, builds the object graph once, and dispatches on the
// event. PreToolUse fails closed (any error on a possible issue create → deny with the override
// hint); PostToolUse and UserPromptSubmit fail silent.

import { deny, type GateDecision, type HookInput, IssueGate } from './gate.ts';
import { GitHubCli } from './lib/github-cli.ts';
import { defaultRun, type Run } from './lib/run.ts';
import { SessionStore } from './lib/session-store.ts';
import { TemplateDiscovery } from './lib/template-discovery.ts';
import { OverrideListener } from './override.ts';
import { guardReason, StateGuard } from './state-guard.ts';
import { ReadTracker } from './track.ts';

export interface AppOptions {
  run: Run;
  now: () => number;
  /** Sessions directory (normally `${CLAUDE_PLUGIN_DATA}/sessions`). */
  stateDir: string;
  /** Gate deadline; must stay below the 30 s hook timeout, because a timed-out hook does not block. */
  deadlineMs?: number;
  /** Environment for the state guard (defaults to process.env). */
  env?: Record<string, string | undefined>;
}

export const GATE_DEADLINE_MS = 20_000;

/** Reject after `ms` so a hung gate still produces a deny before Claude Code kills the hook. */
function withDeadline<T>(p: Promise<T>, ms: number): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new Error(`the template check timed out after ${ms} ms`)), ms);
  });
  return Promise.race([p, timeout]).finally(() => clearTimeout(timer));
}

export class HookApp {
  constructor(private readonly opts: AppOptions) {}

  /** Options from the process environment. */
  static fromEnv(env: Record<string, string | undefined> = process.env): HookApp {
    return new HookApp({ run: defaultRun, now: () => Date.now(), stateDir: SessionStore.dirFromEnv(env) });
  }

  /** Hook stdout for a PreToolUse decision; empty string for pass-through. */
  static preToolUseOutput(d: GateDecision): string {
    if (!d) return '';
    if (d.decision === 'deny') {
      return JSON.stringify({
        hookSpecificOutput: { hookEventName: 'PreToolUse', permissionDecision: 'deny', permissionDecisionReason: d.reason },
      });
    }
    // No permissionDecision: an explicit "allow" would bypass the user's permission prompt.
    return JSON.stringify({ hookSpecificOutput: { hookEventName: 'PreToolUse', additionalContext: d.context } });
  }

  /** Build the collaborators for one hook input. */
  wire(input: HookInput) {
    const { run, now, stateDir } = this.opts;
    const gh = new GitHubCli(run);
    const store = new SessionStore(stateDir, input.session_id, now);
    return {
      store,
      gate: new IssueGate(gh, new TemplateDiscovery(gh, run, input.cwd), store, run),
      tracker: new ReadTracker(store, gh, run),
      overrides: new OverrideListener(store),
    };
  }

  /** Guard deny output (no override hint: the user override must not unlock state access). */
  private static guardOutput(reason: string): string {
    return JSON.stringify({ hookSpecificOutput: { hookEventName: 'PreToolUse', permissionDecision: 'deny', permissionDecisionReason: reason } });
  }

  /** Run one hook invocation. `eventArg` comes from hooks.json argv so a crash still knows the event. */
  async handle(raw: string, eventArg: string | undefined): Promise<string> {
    let event = eventArg;
    // Until detection proves otherwise, a call mentioning "issue" may be a create; a crash then denies.
    let mayBeCreate = /issue/i.test(raw);
    // Likewise, a call mentioning the state's names may touch the state; a guard crash then denies.
    const mayTouchState = StateGuard.suspicious(raw);
    let phase: 'parse' | 'guard' | 'gate' = 'parse';
    try {
      const input = JSON.parse(raw) as HookInput;
      event = input.hook_event_name || eventArg;
      if (event === 'PreToolUse') {
        phase = 'guard';
        const guard = StateGuard.fromEnv(this.opts.stateDir, this.opts.env ?? process.env);
        const blocked = guard.check(input.tool_name ?? '', input.tool_input ?? {}, input.cwd ?? '');
        if (blocked) return HookApp.guardOutput(blocked);
        phase = 'gate';
        mayBeCreate = true;
        if (IssueGate.detect(input).length === 0) return '';
        const decision = this.wire(input).gate.decide(input);
        return HookApp.preToolUseOutput(await withDeadline(decision, this.opts.deadlineMs ?? GATE_DEADLINE_MS));
      }
      try {
        SessionStore.prune(this.opts.stateDir, this.opts.now());
        const app = this.wire(input);
        if (event === 'PostToolUse') {
          await app.tracker.track({ tool_name: input.tool_name ?? '', tool_input: input.tool_input ?? {}, cwd: input.cwd });
        } else if (event === 'UserPromptSubmit') app.overrides.onPrompt(input.prompt ?? '');
      } catch {
        // fail silent: tracking/override errors must never disturb the session
      }
      return '';
    } catch (e) {
      if (event !== 'PreToolUse') return '';
      const msg = e instanceof Error ? e.message : String(e);
      // Crash while guarding (or unparseable input) that may touch the state: deny, still without the hint.
      if (mayTouchState && (phase === 'guard' || (phase === 'parse' && !mayBeCreate))) {
        return HookApp.guardOutput(guardReason('tool', `the guard could not check this call: ${msg}`));
      }
      // A guard crash must not skip the template gate: a possible create still fails closed.
      if (!mayBeCreate) return '';
      return HookApp.preToolUseOutput(deny(`Issue-template-gate crashed while checking this command, so it was blocked (fail closed).\nError: ${msg}`, null));
    }
  }
}

if (import.meta.main) {
  const out = await HookApp.fromEnv().handle(await Bun.stdin.text(), process.argv[2]);
  if (out) process.stdout.write(out + '\n');
  process.exit(0);
}
