import fs from 'node:fs/promises';
import { join } from 'node:path';
import { validateMetadata } from '@penjaga/validator';
import policy from '@penjaga/validator/policy' with { type: 'json' };
import type { GithubDataset, GithubDatasetDetail, GithubDatasetList, GithubRepository } from '../github-datasets.ts';
import { metadataObject, MetadataDraftError, readMetadataObject } from '../metadata-json.ts';
import { MAX_DATASET_TEXT_BYTES } from '../dataset-text-limits.ts';
import { command, portalGit, type Command } from './portal-checkout.ts';
import { renderReadme } from './readme.ts';

// Each page examines 20 repositories per owned/public/private stream, before ds-* filtering.
// gh's controlled command adapter additionally caps each call at 120 seconds / 20 MiB.
const PAGE_SIZE = 20;
const MAX_ROOT_ENTRIES = 2_000;
const MAX_LOCAL_ENTRIES = 1_000;
const MAX_LOCAL_REPOSITORIES = 100;
const MAX_API_BYTES = 8 * 1024 * 1024;
const ownerPattern = /^[A-Za-z0-9](?:[A-Za-z0-9-]{0,37}[A-Za-z0-9])?$/;
const namePattern = /^ds-[A-Za-z0-9._-]+$/;
const shaPattern = /^[a-f0-9]{40}$/;
const localIncomplete = 'Some local repositories could not be identified or the local scan limit was reached. Local matches may be incomplete.';

export class GithubBrowseError extends Error {
  readonly status: number;
  constructor(status: number, message: string) {
    super(message);
    this.status = status;
  }
}

function httpResponse(output: string) {
  const match = /^HTTP\/[\d.]+\s+(\d{3})[^\n]*\r?\n/.exec(output);
  if (!match) return { status: 200, headers: '', body: output };
  const boundary = /\r?\n\r?\n/.exec(output);
  if (!boundary) throw new GithubBrowseError(502, 'GitHub returned an invalid response. Refresh and retry.');
  return { status: Number(match[1]), headers: output.slice(0, boundary.index), body: output.slice(boundary.index + boundary[0].length) };
}

function requestError(cause: unknown): GithubBrowseError {
  if (cause instanceof GithubBrowseError) return cause;
  let status = 0;
  let headers = '';
  let code = '';
  // command deliberately wraps raw errors. Inspect only structured status/cause data,
  // never display stderr, error.message, API messages, URLs or command arguments.
  for (let depth = 0; depth < 4 && metadataObject(cause); depth++, cause = cause.cause) {
    const response = metadataObject(cause.response) ? cause.response : cause;
    if (typeof response.status === 'number') status = response.status;
    else if (typeof response.statusCode === 'number') status = response.statusCode;
    if (metadataObject(response.headers)) {
      for (const [key, value] of Object.entries(response.headers)) {
        if (/^(x-ratelimit-remaining|retry-after)$/i.test(key) && (typeof value === 'string' || typeof value === 'number')) headers += `\n${key}: ${value}`;
      }
    }
    if (typeof cause.stdout === 'string' && cause.stdout.length <= MAX_API_BYTES && /^HTTP\//.test(cause.stdout)) {
      try {
        const parsed = httpResponse(cause.stdout);
        status = parsed.status;
        headers += `\n${parsed.headers}`;
      } catch { /* An incomplete HTTP failure still becomes a safe generic error. */ }
    }
    if (typeof cause.code === 'string') code = cause.code;
  }
  if (status === 429 || (status === 403 && /(?:x-ratelimit-remaining:\s*0(?:\s|$)|retry-after:)/i.test(headers))) {
    return new GithubBrowseError(429, 'GitHub rate limit reached. Wait before refreshing.');
  }
  if (status === 401) return new GithubBrowseError(401, 'GitHub authentication failed. Check the local gh login.');
  if (status === 403) return new GithubBrowseError(403, 'GitHub denied access. Check repository permissions, token scopes and organization SSO.');
  if (status === 404) return new GithubBrowseError(404, 'The GitHub repository or account is unavailable, or this login does not have permission to access it.');
  if (status === 409) return new GithubBrowseError(409, 'GitHub could not read this repository snapshot. Refresh and retry.');
  if (code === 'ENOENT') return new GithubBrowseError(503, 'GitHub CLI is unavailable. Check the local gh installation and login.');
  return new GithubBrowseError(503, 'GitHub is unavailable or the network request failed. Check the connection and local gh login, then refresh.');
}

async function api(run: Command, endpoint: string): Promise<unknown> {
  let output: string;
  try {
    output = await run('gh', ['api', endpoint, '--hostname', 'github.com', '--method', 'GET', '--include',
      '--header', 'Accept: application/vnd.github+json']);
  } catch (cause) { throw requestError(cause); }
  if (output.length > MAX_API_BYTES || Buffer.byteLength(output) > MAX_API_BYTES) {
    throw new GithubBrowseError(502, 'GitHub response exceeds the bounded preview limit.');
  }
  const response = httpResponse(output);
  if (response.status >= 400) throw requestError({ status: response.status, stdout: output });
  try { return JSON.parse(response.body); }
  catch { throw new GithubBrowseError(502, 'GitHub returned invalid JSON. Refresh and retry.'); }
}

function repositoryInfo(value: unknown, owner: string, name?: string): GithubRepository {
  if (!metadataObject(value) || typeof value.name !== 'string' || value.name.length > 100 || !/^[A-Za-z0-9._-]+$/.test(value.name)
    || typeof value.full_name !== 'string' || value.full_name.toLowerCase() !== `${owner}/${value.name}`.toLowerCase()
    || (name !== undefined && value.name.toLowerCase() !== name.toLowerCase())
    || !Number.isSafeInteger(value.id) || Number(value.id) <= 0 || typeof value.private !== 'boolean' || typeof value.archived !== 'boolean') {
    throw new GithubBrowseError(502, 'Could not verify the owned GitHub repository identity.');
  }
  return { repository: value.full_name, id: Number(value.id), name: value.name, private: value.private, archived: value.archived };
}

interface TreeEntry { path: string; mode: string; type: string; sha: string; size: number }
interface Snapshot { dataset: GithubDataset; text: string | null; readmeEntry?: TreeEntry }
interface LocalRepositories { parent: string | null; matches: Map<string, string[]>; error: string | null }

async function boundedMap<T, U>(values: T[], work: (value: T) => Promise<U>): Promise<U[]> {
  const results: U[] = new Array(values.length);
  let next = 0;
  await Promise.all(Array.from({ length: Math.min(4, values.length) }, async () => {
    while (next < values.length) {
      const index = next++;
      results[index] = await work(values[index]);
    }
  }));
  return results;
}

function regularEntry(entry: TreeEntry) {
  return entry.type === 'blob' && ['100644', '100755'].includes(entry.mode) && shaPattern.test(entry.sha)
    && Number.isSafeInteger(entry.size) && entry.size >= 0;
}

async function blobText(repository: string, entry: TreeEntry, run: Command): Promise<string> {
  if (!regularEntry(entry)) throw new GithubBrowseError(422, `${entry.path} must be a regular Git file, not a link or submodule.`);
  if (entry.size > MAX_DATASET_TEXT_BYTES) throw new GithubBrowseError(422, `${entry.path} exceeds the 5 MiB preview limit.`);
  const file = await api(run, `repos/${repository}/git/blobs/${entry.sha}`);
  if (!metadataObject(file) || file.sha !== entry.sha || file.size !== entry.size || file.encoding !== 'base64' || typeof file.content !== 'string'
    || file.content.length > Math.ceil(MAX_DATASET_TEXT_BYTES / 3) * 4 + 200_000) {
    throw new GithubBrowseError(422, `Could not read bounded ${entry.path} content from this snapshot.`);
  }
  const encoded = file.content.replace(/[\r\n]/g, '');
  if (encoded.length % 4 !== 0 || !/^[A-Za-z0-9+/]*={0,2}$/.test(encoded)) {
    throw new GithubBrowseError(422, `${entry.path} has an unsupported content encoding.`);
  }
  const bytes = Buffer.from(encoded, 'base64');
  if (bytes.length !== entry.size) throw new GithubBrowseError(422, `${entry.path} does not match its snapshot size.`);
  try { return new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(bytes); }
  catch { throw new GithubBrowseError(422, `${entry.path} must contain valid UTF-8 text.`); }
}

async function inspectRepository(repo: GithubRepository, run: Command): Promise<Snapshot> {
  const dataset: GithubDataset = { ...repo, sha: null, status: 'unavailable', title: '', description: '', issues: [], message: '',
    summary: null, localNames: [], localError: null, cloneError: null };
  let readmeEntry: TreeEntry | undefined;
  let text: string | null = null;
  try {
    let ref: unknown;
    try { ref = await api(run, `repos/${repo.repository}/git/ref/heads/main`); }
    catch (cause) {
      if (!(cause instanceof GithubBrowseError) || ![404, 409].includes(cause.status)) throw cause;
      // A missing ref can also conceal lost repository access. Recheck access before
      // calling it missing main; never fall back to the repository's default branch.
      const accessible = await api(run, `repos/${repo.repository}`);
      const verified = repositoryInfo(accessible, repo.repository.split('/')[0], repo.name);
      if (verified.id !== repo.id || verified.private !== repo.private) throw new GithubBrowseError(502, 'GitHub repository identity changed. Refresh the overview.');
      dataset.status = 'no-main';
      dataset.message = 'This repository has no main branch. Other branches are not used.';
      return { dataset, text };
    }
    if (!metadataObject(ref) || ref.ref !== 'refs/heads/main' || !metadataObject(ref.object)
      || ref.object.type !== 'commit' || typeof ref.object.sha !== 'string' || !shaPattern.test(ref.object.sha)) {
      throw new GithubBrowseError(502, 'Could not verify the main branch snapshot.');
    }
    dataset.sha = ref.object.sha;
    const commit = await api(run, `repos/${repo.repository}/git/commits/${dataset.sha}`);
    if (!metadataObject(commit) || commit.sha !== dataset.sha || !metadataObject(commit.tree)
      || typeof commit.tree.sha !== 'string' || !shaPattern.test(commit.tree.sha)) throw new GithubBrowseError(502, 'Could not verify the main commit tree.');
    // Non-recursive: only root names/modes/sizes are inspected. Never read resource or bucket blobs.
    const tree = await api(run, `repos/${repo.repository}/git/trees/${commit.tree.sha}`);
    if (!metadataObject(tree) || tree.sha !== commit.tree.sha || tree.truncated !== false || !Array.isArray(tree.tree)
      || tree.tree.length > MAX_ROOT_ENTRIES) throw new GithubBrowseError(502, 'The root Git tree is incomplete or exceeds the 2,000-entry preview limit.');
    const entries = tree.tree.filter((entry: unknown) => metadataObject(entry) && ['datapackage.json', 'README.md'].includes(String(entry.path))) as TreeEntry[];
    if (new Set(entries.map((entry) => entry.path)).size !== entries.length) throw new GithubBrowseError(502, 'GitHub returned an ambiguous root Git tree.');
    readmeEntry = entries.find((entry) => entry.path === 'README.md');
    const descriptor = entries.find((entry) => entry.path === 'datapackage.json');
    if (!descriptor) {
      dataset.status = 'missing';
      dataset.message = 'No root datapackage.json exists on main.';
      return { dataset, text, readmeEntry };
    }
    try {
      text = await blobText(repo.repository, descriptor, run);
      const metadata = readMetadataObject(text);
      dataset.title = typeof metadata.title === 'string' ? metadata.title : '';
      dataset.description = typeof metadata.description === 'string' ? metadata.description : '';
      const keywords = Array.isArray(metadata.keywords)
        ? metadata.keywords.filter((keyword): keyword is string => typeof keyword === 'string') : [];
      const supplied = (prefix: string) => keywords.filter((keyword) => keyword.startsWith(prefix))
        .map((keyword) => keyword.slice(prefix.length));
      dataset.summary = {
        task: supplied('task:'), project: supplied('project:'), stage: supplied('stage:'),
        creators: Array.isArray(metadata.contributors) ? metadata.contributors.flatMap((entry) =>
          metadataObject(entry) && Array.isArray(entry.roles) && entry.roles.includes('creator')
            && typeof entry.title === 'string' ? [entry.title] : []) : [],
      };
      dataset.issues = validateMetadata(metadata, policy);
      dataset.status = dataset.issues.length ? 'issues' : 'valid';
      dataset.message = dataset.issues.length ? 'Metadata has shared check issues.' : 'Metadata passes shared checks. Resource contents and publication authority were not checked.';
    } catch (cause) {
      if (!(cause instanceof MetadataDraftError) && (!(cause instanceof GithubBrowseError) || cause.status !== 422)) throw cause;
      dataset.status = 'issues';
      dataset.issues = [cause.message];
      dataset.message = 'Metadata could not be admitted for shared checks.';
    }
  } catch (cause) {
    dataset.status = 'unavailable';
    dataset.message = requestError(cause).message;
  }
  return { dataset, text, readmeEntry };
}

function originIdentity(remote: string): string | null {
  const match = /^(?:https:\/\/github\.com\/|git@github\.com:)([A-Za-z0-9-]+\/ds-[A-Za-z0-9._-]+?)(?:\.git)?$/.exec(remote.trim());
  return match ? match[1].toLowerCase() : null;
}

async function localRepositories(root: string | undefined, run: Command): Promise<LocalRepositories> {
  const result: LocalRepositories = { parent: null, matches: new Map(), error: null };
  if (!root?.trim()) {
    result.error = 'Set DATASET_ROOT to an existing parent directory to check local availability and clone destinations.';
    return result;
  }
  let names: string[] = [];
  try {
    const parent = await fs.realpath(root);
    if (!(await fs.stat(parent)).isDirectory()) throw new Error('Not a directory');
    result.parent = parent;
    const directory = await fs.opendir(parent);
    let count = 0;
    // Dir's async iterator closes the handle on both exhaustion and early break.
    for await (const entry of directory) {
      if (++count > MAX_LOCAL_ENTRIES) { result.error = localIncomplete; break; }
      if (!entry.name.startsWith('ds-')) continue;
      if (!entry.isDirectory()) {
        if (entry.isSymbolicLink()) result.error = localIncomplete;
        continue;
      }
      if (names.length >= MAX_LOCAL_REPOSITORIES) { result.error = localIncomplete; break; }
      names.push(entry.name);
    }
  } catch {
    result.parent = null;
    result.error = 'Could not read DATASET_ROOT. Local availability and clone destinations are unknown.';
    return result;
  }
  names = names.sort();
  await boundedMap(names, async (name) => {
    const path = join(result.parent!, name);
    try {
      let gitDirectory;
      try { gitDirectory = await fs.lstat(join(path, '.git')); }
      catch (cause) {
        if (metadataObject(cause) && cause.code === 'ENOENT') return;
        throw cause;
      }
      if (!gitDirectory.isDirectory() || await fs.realpath(path) !== path) throw new Error('Unsafe repository');
      try {
        await fs.lstat(join(path, '.git', 'penjaga-clone-pending'));
        throw new Error('Incomplete clone');
      } catch (cause) {
        if (!metadataObject(cause) || cause.code !== 'ENOENT') throw cause;
      }
      const top = (await portalGit(run, path, ['rev-parse', '--show-toplevel'])).trim();
      if (top !== path) throw new Error('Not its own repository');
      const fetch = originIdentity(await portalGit(run, path, ['remote', 'get-url', '--all', 'origin']));
      const push = originIdentity(await portalGit(run, path, ['remote', 'get-url', '--push', '--all', 'origin']));
      if (!fetch || push !== fetch) throw new Error('Unknown origin');
      const matches = result.matches.get(fetch) ?? [];
      matches.push(name);
      result.matches.set(fetch, matches);
    } catch { result.error = localIncomplete; }
  });
  for (const matches of result.matches.values()) matches.sort();
  return result;
}

async function attachLocal(dataset: GithubDataset, local: LocalRepositories): Promise<string | null> {
  dataset.localNames = local.matches.get(dataset.repository.toLowerCase()) ?? [];
  dataset.localError = local.error;
  if (dataset.name.length > 100 || !/^ds-[a-z0-9]+(?:-[a-z0-9]+)*$/.test(dataset.name)) {
    dataset.cloneError = 'This repository name is not a supported local folder name. Use lowercase ds- names with letters, numbers and single hyphens, up to 100 characters.';
    return null;
  }
  if (!local.parent) {
    dataset.cloneError = 'Set DATASET_ROOT to an existing readable parent directory before cloning.';
    return null;
  }
  const destination = join(local.parent, dataset.name);
  try {
    await fs.lstat(destination);
    dataset.cloneError = 'The destination already exists. Existing folders, files and links are never overwritten.';
  } catch (cause) {
    if (!metadataObject(cause) || cause.code !== 'ENOENT') dataset.cloneError = 'Could not inspect the clone destination. Check local directory permissions.';
  }
  return destination;
}

export async function listGithubDatasets(owner: string, page: number, root: string | undefined, run: Command = command): Promise<GithubDatasetList> {
  if (!ownerPattern.test(owner) || !Number.isInteger(page) || page < 1 || page > 100_000) throw new GithubBrowseError(400, 'Enter a valid GitHub account or organization and page number.');
  const account = await api(run, `users/${owner}`);
  if (!metadataObject(account) || typeof account.login !== 'string' || account.login.toLowerCase() !== owner.toLowerCase()
    || !['Organization', 'User'].includes(String(account.type))) throw new GithubBrowseError(502, 'Could not verify the GitHub account.');
  owner = account.login;
  // Other users need both their public owned page and the login's private
  // collaborator page. Filter the latter by owner before inspecting any content.
  // https://docs.github.com/en/rest/repos/repos
  let endpoints: string[];
  if (account.type === 'Organization') endpoints = [`orgs/${owner}/repos?type=all&`];
  else {
    const viewer = await api(run, 'user');
    if (!metadataObject(viewer) || typeof viewer.login !== 'string') throw new GithubBrowseError(502, 'Could not verify the authenticated GitHub account.');
    endpoints = viewer.login.toLowerCase() === owner.toLowerCase()
      ? ['user/repos?affiliation=owner&visibility=all&']
      : [`users/${owner}/repos?type=owner&`, 'user/repos?affiliation=collaborator&visibility=private&'];
  }
  const pages = await Promise.all(endpoints.map(async (endpoint, index) => {
    const response = await api(run, `${endpoint}sort=full_name&direction=asc&per_page=${PAGE_SIZE}&page=${page}`);
    if (!Array.isArray(response) || response.length > PAGE_SIZE) throw new GithubBrowseError(502, 'GitHub returned an invalid repository page.');
    const owned = index === 1 ? response.filter((repo: unknown) => metadataObject(repo) && typeof repo.full_name === 'string'
      && repo.full_name.split('/')[0].toLowerCase() === owner.toLowerCase()) : response;
    return { hasNext: response.length === PAGE_SIZE, repos: owned.map((repo) => repositoryInfo(repo, owner)).filter((repo) => namePattern.test(repo.name)) };
  }));
  const repos = pages.flatMap((result) => result.repos);
  const [snapshots, local] = await Promise.all([boundedMap(repos, (repo) => inspectRepository(repo, run)),
    repos.length ? localRepositories(root, run) : Promise.resolve<LocalRepositories>({ parent: null, matches: new Map(), error: null })]);
  await Promise.all(snapshots.map(({ dataset }) => attachLocal(dataset, local)));
  return { owner, page, hasNext: pages.some((result) => result.hasNext), datasets: snapshots.map(({ dataset }) => dataset) };
}

export async function readGithubDataset(owner: string, name: string, root: string | undefined, run: Command = command): Promise<GithubDatasetDetail> {
  if (!ownerPattern.test(owner) || !namePattern.test(name) || name.length > 100) throw new GithubBrowseError(400, 'Enter a valid GitHub owner and ds- repository name.');
  const repo = repositoryInfo(await api(run, `repos/${owner}/${name}`), owner, name);
  const [snapshot, local] = await Promise.all([inspectRepository(repo, run), localRepositories(root, run)]);
  const destination = await attachLocal(snapshot.dataset, local);
  let readme: GithubDatasetDetail['readme'] = null;
  let readmeMessage = snapshot.dataset.sha ? 'No root README.md exists at this main snapshot.' : 'README preview requires an accessible main snapshot.';
  if (snapshot.readmeEntry) {
    try {
      readme = renderReadme(await blobText(repo.repository, snapshot.readmeEntry, run));
      readmeMessage = '';
    } catch (cause) { readmeMessage = cause instanceof GithubBrowseError ? cause.message : 'Could not render this README safely.'; }
  }
  return { dataset: snapshot.dataset, text: snapshot.text, readme, readmeMessage, destination };
}
