import fs from 'node:fs';
import path from 'node:path';
import type { RouterRunRequest } from '../client/protocol.ts';

function contained(root: string, candidate: string) {
  const relative = path.relative(root, candidate);
  return relative !== '..' && !relative.startsWith(`..${path.sep}`) && !path.isAbsolute(relative);
}

export function resolveWorkspace(
  request: Pick<RouterRunRequest, 'workspaceDir' | 'targetFiles'>,
  fallback: string,
) {
  const requested = request.workspaceDir ?? fallback;
  if (typeof requested !== 'string' || !path.isAbsolute(requested))
    throw new Error('workspaceDir must be an absolute directory path');
  const workspaceDir = fs.realpathSync(requested);
  if (!fs.statSync(workspaceDir).isDirectory()) throw new Error('workspaceDir must be a directory');
  if (
    request.targetFiles !== undefined &&
    (!Array.isArray(request.targetFiles) || request.targetFiles.length > 100)
  )
    throw new Error('targetFiles must contain at most 100 relative file paths');
  const files = new Map<string, string>();
  for (const name of request.targetFiles ?? []) {
    if (typeof name !== 'string' || !name || path.isAbsolute(name))
      throw new Error('targetFiles must be relative file paths');
    const file = path.resolve(workspaceDir, name);
    if (file === workspaceDir || !contained(workspaceDir, file))
      throw new Error('Target file is outside the workspace');
    let existing = file;
    while (true) {
      try {
        fs.lstatSync(existing);
        break;
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
        existing = path.dirname(existing);
      }
    }
    if (!contained(workspaceDir, fs.realpathSync(existing)))
      throw new Error('Target file is outside the workspace');
    try {
      if (!fs.statSync(file).isFile()) throw new Error('Target must be a file');
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
    }
    files.set(path.relative(workspaceDir, file), file);
  }
  return { workspaceDir, files };
}

export async function snapshotFiles(files: Map<string, string>) {
  return new Map(
    await Promise.all(
      [...files].map(async ([name, file]) => {
        try {
          return [name, await fs.promises.readFile(file)] as const;
        } catch (error) {
          if ((error as NodeJS.ErrnoException).code === 'ENOENT') return [name, null] as const;
          throw error;
        }
      }),
    ),
  );
}
