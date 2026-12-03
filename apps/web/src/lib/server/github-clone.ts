import fs from 'node:fs/promises';
import { join } from 'node:path';
import { metadataObject } from '../metadata-json.ts';
import type { GithubCloneInput } from '../github-datasets.ts';
import { configuredRoot } from './discovery.ts';
import { command, portalGit, type Command } from './portal-checkout.ts';

export class GithubCloneError extends Error {
  readonly status: 400 | 409 | 500;
  constructor(message: string, status: 400 | 409 | 500 = 500, options?: ErrorOptions) {
    super(message, options);
    this.status = status;
  }
}

const shaPattern = /^[a-f0-9]{40}$/;
const pending = 'penjaga-clone-pending';
const busy = new Set<string>();
const maxFileBytes = 16 * 1024 * 1024;
const maxTotalBytes = 64 * 1024 * 1024;

function validateInput(input: GithubCloneInput) {
  if (!input || typeof input.repository !== 'string'
    || !/^[A-Za-z0-9](?:[A-Za-z0-9-]{0,37}[A-Za-z0-9])?\/ds-[a-z0-9]+(?:-[a-z0-9]+)*$/.test(input.repository)
    || input.repository.split('/')[1].length > 100 || !Number.isSafeInteger(input.id) || input.id <= 0
    || typeof input.private !== 'boolean' || typeof input.sha !== 'string' || !shaPattern.test(input.sha)) {
    throw new GithubCloneError('Refresh the GitHub dataset and confirm a valid main checkout.', 400);
  }
}

async function api(run: Command, repository: string, suffix: string) {
  const data: unknown = JSON.parse(await run('gh', ['api', `repos/${repository}${suffix}`, '--hostname', 'github.com', '--method', 'GET']));
  if (!metadataObject(data)) throw new GithubCloneError('GitHub returned an invalid repository response.');
  return data;
}

async function verifyRemote(input: GithubCloneInput, run: Command) {
  const repo = await api(run, input.repository, '');
  if (repo.id !== input.id || typeof repo.full_name !== 'string' || repo.full_name.toLowerCase() !== input.repository.toLowerCase()
    || repo.private !== input.private) throw new GithubCloneError('Repository identity or visibility changed. Refresh the confirmation.', 409);
  const ref = await api(run, input.repository, '/git/ref/heads/main');
  if (ref.ref !== 'refs/heads/main' || !metadataObject(ref.object) || ref.object.type !== 'commit' || ref.object.sha !== input.sha) {
    throw new GithubCloneError('main changed or is unavailable. Refresh the confirmation before cloning.', 409);
  }
}

/** Inspect immutable tree sizes before downloading file contents or checking anything out. */
async function inspectTree(input: GithubCloneInput, run: Command) {
  const commit = await api(run, input.repository, `/git/commits/${input.sha}`);
  if (commit.sha !== input.sha || !metadataObject(commit.tree) || typeof commit.tree.sha !== 'string' || !shaPattern.test(commit.tree.sha)) {
    throw new GithubCloneError('Could not verify the selected main tree.');
  }
  const result = await api(run, input.repository, `/git/trees/${commit.tree.sha}?recursive=1`);
  if (result.sha !== commit.tree.sha || result.truncated !== false || !Array.isArray(result.tree) || result.tree.length > 10000) {
    throw new GithubCloneError('Checkout requires a complete tree with at most 10,000 entries.', 400);
  }
  let total = 0;
  const paths = new Set<string>();
  const entries: { mode: string; type: string; sha: string; path: string; size?: number }[] = [];
  for (const value of result.tree) {
    if (!metadataObject(value) || typeof value.path !== 'string' || typeof value.mode !== 'string'
      || typeof value.type !== 'string' || typeof value.sha !== 'string' || !shaPattern.test(value.sha)) {
      throw new GithubCloneError('The selected tree contains an invalid entry.', 400);
    }
    const parts = value.path.split('/');
    const key = value.path.normalize('NFC').toLowerCase();
    if (Buffer.byteLength(value.path) > 1024 || parts.length > 10 || /[\\:\p{Cc}]/u.test(value.path)
      || parts.some((part) => !part || ['.', '..', '.git'].includes(part.normalize('NFC').toLowerCase()) || /[. ]$/.test(part))
      || paths.has(key)) throw new GithubCloneError('The selected tree contains unsafe or conflicting paths, or exceeds the path/depth limits.', 400);
    paths.add(key);
    if (value.type === 'blob' && ['100644', '100755'].includes(value.mode)) {
      if (!Number.isSafeInteger(value.size) || Number(value.size) < 0 || Number(value.size) > maxFileBytes) {
        throw new GithubCloneError('Checkout supports regular files up to 16 MiB each.', 400);
      }
      total += Number(value.size);
      if (total > maxTotalBytes) throw new GithubCloneError('Checkout supports at most 64 MiB of tracked file contents.', 400);
    } else if (!(value.type === 'tree' && value.mode === '040000') && !(value.type === 'commit' && value.mode === '160000')) {
      throw new GithubCloneError('Checkout does not support symbolic links or special tree entries.', 400);
    }
    entries.push({ path: value.path, mode: value.mode, type: value.type, sha: value.sha,
      ...(value.type === 'blob' ? { size: Number(value.size) } : {}) });
  }
  return entries;
}

/** A shallow, main-only clone. No remote writes, hooks, filters or submodule downloads. */
export async function cloneGithubDataset(root: string | undefined, input: GithubCloneInput, run: Command = command): Promise<string> {
  validateInput(input);
  const name = input.repository.split('/')[1];
  const parent = await fs.realpath(configuredRoot(root));
  const directory = join(parent, name);
  if (busy.has(directory)) throw new GithubCloneError('A checkout to this destination is already running.', 409);
  busy.add(directory);
  let allocated = false;
  try {
    try {
      await fs.lstat(directory);
      throw new GithubCloneError('The destination already exists. Nothing was overwritten.', 409);
    } catch (cause) {
      if (!(cause instanceof Error) || !('code' in cause) || cause.code !== 'ENOENT') throw cause;
    }
    await verifyRemote(input, run);
    const entries = await inspectTree(input, run);
    try { await fs.mkdir(directory, { mode: 0o700 }); }
    catch (cause) {
      if (cause instanceof Error && 'code' in cause && cause.code === 'EEXIST') throw new GithubCloneError('The destination already exists. Nothing was overwritten.', 409);
      throw cause;
    }
    allocated = true;
    const git = (args: string[]) => portalGit(run, directory, ['-c', 'core.protectHFS=true', '-c', 'core.protectNTFS=true', '-c', 'fetch.fsckObjects=true', ...args]);
    await git(['init', '--template=', '-b', 'main']);
    await fs.writeFile(join(directory, '.git', pending), JSON.stringify(input), { flag: 'wx', mode: 0o600 });
    if ((await git(['rev-parse', '--show-toplevel'])).trim() !== directory) throw new GithubCloneError('The checkout must own its Git directory.');
    const remote = `https://github.com/${input.repository}.git`;
    await git(['remote', 'add', '-t', 'main', 'origin', remote]);
    if ((await git(['remote', 'get-url', '--all', 'origin'])).trim() !== remote
      || (await git(['remote', 'get-url', '--push', '--all', 'origin'])).trim() !== remote) {
      throw new GithubCloneError('Git configuration rewrites the destination. Inspect local Git configuration before retrying.');
    }
    // Depth one excludes historical resource bytes. The immutable tree above bounds selected file contents.
    await git(['fetch', '--depth=1', '--no-tags', '--no-recurse-submodules', '--no-auto-maintenance', 'origin', `${input.sha}:refs/remotes/origin/main`]);
    if ((await git(['rev-parse', 'refs/remotes/origin/main'])).trim() !== input.sha) throw new GithubCloneError('The downloaded main snapshot did not match the confirmation.');
    const actual = (await git(['ls-tree', '-r', '-t', '-l', '-z', input.sha])).split('\0').filter(Boolean);
    const expected = new Map(entries.map((entry) => [entry.path, entry]));
    if (actual.length !== entries.length) throw new GithubCloneError('The downloaded tree did not match the inspected tree.');
    for (const row of actual) {
      const match = /^(\d{6}) (blob|tree|commit) ([a-f0-9]{40})\s+(\d+|-)\t(.+)$/u.exec(row);
      const entry = match ? expected.get(match[5]) : undefined;
      if (!match || !entry || entry.mode !== match[1] || entry.type !== match[2] || entry.sha !== match[3]
        || (entry.type === 'blob' && entry.size !== Number(match[4]))) throw new GithubCloneError('The downloaded tree did not match the inspected tree.');
    }
    const files = entries.filter((entry) => entry.type !== 'tree').map((entry) => entry.path);
    for (let offset = 0; offset < files.length; offset += 100) {
      // --all omits truly unspecified attributes, unlike the ambiguous literal value "unspecified".
      const attrs = (await git(['check-attr', `--source=${input.sha}`, '--all', '-z', '--', ...files.slice(offset, offset + 100)])).split('\0');
      for (let index = 1; index < attrs.length; index += 3) {
        if (attrs[index] === 'filter') throw new GithubCloneError('Checkout filters, including LFS filters, are not supported. No filter scripts were run.', 400);
      }
    }
    await verifyRemote(input, run);
    await git(['switch', '-c', 'main', '--track', 'origin/main']);
    if ((await git(['rev-parse', 'HEAD'])).trim() !== input.sha || (await git(['branch', '--show-current'])).trim() !== 'main'
      || (await git(['remote', 'get-url', '--all', 'origin'])).trim() !== remote) throw new GithubCloneError('Could not verify the completed main checkout.');
    await fs.unlink(join(directory, '.git', pending));
    return name;
  } catch (cause) {
    if (allocated) throw new GithubCloneError(`Checkout did not finish. The new ${name} folder is retained for inspection; retry will not overwrite it. ${cause instanceof GithubCloneError ? cause.message : 'Check Git, gh authentication and repository access.'}`, cause instanceof GithubCloneError ? cause.status : 500, { cause });
    if (cause instanceof GithubCloneError) throw cause;
    throw new GithubCloneError('Could not prepare checkout. Check DATASET_ROOT, GitHub authentication and repository access.', 500, { cause });
  } finally { busy.delete(directory); }
}
