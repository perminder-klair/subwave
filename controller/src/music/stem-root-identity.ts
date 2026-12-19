import { open, readFile, realpath } from 'node:fs/promises';
import path from 'node:path';

export async function stemMountId(fd: number): Promise<string | undefined> {
  const info = await readFile(`/proc/self/fdinfo/${fd}`, 'utf8');
  return /^mnt_id:\s*(\d+)$/m.exec(info)?.[1];
}

export async function openStemRoot(root: string) {
  const configured = path.resolve(root);
  const resolved = await realpath(configured);
  const handle = await open(resolved, 'r');
  try {
    const info = await handle.stat({ bigint: true });
    const mount = await stemMountId(handle.fd);
    if (!info.isDirectory() || !mount) throw new Error('Unable to identify the stems mount');
    return { handle, identity: JSON.stringify([configured, resolved, String(info.dev), String(info.ino), mount]),
      mount, dir: `/proc/self/fd/${handle.fd}` };
  } catch (error) {
    await handle.close();
    throw error;
  }
}

export async function stemRootIdentity(rootPath: string): Promise<string> {
  const root = await openStemRoot(rootPath);
  await root.handle.close();
  return root.identity;
}
