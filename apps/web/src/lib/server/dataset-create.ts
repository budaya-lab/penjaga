import { constants } from 'node:fs';
import fs from 'node:fs/promises';
import { homedir } from 'node:os';
import { dirname, isAbsolute, join, relative, sep } from 'node:path';
import { configuredRoot } from './discovery.ts';
import { command, portalGit, type Command } from './portal-checkout.ts';

export const TEMPLATE_REMOTE = 'https://github.com/budaya-lab/tpl-dataset.git';
export const TEMPLATE_REVISION = '4f501bf934322edf16593fb85732d5e368432a2c';
export class DatasetCreateError extends Error {
  readonly status: 400 | 409 | 500;
  constructor(message: string, status: 400 | 409 | 500 = 500, options?: ErrorOptions) {
    super(message, options);
    this.status = status;
  }
}
let creating = false;

async function exists(path: string) {
  try { await fs.lstat(path); return true; }
  catch (cause) {
    if (cause instanceof Error && 'code' in cause && cause.code === 'ENOENT') return false;
    throw cause;
  }
}

function within(parent: string, path: string) {
  const child = relative(parent, path);
  return child === '' || (!isAbsolute(child) && child !== '..' && !child.startsWith(`..${sep}`));
}

/** One fixed, app-owned bare cache; never check out or execute template code. */
async function templateFiles(root: string, run: Command, home: string) {
  home = await fs.realpath(home);
  const cache = join(home, '.cache', 'penjaga', 'tpl-dataset');
  if (within(root, cache) || within(cache, root)) throw new DatasetCreateError('The template cache must be outside DATASET_ROOT.');
  for (const path of [join(home, '.cache'), join(home, '.cache', 'penjaga')]) {
    await fs.mkdir(path, { recursive: true, mode: 0o700 });
    if (await fs.realpath(path) !== path) throw new DatasetCreateError('The template cache cannot use linked directories.');
  }
  const markerPath = join(cache, 'penjaga-template.json');
  let ready = false;
  if (!(await exists(cache))) {
    await fs.mkdir(cache, { mode: 0o700 });
    await fs.writeFile(markerPath, JSON.stringify({ source: TEMPLATE_REMOTE, revision: TEMPLATE_REVISION, ready }), { flag: 'wx', mode: 0o600 });
  } else {
    try {
      if (!(await fs.lstat(cache)).isDirectory() || await fs.realpath(cache) !== cache) throw new Error('Linked cache');
      const file = await fs.open(markerPath, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
      let text: string;
      try {
        const stat = await file.stat();
        if (!stat.isFile() || stat.nlink !== 1 || stat.size > 1024) throw new Error('Invalid marker');
        const bytes = Buffer.alloc(1025);
        const { bytesRead } = await file.read(bytes, 0, bytes.length, 0);
        if (bytesRead > 1024) throw new Error('Oversized marker');
        text = bytes.subarray(0, bytesRead).toString('utf8');
      } finally { await file.close(); }
      const marker: unknown = JSON.parse(text);
      if (!marker || typeof marker !== 'object' || !('source' in marker) || marker.source !== TEMPLATE_REMOTE
        || !('revision' in marker) || marker.revision !== TEMPLATE_REVISION || !('ready' in marker) || typeof marker.ready !== 'boolean') throw new Error('Unexpected marker');
      ready = marker.ready;
    } catch (cause) {
      throw new DatasetCreateError('The template cache is unmarked, linked or incompatible. Move it aside locally and retry; Steward will not reset it.', 500, { cause });
    }
  }
  const git = (args: string[]) => portalGit(run, cache, args);
  if (!ready) {
    try {
      await git(['init', '--bare', '--template=']);
      await git(['fetch', '--depth=1', '--no-tags', '--', TEMPLATE_REMOTE, TEMPLATE_REVISION]);
      await fs.writeFile(markerPath, JSON.stringify({ source: TEMPLATE_REMOTE, revision: TEMPLATE_REVISION, ready: true }), { mode: 0o600 });
    } catch (cause) {
      throw new DatasetCreateError('Could not prepare the dataset template. Check Git and network access, then retry. The app-owned cache is retained.', 500, { cause });
    }
  }
  const tree = (await git(['ls-tree', '-r', '-l', '-z', TEMPLATE_REVISION])).split('\0').filter(Boolean);
  if (!tree.length || tree.length > 200) throw new DatasetCreateError('The template must contain between 1 and 200 files.');
  let total = 0;
  const files: { path: string; text: string; mode: number }[] = [];
  for (const entry of tree) {
    const match = /^(100644|100755) blob ([a-f0-9]{40}) +(\d+)\t(.+)$/.exec(entry);
    if (!match) throw new DatasetCreateError('The template must contain regular files only, not links or submodules.');
    const [, mode, sha, length, path] = match;
    const size = Number(length);
    total += size;
    if (size > 1024 * 1024 || total > 8 * 1024 * 1024) throw new DatasetCreateError('The template exceeds its 1 MiB file or 8 MiB total limit.');
    const segments = path.split('/');
    if (segments.length > 10 || path.includes('\\') || Array.from(path).some((character) => character.charCodeAt(0) < 32 || character.charCodeAt(0) === 127)
      || segments.some((part) => !part || ['.', '..', '.git'].includes(part.toLowerCase()))) throw new DatasetCreateError('The template contains an unsafe file path.');
    if (['input.csv', 'CHANGELOG.md', 'datapackage.json', '.release-please-manifest.json'].includes(path)) continue;
    const text = await git(['cat-file', 'blob', sha]);
    if (Buffer.byteLength(text) !== size || text.includes('\uFFFD')) throw new DatasetCreateError('The template contains an unsupported non-UTF-8 file.');
    files.push({ path, text, mode: mode === '100755' ? 0o700 : 0o600 });
  }
  for (const required of ['README.md', '.gitignore', 'package.json']) {
    if (!files.some((file) => file.path === required)) throw new DatasetCreateError(`The template is missing ${required}.`);
  }
  return files;
}

/** Create only a new immediate child. Failures retain new files for local inspection. */
export async function createDataset(root: string | undefined, name: unknown, run: Command = command, home = homedir()): Promise<string> {
  if (typeof name !== 'string' || name.length > 100 || !/^ds-[a-z0-9]+(?:-[a-z0-9]+)*$/.test(name))
    throw new DatasetCreateError('Use a lowercase ds- name with letters, numbers and single hyphens, up to 100 characters.', 400);
  if (creating) throw new DatasetCreateError('Another dataset is being created. Wait and retry.', 409);
  creating = true;
  let allocated = false;
  try {
    const parent = await fs.realpath(configuredRoot(root));
    const directory = join(parent, name);
    if (await exists(directory)) throw new DatasetCreateError('That dataset name already exists. Choose another name.', 409);
    const files = await templateFiles(parent, run, home);
    try { await fs.mkdir(directory, { mode: 0o700 }); }
    catch (cause) {
      if (cause instanceof Error && 'code' in cause && cause.code === 'EEXIST') throw new DatasetCreateError('That dataset name already exists. Choose another name.', 409, { cause });
      throw cause;
    }
    allocated = true;
    for (const file of files) {
      const path = join(directory, file.path);
      await fs.mkdir(dirname(path), { recursive: true, mode: 0o700 });
      await fs.writeFile(path, file.text, { flag: 'wx', mode: file.mode });
    }
    const descriptor = { $schema: 'https://datapackage.org/profiles/2.0/datapackage.json', name, version: '0.0.0',
      title: '', description: '', keywords: [], resources: [] };
    await fs.writeFile(join(directory, '.release-please-manifest.json'), '{}\n', { flag: 'wx', mode: 0o600 });
    await fs.writeFile(join(directory, 'datapackage.json'), JSON.stringify(descriptor, null, 2) + '\n', { flag: 'wx', mode: 0o600 });
    await portalGit(run, directory, ['init', '--template=', '-b', 'main']);
    await fs.writeFile(join(directory, '.git', 'penjaga-dataset'), JSON.stringify({ template: TEMPLATE_REMOTE, revision: TEMPLATE_REVISION }) + '\n', { flag: 'wx', mode: 0o600 });
    return name;
  } catch (cause) {
    if (allocated) throw new DatasetCreateError(`Creation did not finish. The new ${name} folder is retained; inspect it locally before retrying.`, 500, { cause });
    if (cause instanceof DatasetCreateError) throw cause;
    throw new DatasetCreateError('Could not create the dataset. Check DATASET_ROOT and template cache access, then retry.', 500, { cause });
  } finally { creating = false; }
}
