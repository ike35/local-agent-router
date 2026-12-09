import { spawn } from 'node:child_process';
import { runtimeOptions } from '../config/runtime.ts';

export function runCliCommand(
  runId: number,
  cmd: string,
  args: string[],
  cwd: string,
  timeoutMs = runtimeOptions().timeoutMs,
  signal?: AbortSignal,
  onActivity?: (stream: 'stdout' | 'stderr') => void,
): Promise<{ exitCode: number | null; stdout: string; stderr: string; durationMs: number }> {
  const startedAt = Date.now();
  return new Promise((resolve, reject) => {
    const child = spawn(cmd, args, {
      cwd,
      stdio: ['ignore', 'pipe', 'pipe'],
      env: process.env,
      signal,
    });
    let stdout = '';
    let stderr = '';
    const timer =
      timeoutMs > 0
        ? setTimeout(() => {
            child.kill('SIGTERM');
            const detail = (stderr || stdout).trim().slice(-400);
            console.error(
              `[local-agent-router] [run#${runId}] timed out after ${timeoutMs / 1000}s`,
            );
            reject(
              new Error(
                detail
                  ? `CLI timed out after ${timeoutMs / 1000}s: ${detail}`
                  : `CLI timed out after ${timeoutMs / 1000}s`,
              ),
            );
          }, timeoutMs)
        : null;

    child.stdout.on('data', (d: Buffer) => {
      stdout += d.toString('utf8');
      onActivity?.('stdout');
    });
    child.stderr.on('data', (d: Buffer) => {
      stderr += d.toString('utf8');
      onActivity?.('stderr');
    });
    child.on('error', (err) => {
      if (timer) clearTimeout(timer);
      console.error(`[local-agent-router] [run#${runId}] spawn error:`, err.message);
      reject(err);
    });
    child.on('close', (exitCode) => {
      if (timer) clearTimeout(timer);
      const durationMs = Date.now() - startedAt;
      console.log(
        `[local-agent-router] [run#${runId}] exited code=${exitCode} duration=${durationMs}ms stdout=${stdout.length}B stderr=${stderr.length}B`,
      );
      resolve({
        exitCode,
        stdout,
        stderr,
        durationMs,
      });
    });
  });
}
