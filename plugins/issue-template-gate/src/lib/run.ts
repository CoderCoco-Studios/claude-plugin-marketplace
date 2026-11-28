// Injectable process runner so tests never touch git, gh, or the network.

export interface RunResult {
  code: number;
  stdout: string;
  stderr: string;
}

export type Run = (cmd: string[], cwd?: string) => Promise<RunResult>;

/** Per-subprocess limit for the default runner; well under the 30 s hook timeout. */
export const SUBPROCESS_TIMEOUT_MS = 10_000;

/**
 * A runner using Bun.spawn with prompts disabled. A missing binary or bad cwd becomes code 127;
 * a process still running after `timeoutMs` is killed and reported as code 124 ("timed out").
 */
export function runWithTimeout(timeoutMs: number): Run {
  return async (cmd, cwd) => {
    try {
      const p = Bun.spawn(cmd, {
        cwd,
        stdin: 'ignore',
        stdout: 'pipe',
        stderr: 'pipe',
        env: { ...process.env, GH_PROMPT_DISABLED: '1', GH_NO_UPDATE_NOTIFIER: '1', GIT_TERMINAL_PROMPT: '0' },
      });
      let timedOut = false;
      const timer = setTimeout(() => {
        timedOut = true;
        p.kill();
      }, timeoutMs);
      const [stdout, stderr, code] = await Promise.all([
        new Response(p.stdout).text(),
        new Response(p.stderr).text(),
        p.exited,
      ]).finally(() => clearTimeout(timer));
      if (timedOut) return { code: 124, stdout, stderr: `${cmd[0]} timed out after ${timeoutMs} ms` };
      return { code, stdout, stderr };
    } catch (e) {
      return { code: 127, stdout: '', stderr: e instanceof Error ? e.message : String(e) };
    }
  };
}

/** Default runner: Bun.spawn with prompts disabled and a per-process timeout. */
export const defaultRun: Run = runWithTimeout(SUBPROCESS_TIMEOUT_MS);
