// Injectable process runner so tests never touch git, gh, or the network.

export interface RunResult {
  code: number;
  stdout: string;
  stderr: string;
}

export type Run = (cmd: string[], cwd?: string) => Promise<RunResult>;

/** Default runner: Bun.spawn with prompts disabled. A missing binary or bad cwd becomes code 127. */
export const defaultRun: Run = async (cmd, cwd) => {
  try {
    const p = Bun.spawn(cmd, {
      cwd,
      stdin: 'ignore',
      stdout: 'pipe',
      stderr: 'pipe',
      env: { ...process.env, GH_PROMPT_DISABLED: '1', GH_NO_UPDATE_NOTIFIER: '1', GIT_TERMINAL_PROMPT: '0' },
    });
    const [stdout, stderr, code] = await Promise.all([
      new Response(p.stdout).text(),
      new Response(p.stderr).text(),
      p.exited,
    ]);
    return { code, stdout, stderr };
  } catch (e) {
    return { code: 127, stdout: '', stderr: e instanceof Error ? e.message : String(e) };
  }
};
