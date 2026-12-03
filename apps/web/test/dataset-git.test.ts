import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test, type TestContext } from 'node:test';
import { commitDataset, datasetBranch, inspectDatasetPublish } from '../src/lib/server/dataset-git.ts';
import { command, type Command } from '../src/lib/server/portal-checkout.ts';
import { TEMPLATE_REMOTE, TEMPLATE_REVISION } from '../src/lib/server/dataset-create.ts';
import { generatedComment } from '../src/lib/server/readme-generation.ts';
import { metadata } from './fixtures/portal.ts';

type Pull = { state: 'OPEN' | 'MERGED' | 'CLOSED'; url: string; headRefName: string; headRefOid: string; baseRefName: string; mergeCommit?: { oid: string } };
async function fixture(t: TestContext, fresh = false) {
  const root = await fs.realpath(await fs.mkdtemp(join(tmpdir(), 'steward-dataset-git-')));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  const datasets = join(root, 'datasets');
  const directory = join(datasets, 'ds-example');
  const upstream = join(root, 'upstream.git');
  await fs.mkdir(directory, { recursive: true });
  const git = (args: string[], cwd = directory) => command('git', ['-c', 'core.hooksPath=/dev/null', ...args], cwd);
  await git(['init', '--bare', '--initial-branch=main', upstream], root);
  await git(['init', '--template=', '-b', 'main']);
  await git(['config', 'user.name', 'Fixture']);
  await git(['config', 'user.email', 'fixture@example.invalid']);
  await git(['config', 'commit.gpgsign', 'false']);
  const text = JSON.stringify(metadata, null, 2) + '\n';
  await fs.writeFile(join(directory, 'datapackage.json'), text);
  await fs.writeFile(join(directory, 'README.md'), generatedComment + '\nInitial README\n');
  await fs.writeFile(join(directory, '.gitignore'), 'ignored.txt\n');
  await fs.writeFile(join(directory, 'data.txt'), 'synthetic original');
  await fs.writeFile(join(directory, 'remove.txt'), 'synthetic removed file');
  if (fresh) {
    await fs.writeFile(join(directory, '.git/penjaga-dataset'), JSON.stringify({ template: TEMPLATE_REMOTE, revision: TEMPLATE_REVISION }));
  } else {
    await git(['add', '.']); await git(['commit', '-m', 'Initial']);
    await git(['remote', 'add', 'origin', upstream]); await git(['push', 'origin', 'main']);
    await git(['switch', '-c', 'refactor/metadata']); await git(['push', '-u', 'origin', 'refactor/metadata']);
    await git(['remote', 'set-url', 'origin', 'https://github.com/example/ds-example.git']);
  }
  const state = { exists: !fresh, repository: 'example/ds-example', private: true, defaultBranch: 'main', created: 0, failPush: false, failPR: false, prs: [] as Pull[] };
  const run: Command = async (program, args, cwd) => {
    if (program === 'gh') {
      const flag = (name: string) => args[args.indexOf(name) + 1];
      if (args[0] === 'api') {
        const endpoint = args[1];
        if (endpoint === 'user') return JSON.stringify({ login: 'example' });
        if (endpoint === 'user/repos' || /^orgs\/[a-z0-9-]+\/repos$/i.test(endpoint)) {
          if (state.exists) throw new Error('Synthetic repository already exists');
          assert.ok(args.includes('private=true'));
          state.created++; state.exists = true;
          state.repository = `${endpoint === 'user/repos' ? 'example' : endpoint.split('/')[1]}/ds-example`;
        } else assert.equal(endpoint, `repos/${state.repository}`);
        assert.ok(state.exists);
        return JSON.stringify({ id: 42, full_name: state.repository, private: state.private, default_branch: state.defaultBranch });
      }
      assert.equal(args[0], 'pr');
      if (args[1] === 'list') {
        const pulls = state.prs.filter((pr) => pr.headRefName === flag('--head'));
        for (const pr of pulls.filter((pr) => pr.state === 'OPEN')) pr.headRefOid = (await git(['rev-parse', `refs/heads/${pr.headRefName}`], upstream)).trim();
        return JSON.stringify(pulls.map((pr) => ({ ...pr, isCrossRepository: false })));
      }
      assert.equal(args[1], 'create');
      if (state.failPR) throw new Error('Synthetic PR failure');
      const url = `https://github.com/${state.repository}/pull/${state.prs.length + 1}`;
      state.prs.push({ state: 'OPEN', url, headRefName: flag('--head'), baseRefName: flag('--base'), headRefOid: (await git(['rev-parse', `refs/heads/${flag('--head')}`], upstream)).trim() });
      return url + '\n';
    }
    assert.equal(program, 'git');
    if (state.failPush && args.includes('push')) throw new Error('Synthetic push failure');
    return command(program, args.some((arg) => ['ls-remote', 'push', 'fetch'].includes(arg))
      ? ['-c', `url.${upstream}.insteadOf=https://github.com/${state.repository}.git`, ...args] : args, cwd);
  };
  const updated = JSON.stringify({ ...metadata, title: 'Updated' }, null, 2) + '\n';
  return { root, datasets, directory, upstream, git, run, updated, state };
}
type Fixture = Awaited<ReturnType<typeof fixture>>;
async function publish(f: Fixture, patch: Partial<Parameters<typeof commitDataset>[2]> = {}) {
  const preview = await inspectDatasetPublish(f.datasets, 'ds-example', f.run);
  return commitDataset(f.datasets, 'ds-example', { text: f.updated, message: 'chore(dataset): update example',
    branch: preview.sourceBranch, targetBranch: preview.branch, private: preview.private,
    destination: preview.kind === 'create' ? `${preview.owner}/ds-example` : preview.repository,
    ...(preview.kind === 'create' ? { owner: preview.owner } : {}), ...patch }, f.run);
}

test('publishes all tracked changes and nonignored new files through a PR, keeping passive status metadata-only', async (t) => {
  const f = await fixture(t);
  await fs.writeFile(join(f.directory, 'datapackage.json'), f.updated);
  await fs.writeFile(join(f.directory, 'README.md'), 'Handwritten README is also part of whole-repository publishing.');
  await fs.writeFile(join(f.directory, 'data.txt'), 'synthetic data edit');
  await f.git(['add', 'data.txt']);
  await fs.writeFile(join(f.directory, '.gitignore'), 'ignored.txt\ndata.txt\n');
  await fs.unlink(join(f.directory, 'remove.txt'));
  await fs.writeFile(join(f.directory, 'new.csv'), 'x\n1\n');
  await fs.writeFile(join(f.directory, 'ignored.txt'), 'synthetic ignored content');
  assert.deepEqual(await datasetBranch(f.datasets, 'ds-example', f.run), { status: 'ready', branch: 'refactor/metadata', changes: ['datapackage.json'], ahead: 0 });
  const preview = await inspectDatasetPublish(f.datasets, 'ds-example', f.run);
  assert.deepEqual(preview.changes.sort(), ['.gitignore', 'README.md', 'data.txt', 'datapackage.json', 'new.csv', 'remove.txt']);
  const result = await publish(f);
  assert.equal(result.status, 'pr');
  assert.equal(result.url, 'https://github.com/example/ds-example/pull/1');
  assert.match(await f.git(['show', 'HEAD:data.txt']), /synthetic data edit/);
  assert.match(await f.git(['show', 'HEAD:README.md']), /Handwritten/);
  assert.doesNotMatch(await f.git(['ls-tree', '--name-only', 'HEAD']), /ignored.txt|remove.txt/);
  assert.equal((await f.git(['status', '--porcelain'])).trim(), '');
});

test('deduplicates staged deletion/untracked paths and handles an empty result after staging', async (t) => {
  const f = await fixture(t);
  await f.git(['rm', '--cached', 'data.txt']);
  const preview = await inspectDatasetPublish(f.datasets, 'ds-example', f.run);
  assert.deepEqual(preview.changes, ['data.txt']);
  const head = await f.git(['rev-parse', 'HEAD']);
  const result = await publish(f, { text: await fs.readFile(join(f.directory, 'datapackage.json'), 'utf8') });
  assert.equal(result.status, 'unchanged');
  assert.equal(await f.git(['rev-parse', 'HEAD']), head);
  assert.equal(f.state.prs.length, 0);
});

test('automatically branches from main and publishes an already committed resource change', async (t) => {
  const f = await fixture(t);
  await f.git(['switch', 'main']);
  await fs.writeFile(join(f.directory, 'data.txt'), 'synthetic committed change');
  await f.git(['add', 'data.txt']); await f.git(['commit', '-m', 'Local dataset work']);
  await fs.writeFile(join(f.directory, 'datapackage.json'), f.updated);
  const base = await f.git(['rev-parse', 'refs/heads/main'], f.upstream);
  const result = await publish(f);
  assert.equal(result.status, 'pr'); assert.match(result.branch, /^feat\/dataset-/);
  assert.equal(await f.git(['rev-parse', 'refs/heads/main'], f.upstream), base);
  assert.match(await f.git(['show', `${result.branch}:data.txt`]), /committed change/);
  assert.equal(f.state.created, 0);
});

test('uses the actual default PR base without pushing a local main branch directly', async (t) => {
  const f = await fixture(t);
  const head = (await f.git(['rev-parse', 'HEAD'])).trim();
  const baseName = `feat/dataset-${head.slice(0, 8)}`;
  await f.git(['update-ref', `refs/heads/${baseName}`, head], f.upstream);
  await f.git(['symbolic-ref', 'HEAD', `refs/heads/${baseName}`], f.upstream);
  f.state.defaultBranch = baseName;
  await f.git(['switch', 'main']);
  await fs.writeFile(join(f.directory, 'datapackage.json'), f.updated);
  const result = await publish(f);
  assert.match(result.branch, /^feat\/dataset-/);
  assert.equal(f.state.prs[0].baseRefName, baseName);
  assert.notEqual(result.branch, baseName);
  assert.equal((await f.git(['rev-parse', 'refs/heads/main'], f.upstream)).trim(), head);
});

test('push/PR failures retain commits and retry updates one PR without duplicate commits', async (t) => {
  const f = await fixture(t);
  await fs.writeFile(join(f.directory, 'datapackage.json'), f.updated);
  f.state.failPush = true;
  await assert.rejects(publish(f), /committed locally.*retry/i);
  const head = await f.git(['rev-parse', 'HEAD']);
  f.state.failPush = false; f.state.failPR = true;
  await assert.rejects(publish(f), /retry/i);
  f.state.failPR = false;
  assert.equal((await publish(f)).status, 'pr');
  assert.equal(await f.git(['rev-parse', 'HEAD']), head);
  await publish(f);
  assert.equal(f.state.prs.length, 1);
  assert.equal(await f.git(['rev-parse', 'HEAD']), head);
});

test('starts another app-managed branch after the previous PR was squash-merged', async (t) => {
  const f = await fixture(t);
  await f.git(['switch', 'main']);
  await fs.writeFile(join(f.directory, 'datapackage.json'), f.updated);
  const first = await publish(f);
  await f.git(['switch', 'main']); await f.git(['merge', '--squash', first.branch]);
  await f.git(['commit', '-m', 'Squash the published PR']);
  await f.git(['push', f.upstream, 'main']); await f.git(['switch', first.branch]);
  f.state.prs[0].state = 'MERGED';
  f.state.prs[0].mergeCommit = { oid: (await f.git(['rev-parse', 'main'])).trim() };
  await fs.writeFile(join(f.directory, 'next.csv'), 'synthetic\n2\n');
  const second = await publish(f);
  assert.equal(second.status, 'pr'); assert.notEqual(second.branch, first.branch);
  assert.equal(f.state.prs.length, 2);
});

test('refuses unsafe messages, unsaved metadata, stale confirmation and mismatched remotes before committing', async (t) => {
  const f = await fixture(t);
  await assert.rejects(publish(f, { message: '' }), /message/i);
  await assert.rejects(publish(f, { message: 'bad\u0000message' }), /message/i);
  await assert.rejects(publish(f), /Save.*first/i);
  await fs.writeFile(join(f.directory, 'datapackage.json'), f.updated);
  await assert.rejects(publish(f, { branch: 'stale/branch' }), /branch changed/i);
  await assert.rejects(publish(f, { destination: 'other/ds-example' }), /confirmation|destination/i);
  await f.git(['remote', 'set-url', '--push', 'origin', 'https://github.com/example/different.git']);
  await assert.rejects(publish(f), /same.*GitHub repository/i);
});

test('rejects clean filters before running them and never runs dataset hooks', async (t) => {
  const f = await fixture(t);
  await fs.mkdir(join(f.directory, '.git/hooks'), { recursive: true });
  const marker = join(f.directory, 'hook-ran');
  await fs.writeFile(join(f.directory, '.git/hooks/pre-commit'), `#!/bin/sh\ntouch ${marker}\nexit 1\n`, { mode: 0o755 });
  await fs.writeFile(join(f.directory, '.gitattributes'), 'data.txt filter=unsafe\n');
  await assert.rejects(inspectDatasetPublish(f.datasets, 'ds-example', f.run), /filter/i);
  await fs.unlink(join(f.directory, '.gitattributes'));
  await fs.writeFile(join(f.directory, 'datapackage.json'), f.updated);
  await publish(f);
  await assert.rejects(fs.stat(marker), { code: 'ENOENT' });
});

test('checks remote-tree filters before checking out a prepared PR branch', async (t) => {
  const f = await fixture(t);
  const other = join(f.root, 'other');
  await f.git(['clone', '--branch', 'main', f.upstream, other], f.root);
  await f.git(['config', 'user.name', 'Other fixture'], other);
  await f.git(['config', 'user.email', 'other@example.invalid'], other);
  await fs.writeFile(join(other, '.gitattributes'), 'remote.txt filter=unsafe\n');
  await fs.writeFile(join(other, 'remote.txt'), 'synthetic remote content');
  await f.git(['add', '.'], other); await f.git(['commit', '-m', 'Remote attributes'], other);
  await f.git(['push', 'origin', 'main'], other);
  await f.git(['switch', 'main']);
  const marker = join(f.root, 'filter-ran');
  await f.git(['config', 'filter.unsafe.smudge', `touch ${marker}; cat`]);
  await fs.writeFile(join(f.directory, 'datapackage.json'), f.updated);
  await assert.rejects(publish(f), /filter/i);
  await assert.rejects(fs.stat(marker), { code: 'ENOENT' });
  assert.equal((await f.git(['branch', '--show-current'])).trim(), 'main');
});

test('refuses visibility changes and remote feature advancement before committing', async (t) => {
  const f = await fixture(t);
  await fs.writeFile(join(f.directory, 'datapackage.json'), f.updated);
  const head = await f.git(['rev-parse', 'HEAD']);
  f.state.private = false;
  await assert.rejects(publish(f, { private: true }), /visibility changed/i);
  f.state.private = true;
  const other = join(f.root, 'other');
  await f.git(['clone', '--branch', 'refactor/metadata', f.upstream, other], f.root);
  await f.git(['config', 'user.name', 'Other fixture'], other);
  await f.git(['config', 'user.email', 'other@example.invalid'], other);
  await fs.writeFile(join(other, 'data.txt'), 'synthetic remote advancement');
  await f.git(['commit', '-am', 'Remote work'], other);
  await f.git(['push', 'origin', 'refactor/metadata'], other);
  await assert.rejects(publish(f), /remote branch.*changed|remote branch.*newer/i);
  assert.equal(await f.git(['rev-parse', 'HEAD']), head);
});

test('creates a chosen owner private repository and pushes main, then uses a PR on later publication', async (t) => {
  const f = await fixture(t, true);
  await fs.writeFile(join(f.directory, 'datapackage.json'), f.updated);
  const initial = await publish(f, { owner: 'example-org', destination: 'example-org/ds-example' });
  assert.equal(initial.status, 'pushed'); assert.equal(initial.branch, 'main');
  assert.equal(f.state.created, 1);
  assert.equal((await f.git(['branch', '--show-current'])).trim(), 'main');
  assert.equal((await f.git(['remote', 'get-url', 'origin'])).trim(), 'https://github.com/example-org/ds-example.git');
  await fs.writeFile(join(f.directory, 'next.csv'), 'synthetic\n2\n');
  const later = await publish(f);
  assert.equal(later.status, 'pr'); assert.match(later.branch, /^feat\/dataset-/);
  assert.equal(f.state.created, 1);
});

test('verifies effective origin URLs after bootstrap before uploading any files', async (t) => {
  const f = await fixture(t, true);
  await fs.writeFile(join(f.directory, 'datapackage.json'), f.updated);
  const run = f.run;
  f.run = async (program, args, cwd) => {
    if (program === 'git' && args.includes('get-url') && args.includes('--push')) return 'https://untrusted.invalid/ds-example.git\n';
    return run(program, args, cwd);
  };
  await assert.rejects(publish(f), /origin|destination/i);
  assert.equal((await f.git(['for-each-ref', '--format=%(refname)', 'refs/heads'], f.upstream)).trim(), '');
});

test('reuses a verified newly created repository when adding origin initially fails', async (t) => {
  const f = await fixture(t, true);
  await fs.writeFile(join(f.directory, 'datapackage.json'), f.updated);
  const run = f.run;
  f.run = async (program, args, cwd) => {
    if (program === 'git' && args.includes('remote') && args.includes('add')) throw new Error('Synthetic origin setup failure');
    return run(program, args, cwd);
  };
  await assert.rejects(publish(f), /retained for retry/i);
  f.run = run;
  assert.equal((await publish(f)).status, 'pushed');
  assert.equal(f.state.created, 1);
});

test('first-push retries reuse the created private repository and commit', async (t) => {
  const f = await fixture(t, true);
  await fs.writeFile(join(f.directory, 'datapackage.json'), f.updated);
  f.state.failPush = true;
  await assert.rejects(publish(f), /committed locally.*retry/i);
  const commit = await f.git(['rev-parse', 'HEAD']);
  f.state.failPush = false;
  assert.equal((await publish(f)).status, 'pushed');
  assert.equal(f.state.created, 1); assert.equal(await f.git(['rev-parse', 'HEAD']), commit);
});
