import { constants } from 'node:fs';
import fs from 'node:fs/promises';
import { join } from 'node:path';
import { isDeepStrictEqual } from 'node:util';
import { validateMetadata } from '@penjaga/validator';
import policy from '@penjaga/validator/policy' with { type: 'json' };
import type { DatasetBranch, DatasetCommitResult, DatasetPublishInput, DatasetPublishPreview } from '../dataset-git.ts';
import { readMetadataObject } from '../metadata-json.ts';
import { readDatasetSnapshot, DatasetTextError } from './dataset-text.ts';
import { command, type Command, portalGit, PortalError } from './portal-checkout.ts';
import { generatedComment, legacyGeneratedComment } from './readme-generation.ts';
import { TEMPLATE_REMOTE, TEMPLATE_REVISION } from './dataset-create.ts';

export class DatasetGitError extends Error {}
const busy = new Set<string>();
const shaPattern = /^[a-f0-9]{40}$/;
const ownerPattern = /^[A-Za-z0-9](?:[A-Za-z0-9-]{0,37}[A-Za-z0-9])?$/;
const gitAt = (run: Command, directory: string) => (args: string[]) => portalGit(run, directory, ['-c', 'commit.gpgsign=false', ...args]);

async function branchAt(directory: string, run: Command): Promise<string> {
  const git = gitAt(run, directory);
  if ((await git(['rev-parse', '--show-toplevel'])).trim() !== directory)
    throw new DatasetGitError('The dataset must be its own Git repository.');
  const branch = (await git(['branch', '--show-current'])).trim();
  if (!branch) throw new DatasetGitError('Detached HEAD is not supported. Your files and commits are retained.');
  return branch;
}

export async function datasetBranch(root: string | undefined, name: string, run: Command = command): Promise<DatasetBranch> {
  try {
    const snapshot = await readDatasetSnapshot(root, name, 'datapackage.json');
    const branch = await branchAt(snapshot.directory, run);
    const git = gitAt(run, snapshot.directory);
    const paths = ['datapackage.json'];
    try {
      const readme = await readDatasetSnapshot(root, name, 'README.md');
      if (readme.text.startsWith(generatedComment) || readme.text.startsWith(legacyGeneratedComment)) paths.push('README.md');
    } catch (cause) { if (!(cause instanceof DatasetTextError) || cause.status !== 404) throw cause; }
    await checkFilters(paths, git);
    const dirty = (await git(['--no-optional-locks', 'status', '--porcelain', '-z', '--no-renames', '--untracked-files=all', '--', ...paths])).split('\0').filter(Boolean).map((line) => line.slice(3));
    const upstream = (await git(['for-each-ref', '--format=%(upstream)', `refs/heads/${branch}`])).trim();
    const ahead = upstream ? Number((await git(['rev-list', '--count', `${upstream}..HEAD`])).trim()) : null;
    if (ahead !== null && (!Number.isSafeInteger(ahead) || ahead < 0)) throw new DatasetGitError('Could not read the number of unpushed commits.');
    return { status: 'ready', branch, changes: paths.filter((path) => dirty.includes(path)), ahead };
  } catch (cause) {
    console.error('Dataset branch inspection unavailable.', cause instanceof DatasetGitError ? cause.message : 'Git repository unavailable.');
    return { status: 'unavailable', message: cause instanceof DatasetGitError ? cause.message : 'Git branch unavailable for this dataset.' };
  }
}

async function checkFilters(paths: string[], git: (args: string[]) => Promise<string>, source?: string) {
  for (let start = 0; start < paths.length; start += 100) {
    const attributes = (await git(['check-attr', ...(source ? [`--source=${source}`] : []), '-z', 'filter', '--', ...paths.slice(start, start + 100)])).split('\0');
    for (let index = 2; index < attributes.length; index += 3) {
      if (!['unspecified', 'unset'].includes(attributes[index])) throw new DatasetGitError('Git clean filters are not supported; no dataset filter scripts were run.');
    }
  }
}

async function checkCheckout(source: string, git: (args: string[]) => Promise<string>) {
  const paths = (await git(['ls-tree', '-r', '--name-only', '-z', source])).split('\0').filter(Boolean);
  if (paths.length > 10000) throw new DatasetGitError('Publish supports at most 10,000 repository files.');
  await checkFilters(paths, git);
  await checkFilters(paths, git, source);
}

function pullURL(repo: string, value: string) {
  const prefix = `https://github.com/${repo}/pull/`;
  return value.toLowerCase().startsWith(prefix.toLowerCase()) && /^[1-9][0-9]*$/.test(value.slice(prefix.length));
}

async function githubRepository(run: Command, directory: string, repo: string) {
  const info: unknown = JSON.parse(await run('gh', ['api', `repos/${repo}`], directory));
  if (!info || typeof info !== 'object' || !('full_name' in info) || typeof info.full_name !== 'string' || info.full_name.toLowerCase() !== repo.toLowerCase()
    || !('private' in info) || typeof info.private !== 'boolean' || !('id' in info) || !Number.isSafeInteger(info.id) || Number(info.id) <= 0
    || !('default_branch' in info) || typeof info.default_branch !== 'string') throw new DatasetGitError('Could not verify the GitHub repository identity.');
  return { id: Number(info.id), private: info.private, defaultBranch: info.default_branch };
}

function repository(remote: string): string {
  const match = /^(?:https:\/\/github\.com\/|git@github\.com:)([A-Za-z0-9-]+\/ds-[A-Za-z0-9._-]+?)(?:\.git)?$/.exec(remote.trim());
  if (!match) throw new DatasetGitError('Use credential-free origin fetch/push URLs for the same dataset GitHub repository.');
  return match[1].toLowerCase();
}

async function originRepository(git: (args: string[]) => Promise<string>) {
  const repo = repository(await git(['remote', 'get-url', '--all', 'origin']));
  if (repository(await git(['remote', 'get-url', '--push', '--all', 'origin'])) !== repo)
    throw new DatasetGitError('Origin fetch and push must name the same dataset GitHub repository.');
  return repo;
}

/** Read only app-owned Git markers, never linked or unbounded files. */
async function marker(directory: string, name: string): Promise<Record<string, unknown> | undefined> {
  let file;
  try { file = await fs.open(join(directory, '.git', name), constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK); }
  catch (cause) {
    if (cause instanceof Error && 'code' in cause && ['ENOENT', 'ENOTDIR'].includes(String(cause.code))) return undefined;
    throw cause;
  }
  try {
    const stat = await file.stat();
    if (!stat.isFile() || stat.nlink !== 1 || stat.size > 1024) throw new DatasetGitError('Invalid local publication marker. Inspect the repository before retrying.');
    const bytes = Buffer.alloc(1025);
    const { bytesRead } = await file.read(bytes, 0, bytes.length, 0);
    if (bytesRead > 1024) throw new DatasetGitError('Publication marker exceeds its size limit.');
    return readMetadataObject(bytes.subarray(0, bytesRead).toString('utf8'));
  } finally { await file.close(); }
}

async function pulls(run: Command, directory: string, repo: string, branch: string, base: string) {
  const data: unknown = JSON.parse(await run('gh', ['pr', 'list', '--repo', repo, '--head', branch, '--state', 'all', '--limit', '20',
    '--json', 'state,url,headRefName,headRefOid,baseRefName,isCrossRepository,mergeCommit'], directory));
  if (!Array.isArray(data)) throw new DatasetGitError('Could not verify existing pull requests.');
  return data.filter((value): value is { state: string; url: string; headRefOid: string; mergeCommit?: { oid: string } } => {
    if (!value || typeof value !== 'object' || value.headRefName !== branch || value.baseRefName !== base || value.isCrossRepository !== false) return false;
    if (!['OPEN', 'CLOSED', 'MERGED'].includes(value.state) || typeof value.headRefOid !== 'string' || !shaPattern.test(value.headRefOid)
      || typeof value.url !== 'string' || !pullURL(repo, value.url))
      throw new DatasetGitError('GitHub returned an unrecognized pull request.');
    if (value.state === 'MERGED' && (!value.mergeCommit || typeof value.mergeCommit.oid !== 'string' || !shaPattern.test(value.mergeCommit.oid)))
      throw new DatasetGitError('Could not verify the merged PR commit.');
    return true;
  });
}

async function publication(root: string | undefined, name: string, run: Command) {
  const saved = await readDatasetSnapshot(root, name, 'datapackage.json');
  const directory = saved.directory;
  const gitDirectory = join(directory, '.git');
  if (!(await fs.lstat(gitDirectory)).isDirectory() || await fs.realpath(gitDirectory) !== gitDirectory)
    throw new DatasetGitError('Publishing requires the dataset to own its .git directory, not a linked Git directory or worktree.');
  const git = gitAt(run, directory);
  const sourceBranch = await branchAt(directory, run);
  const head = (await git(['for-each-ref', '--format=%(objectname)', `refs/heads/${sourceBranch}`])).trim();
  const origin = (await git(['remote'])).trim().split('\n').includes('origin');
  const pending = await marker(directory, 'penjaga-publish');
  if (pending && (typeof pending.repository !== 'string' || !Number.isSafeInteger(pending.id) || Number(pending.id) <= 0))
    throw new DatasetGitError('Invalid private repository creation record. Inspect GitHub before retrying.');
  let repo = '';
  if (origin) repo = await originRepository(git);
  else if (pending) repo = repository(`https://github.com/${pending.repository}.git`);
  else {
    const created = await marker(directory, 'penjaga-dataset');
    if (created?.template !== TEMPLATE_REMOTE || created.revision !== TEMPLATE_REVISION || !/^ds-[a-z0-9]+(?:-[a-z0-9]+)*$/.test(name))
      throw new DatasetGitError('Connect an existing dataset GitHub origin, or create a new local dataset through Steward.');
  }
  const paths = [...new Set((await git(['ls-files', '-z', '--cached', '--others', '--exclude-standard'])).split('\0').filter(Boolean))];
  if (paths.length > 10000) throw new DatasetGitError('Publish supports at most 10,000 repository files.');
  if (!paths.includes('datapackage.json')) throw new DatasetGitError('datapackage.json is ignored. Include it before publishing.');
  await checkFilters(paths, git);
  const changes = [...new Set((await git(['--no-optional-locks', 'status', '--porcelain', '-z', '--no-renames', '--untracked-files=all'])).split('\0').filter(Boolean).map((line) => line.slice(3)))];
  let owner: string;
  let privateRepo = true;
  let base = '';
  let baseBranch = 'main';
  let id = 0;
  let mergeCommit = '';
  if (repo) {
    const info = await githubRepository(run, directory, repo);
    id = info.id; privateRepo = info.private; baseBranch = info.defaultBranch;
    if (pending && (pending.repository !== repo || pending.id !== id)) throw new DatasetGitError('The created GitHub repository identity changed. Stop and inspect it.');
    await git(['check-ref-format', `refs/heads/${baseBranch}`]);
    const refs = (await git(['ls-remote', '--symref', origin ? 'origin' : `https://github.com/${repo}.git`])).trim().split('\n').filter(Boolean);
    if (!refs.length) {
      if (!pending || !privateRepo) throw new DatasetGitError('An existing empty repository has no PR base, or the created repository is no longer private. Inspect GitHub before retrying.');
    } else {
      if (!refs.includes(`ref: refs/heads/${baseBranch}\tHEAD`)) throw new DatasetGitError('The GitHub default branch changed. Refresh Publish before retrying.');
      base = refs.find((line) => line.endsWith(`\trefs/heads/${baseBranch}`))?.split('\t')[0] ?? '';
      if (!shaPattern.test(base) || !shaPattern.test(head)) throw new DatasetGitError('Could not verify the local and remote default commits.');
      if (sourceBranch !== baseBranch) mergeCommit = (await pulls(run, directory, repo, sourceBranch, baseBranch))
        .find((pr) => pr.state === 'MERGED' && pr.headRefOid === head)?.mergeCommit?.oid ?? '';
    }
    owner = repo.split('/')[0];
  } else {
    const user: unknown = JSON.parse(await run('gh', ['api', 'user'], directory));
    if (!user || typeof user !== 'object' || !('login' in user) || typeof user.login !== 'string' || !ownerPattern.test(user.login)) throw new DatasetGitError('Could not identify the authenticated GitHub account.');
    owner = user.login;
    repo = `${owner}/${name}`;
  }
  const kind = base ? 'pr' : 'create';
  let branch = sourceBranch;
  if (kind === 'create') branch = 'main';
  else if (['main', 'master', baseBranch].includes(sourceBranch) || mergeCommit) branch = `feat/dataset-${base.slice(0, 8)}`;
  if (kind === 'pr' && branch === baseBranch) branch += '-pr';
  const preview: DatasetPublishPreview = { kind, repository: repo, owner, private: privateRepo, sourceBranch, branch, changes };
  return { preview, directory, git, head, base, baseBranch, origin, pending, id, mergeCommit };
}

export async function inspectDatasetPublish(root: string | undefined, name: string, run: Command = command): Promise<DatasetPublishPreview> {
  try { return (await publication(root, name, run)).preview; }
  catch (cause) {
    if (cause instanceof DatasetGitError || cause instanceof DatasetTextError) throw cause;
    throw new DatasetGitError('Could not inspect publication. Check local Git, gh authentication and repository access, then retry.', { cause });
  }
}

/** Explicit whole-repository publication: first private main push, otherwise a PR. */
export async function commitDataset(root: string | undefined, name: string, input: DatasetPublishInput, run: Command = command): Promise<DatasetCommitResult> {
  if (typeof input.message !== 'string') throw new DatasetGitError('Supply a commit message.');
  const message = input.message.replace(/\r\n?/g, '\n').trim();
  if (!message || message.length > 200 || Array.from(message).some((character) => {
    const code = character.charCodeAt(0); return (code < 32 && code !== 9 && code !== 10) || code === 127;
  })) throw new DatasetGitError('Commit message must be nonblank, at most 200 characters, and contain no unsafe control characters.');
  const data = readMetadataObject(input.text);
  if (validateMetadata(data, policy).length) throw new DatasetGitError('Resolve metadata checks before publishing.');
  const saved = await readDatasetSnapshot(root, name, 'datapackage.json');
  if (!isDeepStrictEqual(data, readMetadataObject(saved.text))) throw new DatasetGitError('Save your metadata changes first, then choose Publish to GitHub.');
  if (busy.has(saved.directory)) throw new DatasetGitError('A publication is already running for this dataset.');
  busy.add(saved.directory);
  let commit: string | undefined;
  try {
    const ctx = await publication(root, name, run);
    const { preview, git, directory } = ctx;
    if (input.branch !== preview.sourceBranch) throw new DatasetGitError('The dataset branch changed. Refresh the publication confirmation.');
    if (input.private !== preview.private) throw new DatasetGitError('Repository visibility changed. Refresh the publication confirmation.');
    let repoId = ctx.id;
    const owner = input.owner ?? preview.owner;
    if (!ownerPattern.test(owner)) throw new DatasetGitError('Supply a GitHub username or organization as the owner.');
    const destination = preview.kind === 'create' ? `${owner}/${name}`.toLowerCase() : preview.repository;
    if (input.destination.toLowerCase() !== destination || input.targetBranch !== preview.branch)
      throw new DatasetGitError('The publication destination or branch changed. Refresh the confirmation.');
    await git(['var', 'GIT_AUTHOR_IDENT']); await git(['var', 'GIT_COMMITTER_IDENT']);
    if (preview.kind === 'create') {
      if (ctx.pending && ctx.pending.repository !== destination) throw new DatasetGitError('Retry the original owner for this unfinished private repository publication.');
      if (!ctx.pending) {
        const endpoint = owner.toLowerCase() === preview.owner.toLowerCase() ? 'user/repos' : `orgs/${owner}/repos`;
        const created: unknown = JSON.parse(await run('gh', ['api', endpoint, '--method', 'POST', '-f', `name=${name}`, '-F', 'private=true', '-F', 'auto_init=false'], directory));
        if (!created || typeof created !== 'object' || !('full_name' in created) || typeof created.full_name !== 'string' || created.full_name.toLowerCase() !== destination
          || !('id' in created) || !Number.isSafeInteger(created.id) || Number(created.id) <= 0 || !('private' in created) || created.private !== true)
          throw new DatasetGitError('Private repository creation could not be verified. Inspect GitHub before retrying.');
        repoId = Number(created.id);
        await fs.writeFile(join(directory, '.git', 'penjaga-publish'), JSON.stringify({ repository: destination, id: repoId }), { flag: 'wx', mode: 0o600 });
      }
      if (!ctx.origin) await git(['remote', 'add', 'origin', `https://github.com/${destination}.git`]);
      if (await originRepository(git) !== destination) throw new DatasetGitError('Origin destination changed. Inspect Git configuration before retrying.');
      if ((await git(['ls-remote', 'origin'])).trim()) throw new DatasetGitError('The new repository gained remote commits. Refresh Publish; do not overwrite them.');
      if (preview.sourceBranch !== 'main') await git(['branch', '-m', 'main']);
    } else {
      await git(['fetch', '--no-tags', '--no-recurse-submodules', 'origin', `refs/heads/${ctx.baseBranch}:refs/remotes/origin/${ctx.baseBranch}`]);
      if ((await git(['rev-parse', `refs/remotes/origin/${ctx.baseBranch}`])).trim() !== ctx.base) throw new DatasetGitError('The remote default branch advanced. Refresh Publish before retrying.');
      if (ctx.mergeCommit) {
        try { await git(['merge-base', '--is-ancestor', ctx.mergeCommit, ctx.base]); }
        catch (cause) { throw new DatasetGitError('The remote default no longer contains the merged PR. Reconcile its history before retrying; local work is retained.', { cause }); }
      }
      const localOnly = (await git(['rev-list', '--max-count=1', `${ctx.base}..HEAD`])).trim();
      if (!preview.changes.length && !localOnly) return { status: 'unchanged', branch: preview.sourceBranch, commit: ctx.head, message: 'No local changes to publish.' };
      const baseOnly = (await git(['rev-list', '--max-count=1', `HEAD..${ctx.base}`])).trim();
      if (localOnly && baseOnly && !ctx.mergeCommit) throw new DatasetGitError('Local and remote history diverged. Reconcile it in Git before retrying; your work is retained.');
      if (preview.branch !== preview.sourceBranch) {
        const existing = (await git(['for-each-ref', '--format=%(objectname)', `refs/heads/${preview.branch}`])).trim();
        const start = ctx.mergeCommit || !localOnly ? ctx.base : 'HEAD';
        await checkCheckout(existing || start, git);
        if (existing) await git(['switch', preview.branch]);
        else await git(['switch', '-c', preview.branch, start]);
      } else if (baseOnly && !localOnly) {
        await checkCheckout(ctx.base, git);
        await git(['merge', '--ff-only', ctx.base]);
      }
      try { await git(['merge-base', '--is-ancestor', ctx.base, 'HEAD']); }
      catch (cause) { throw new DatasetGitError('The prepared branch needs history reconciliation. Your work is retained; nothing was force-pushed.', { cause }); }
      const remote = (await git(['ls-remote', 'origin', `refs/heads/${preview.branch}`])).trim().split('\t')[0];
      if (remote) {
        try { await git(['cat-file', '-e', `${remote}^{commit}`]); }
        catch (cause) { throw new DatasetGitError('The remote branch changed. Reconcile it in Git before retrying; nothing was force-pushed.', { cause }); }
        if ((await git(['rev-list', '--max-count=1', `HEAD..${remote}`])).trim()) throw new DatasetGitError('The remote branch has newer commits. Reconcile it before retrying.');
      }
    }
    const prepared = await readDatasetSnapshot(root, name, 'datapackage.json');
    if (!isDeepStrictEqual(data, readMetadataObject(prepared.text))) throw new DatasetGitError('Metadata changed during branch setup. Reload Metadata and review it before publishing.');
    // Reinspect attributes on the chosen branch before Git can hash file contents.
    const paths = [...new Set((await git(['ls-files', '-z', '--cached', '--others', '--exclude-standard'])).split('\0').filter(Boolean))];
    if (paths.length > 10000) throw new DatasetGitError('Publish supports at most 10,000 repository files.');
    await checkFilters(paths, git);
    if ((await git(['--no-optional-locks', 'status', '--porcelain', '--no-renames', '--untracked-files=all'])).trim()) {
      await git(['add', '-A', '--', '.']);
      if ((await git(['diff', '--cached', '--name-only', '--no-ext-diff', '--no-textconv', '--no-renames', '-z'])).trim())
        await git(['commit', '--message', message]);
    }
    commit = (await git(['rev-parse', 'HEAD'])).trim();
    if (!shaPattern.test(commit)) throw new DatasetGitError('Could not identify the publication commit. Inspect Git before retrying.');
    if (preview.kind === 'pr' && !(await git(['rev-list', '--max-count=1', `${ctx.base}..HEAD`])).trim())
      return { status: 'unchanged', branch: preview.branch, commit, message: 'No local changes to publish.' };
    if (await originRepository(git) !== destination) throw new DatasetGitError('Origin destination changed. The local commit is retained; inspect Git configuration before retrying.');
    const verified = await githubRepository(run, directory, destination);
    if (verified.id !== repoId || verified.private !== input.private || (preview.kind === 'pr' && (verified.defaultBranch !== ctx.baseBranch || verified.defaultBranch === preview.branch)))
      throw new DatasetGitError('GitHub identity, visibility or default branch changed. The local commit is retained; refresh the confirmation.');
    await git(['push', '--set-upstream', 'origin', `HEAD:refs/heads/${preview.branch}`]);
    if (preview.kind === 'create') return { status: 'pushed', branch: 'main', commit, url: `https://github.com/${destination}`, message: 'Created the private repository and published main. Later publication will use a PR.' };
    const open = (await pulls(run, directory, destination, preview.branch, ctx.baseBranch)).find((pr) => pr.state === 'OPEN');
    const url = open?.url ?? (await run('gh', ['pr', 'create', '--repo', destination, '--head', preview.branch, '--base', ctx.baseBranch,
      '--title', message.split('\n')[0], '--body', 'Dataset changes published from Penjaga. No release or portal submission is created.'], directory)).trim();
    if (!pullURL(destination, url)) throw new DatasetGitError('The PR link could not be verified. Retry to find the existing PR.');
    return { status: 'pr', branch: preview.branch, commit, url, message: open ? 'Updated the existing dataset PR.' : 'Opened a dataset PR for review.' };
  } catch (cause) {
    if (cause instanceof DatasetGitError) throw cause;
    if (commit) throw new DatasetGitError(`Changes are committed locally (${commit.slice(0, 8)}), but publication is incomplete. Check GitHub access and retry; the commit and any existing PR will be reused.`, { cause });
    const stage = cause instanceof PortalError ? cause.message.split('.')[0] : 'Git/GitHub operation failed';
    throw new DatasetGitError(`Could not publish (${stage}). Check Git identity, gh authentication, owner permissions and repository-name availability. Files, commits and any created private repository are retained for retry.`, { cause });
  } finally { busy.delete(saved.directory); }
}
