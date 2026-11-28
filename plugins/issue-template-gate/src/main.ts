// Hook entry point. Reads the hook JSON from stdin and dispatches on the event.
// PreToolUse fails closed (any error → deny with override hint); the other events fail silent.

import { deny, detectCreates, gate, type Deps, type HookInput } from './gate.ts';
import { defaultRun } from './lib/run.ts';
import { prune, stateDir } from './lib/state.ts';
import { override } from './override.ts';
import { track } from './track.ts';

export function defaultDeps(): Deps {
  return { run: defaultRun, now: () => Date.now(), stateDir: stateDir() };
}

/** Hook stdout for a PreToolUse decision; empty string for pass-through. */
export function preToolUseOutput(d: Awaited<ReturnType<typeof gate>>): string {
  if (!d) return '';
  if (d.decision === 'deny') {
    return JSON.stringify({
      hookSpecificOutput: { hookEventName: 'PreToolUse', permissionDecision: 'deny', permissionDecisionReason: d.reason },
    });
  }
  // No permissionDecision: an explicit "allow" would bypass the user's permission prompt.
  return JSON.stringify({ hookSpecificOutput: { hookEventName: 'PreToolUse', additionalContext: d.context } });
}

/** Run one hook invocation. `eventArg` comes from hooks.json argv so a crash still knows the event. */
export async function runHook(raw: string, eventArg: string | undefined, deps: Deps): Promise<string> {
  let event = eventArg;
  // Until detection proves otherwise, a call mentioning "issue" may be a create; a crash then denies.
  let mayBeCreate = /issue/i.test(raw);
  try {
    const input = JSON.parse(raw) as HookInput;
    event = input.hook_event_name || eventArg;
    if (event === 'PreToolUse') {
      mayBeCreate = true;
      if (detectCreates(input).length === 0) return '';
      return preToolUseOutput(await gate(input, deps));
    }
    try {
      prune(deps.stateDir, deps.now());
      if (event === 'PostToolUse') await track(input, deps);
      else if (event === 'UserPromptSubmit') override(input, deps);
    } catch {
      // fail silent: tracking/override errors must never disturb the session
    }
    return '';
  } catch (e) {
    if (event !== 'PreToolUse' || !mayBeCreate) return '';
    const msg = e instanceof Error ? e.message : String(e);
    return preToolUseOutput(deny(`Issue-template-gate crashed while checking this command, so it was blocked (fail closed).\nError: ${msg}`, null));
  }
}

if (import.meta.main) {
  const raw = await Bun.stdin.text();
  const out = await runHook(raw, process.argv[2], defaultDeps());
  if (out) process.stdout.write(out + '\n');
  process.exit(0);
}
