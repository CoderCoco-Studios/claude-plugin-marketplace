// PostToolUse: record template reads. PostToolUse fires only on success, so failed reads never count.

import type { Deps, HookInput } from './gate.ts';
import { readTargets } from './lib/read-targets.ts';
import { appendEvents, type StateEvent } from './lib/state.ts';

export async function track(input: HookInput, deps: Deps): Promise<number> {
  const targets = await readTargets(
    { tool_name: input.tool_name ?? '', tool_input: input.tool_input ?? {}, cwd: input.cwd },
    deps.run,
  );
  const ts = deps.now();
  const events: StateEvent[] = targets.map((t) => ({ t: 'read', repo: t.repo, path: t.path, ts }));
  appendEvents(deps.stateDir, input.session_id, events);
  return events.length;
}
