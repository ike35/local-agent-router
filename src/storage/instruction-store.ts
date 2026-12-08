import type { RouterInstructions } from '../client/protocol.ts';
import { readJsonFile, writePrivateJson } from './json-file.ts';

function validateId(id: string) {
  if (typeof id !== 'string' || !id.trim() || id.length > 512 || /[\u0000-\u001f]/.test(id))
    throw new Error('Invalid instruction ID');
}

export function createInstructionStore(file: string) {
  const records = readJsonFile<RouterInstructions[]>(file, []);
  if (!Array.isArray(records)) throw new Error('Invalid instruction store');
  const instructions = new Map(
    records.map((record) => {
      validateId(record.id);
      if (typeof record.text !== 'string' || typeof record.updatedAt !== 'string')
        throw new Error('Invalid saved instructions');
      return [record.id, record];
    }),
  );
  const persist = () => writePrivateJson(file, [...instructions.values()]);
  return {
    get(id: string) {
      validateId(id);
      const record = instructions.get(id);
      return record ? { ...record } : null;
    },
    save(id: string, text: string) {
      validateId(id);
      if (typeof text !== 'string' || !text.trim() || Buffer.byteLength(text) > 1024 * 1024)
        throw new Error('Instructions must be nonempty text of at most 1 MiB');
      const previous = instructions.get(id);
      if (previous?.text === text) return { ...previous };
      const record = { id, text, updatedAt: new Date().toISOString() };
      instructions.set(id, record);
      try {
        persist();
      } catch (error) {
        if (previous) instructions.set(id, previous);
        else instructions.delete(id);
        throw error;
      }
      return { ...record };
    },
    remove(id: string) {
      validateId(id);
      const previous = instructions.get(id);
      if (!previous) return false;
      instructions.delete(id);
      try {
        persist();
      } catch (error) {
        instructions.set(id, previous);
        throw error;
      }
      return true;
    },
  };
}

export type InstructionStore = ReturnType<typeof createInstructionStore>;
