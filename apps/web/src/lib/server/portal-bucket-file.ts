import { randomUUID } from 'node:crypto';
import { constants, type BigIntStats } from 'node:fs';
import fs from 'node:fs/promises';
import { dirname, join, relative, resolve, sep } from 'node:path';
import { parseBuckets } from '@penjaga/validator';
import { PortalError } from './portal-checkout.ts';

type BucketPlan = { bytes: Buffer; path: string; managed: boolean };

function isMissing(cause: unknown): boolean {
  return cause !== null && typeof cause === 'object' && 'code' in cause && cause.code === 'ENOENT';
}

function checkedPath(root: string, target: string): string {
  if (!/^public\/data\/buckets\/[a-z0-9](?:[a-z0-9-]{0,38}[a-z0-9])?\/[a-z0-9](?:[a-z0-9-]{0,78}[a-z0-9])?\.csv$/.test(target)) {
    throw new PortalError('The public bucket destination is unsafe.');
  }
  const absolute = resolve(root, target);
  const path = relative(root, absolute);
  if (!path || path.startsWith(`..${sep}`) || path === '..' || resolve(root, path) !== absolute) {
    throw new PortalError('The public bucket destination is outside the portal.');
  }
  return absolute;
}

async function inspectExisting(target: string, managed: boolean): Promise<{ stat: BigIntStats; bytes: Buffer } | undefined> {
  let before: BigIntStats;
  try { before = await fs.lstat(target, { bigint: true }); } catch (cause) {
    if (isMissing(cause)) return undefined;
    throw new PortalError('Could not inspect the existing public bucket file.', { cause });
  }
  if (!before.isFile() || before.nlink !== 1n) throw new PortalError('The public bucket destination must be a regular single-link file.');
  if (!managed) throw new PortalError('A public bucket file already exists at the destination without a matching catalogue resource. Review it manually.');
  if (before.size > 1_000_000n) throw new PortalError('The existing public bucket file exceeds the 1 MB limit.');
  const file = await fs.open(target, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  try {
    const opened = await file.stat({ bigint: true });
    if (!opened.isFile() || opened.nlink !== 1n || opened.dev !== before.dev || opened.ino !== before.ino) {
      throw new PortalError('The public bucket file changed while opening it. Refresh the preview.');
    }
    const bytes = await file.readFile();
    try { parseBuckets(bytes); } catch (cause) {
      throw new PortalError('The existing public bucket file is invalid. Review it manually before replacing it.', { cause });
    }
    return { stat: opened, bytes };
  } finally { await file.close(); }
}

async function ensureDirectory(path: string): Promise<void> {
  try { await fs.mkdir(path); } catch (cause) {
    if (!isMissing(cause) && !(cause !== null && typeof cause === 'object' && 'code' in cause && cause.code === 'EEXIST')) throw cause;
  }
  const stat = await fs.lstat(path);
  if (!stat.isDirectory() || stat.isSymbolicLink() || await fs.realpath(path) !== path) {
    throw new PortalError('The public bucket directory must be a real directory, not a symlink.');
  }
}

async function inspectDirectories(root: string, target: string): Promise<void> {
  const rootPath = await fs.realpath(root);
  if (rootPath !== resolve(root)) throw new PortalError('The managed portal clone path changed.');
  const publicPath = join(rootPath, 'public');
  const dataPath = join(publicPath, 'data');
  const bucketsPath = join(dataPath, 'buckets');
  for (const directory of [publicPath, dataPath, bucketsPath]) {
    try {
      const stat = await fs.lstat(directory);
      if (!stat.isDirectory() || stat.isSymbolicLink() || await fs.realpath(directory) !== directory) {
        throw new PortalError('The public bucket directory must be a real directory, not a symlink.');
      }
    } catch (cause) {
      if (directory !== bucketsPath || !isMissing(cause)) throw cause;
    }
  }
  const namespacePath = dirname(target);
  try {
    const stat = await fs.lstat(namespacePath);
    if (!stat.isDirectory() || stat.isSymbolicLink() || await fs.realpath(namespacePath) !== namespacePath) {
      throw new PortalError('The public bucket directory must be a real directory, not a symlink.');
    }
  } catch (cause) {
    if (!isMissing(cause)) throw cause;
  }
}

export async function bucketSummaryChanged(root: string, bucket: BucketPlan): Promise<boolean> {
  const target = checkedPath(root, bucket.path);
  await inspectDirectories(root, target);
  const current = await inspectExisting(target, bucket.managed);
  return !current?.bytes.equals(bucket.bytes);
}

export async function writeBucketSummary(root: string, bucket: BucketPlan, allowProposalFile: boolean): Promise<void> {
  const target = checkedPath(root, bucket.path);
  const rootPath = await fs.realpath(root);
  if (rootPath !== resolve(root)) throw new PortalError('The managed portal clone path changed.');
  const publicPath = join(rootPath, 'public');
  const dataPath = join(publicPath, 'data');
  const bucketsPath = join(dataPath, 'buckets');
  const namespacePath = dirname(target);
  for (const directory of [publicPath, dataPath, bucketsPath, namespacePath]) await ensureDirectory(directory);

  const current = await inspectExisting(target, bucket.managed || allowProposalFile);
  if (current?.bytes.equals(bucket.bytes)) return;
  const temporary = join(namespacePath, `.bucket-${randomUUID()}.tmp`);
  const file = await fs.open(temporary, constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL | constants.O_NOFOLLOW, current ? Number(current.stat.mode & 0o777n) : 0o644);
  try {
    await file.writeFile(bucket.bytes);
    await file.sync();
  } catch (cause) {
    await file.close();
    await fs.unlink(temporary).catch((cleanupError) => { if (!isMissing(cleanupError)) throw cleanupError; });
    throw new PortalError('Could not write the public bucket summary.', { cause });
  }
  await file.close();
  try {
    if (current) {
      const beforeRename = await fs.lstat(target, { bigint: true });
      if (!beforeRename.isFile() || beforeRename.nlink !== 1n || beforeRename.dev !== current.stat.dev || beforeRename.ino !== current.stat.ino) {
        throw new PortalError('The public bucket file changed before replacement. Refresh the preview.');
      }
      await fs.rename(temporary, target);
    } else {
      await fs.link(temporary, target);
      await fs.unlink(temporary);
    }
    const directory = await fs.open(namespacePath, constants.O_RDONLY);
    try { await directory.sync(); } finally { await directory.close(); }
  } catch (cause) {
    await fs.unlink(temporary).catch((cleanupError) => { if (!isMissing(cleanupError)) throw cleanupError; });
    if (cause instanceof PortalError) throw cause;
    throw new PortalError('Could not write the public bucket summary without overwriting an unexpected file.', { cause });
  }
}
