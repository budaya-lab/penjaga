import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test, type TestContext } from 'node:test';
import type { GithubCloneInput } from '../src/lib/github-datasets.ts';
import { cloneGithubDataset, GithubCloneError } from '../src/lib/server/github-clone.ts';
import { command, type Command } from '../src/lib/server/portal-checkout.ts';

type TreeEntry = { mode: string; type: string; sha: string; path: string; size?: number };

async function fixture(t: TestContext, options: { filter?: string; submodule?: boolean } = {}) {
  const base = await fs.realpath(await fs.mkdtemp(join(tmpdir(), 'steward-github-clone-')));
  t.after(() => fs.rm(base, { recursive: true, force: true }));
  const root = join(base, 'datasets');
  const source = join(base, 'source');
  await fs.mkdir(root); await fs.mkdir(source);
  const git = (...args: string[]) => execFileSync('git', ['-c', 'core.hooksPath=/dev/null', '-c', 'user.name=Test', '-c', 'user.email=test@example.invalid', ...args], { cwd: source, encoding: 'utf8' }).trim();
  git('init', '--template=', '-b', 'main');
  await fs.writeFile(join(source, 'old-resource.txt'), 'History must not be downloaded');
  git('add', '.'); git('commit', '-m', 'Old state');
  const old = git('rev-parse', 'HEAD');
  await fs.unlink(join(source, 'old-resource.txt'));
  await fs.mkdir(join(source, 'data'));
  await fs.writeFile(join(source, 'data', 'binary.dat'), Buffer.from([0, 128, 255, 13, 10]));
  await fs.writeFile(join(source, 'README.md'), '# Synthetic dataset\n');
  await fs.writeFile(join(source, 'datapackage.json'), '{"name":"ds-sample"}\n');
  await fs.writeFile(join(source, 'script.sh'), '#!/bin/sh\ntouch should-not-run\n', { mode: 0o755 });
  if (options.filter) await fs.writeFile(join(source, '.gitattributes'), `*.dat filter=${options.filter}\n`);
  git('add', '-A');
  if (options.submodule) git('update-index', '--add', '--cacheinfo', `160000,${old},external`);
  git('commit', '-m', 'Selected main');
  const sha = git('rev-parse', 'HEAD');
  const treeSha = git('rev-parse', 'HEAD^{tree}');
  const tree: TreeEntry[] = execFileSync('git', ['ls-tree', '-r', '-t', '-l', '-z', sha], { cwd: source, encoding: 'utf8' }).split('\0').filter(Boolean).map((row) => {
    const match = /^(\d{6}) (blob|tree|commit) ([a-f0-9]{40})\s+(\d+|-)\t(.+)$/u.exec(row)!;
    return { mode: match[1], type: match[2], sha: match[3], path: match[5], ...(match[2] === 'blob' ? { size: Number(match[4]) } : {}) };
  });
  const input: GithubCloneInput = { repository: 'example/ds-sample', id: 123, private: true, sha };
  const calls: { program: string; args: string[] }[] = [];
  const state = { main: sha, id: input.id, private: true, truncated: false, failFetch: false, failCheckout: false, fakeTree: tree, tamper: false };
  const hookMarker = join(base, 'hook-ran');
  const filterMarker = join(base, 'filter-ran');
  const run: Command = async (program, args, cwd) => {
    calls.push({ program, args });
    if (program === 'gh') {
      const endpoint = args[1];
      if (endpoint === 'repos/example/ds-sample') return JSON.stringify({ id: state.id, full_name: input.repository, private: state.private, default_branch: 'other' });
      if (endpoint.endsWith('/git/ref/heads/main')) return JSON.stringify({ ref: 'refs/heads/main', object: { type: 'commit', sha: state.main } });
      if (endpoint.includes('/git/commits/')) return JSON.stringify({ sha, tree: { sha: treeSha } });
      if (endpoint.includes('/git/trees/')) return JSON.stringify({ sha: treeSha, truncated: state.truncated, tree: state.fakeTree });
      throw new Error('Unexpected GitHub request');
    }
    if (args.includes('fetch')) {
      if (state.failFetch) throw new Error('Synthetic network failure with secret output');
      const index = args.indexOf('origin');
      const replaced = [...args];
      replaced[index] = `file://${source}`;
      return command(program, replaced, cwd);
    }
    if (args.includes('switch') && state.failCheckout) throw new Error('Synthetic interrupted checkout');
    if (args.includes('ls-tree') && state.tamper) return '';
    const result = await command(program, args, cwd);
    if (args.includes('init')) {
      if (options.filter) {
        await command('git', ['config', `filter.${options.filter}.smudge`, `touch '${filterMarker}'; cat`], cwd);
      }
      await fs.writeFile(join(cwd!, '.git', 'hooks', 'post-checkout'), `#!/bin/sh\ntouch '${hookMarker}'\n`, { mode: 0o755 }).catch(async (cause: unknown) => {
        if (!(cause instanceof Error) || !('code' in cause) || cause.code !== 'ENOENT') throw cause;
        await fs.mkdir(join(cwd!, '.git', 'hooks'));
        await fs.writeFile(join(cwd!, '.git', 'hooks', 'post-checkout'), `#!/bin/sh\ntouch '${hookMarker}'\n`, { mode: 0o755 });
      });
    }
    return result;
  };
  return { root, source, git, sha, old, tree, input, calls, state, run, hookMarker, filterMarker, destination: join(root, 'ds-sample') };
}

test('clones the confirmed main snapshot with binary/executable files, no history, hooks, scripts or submodule downloads', async (t) => {
  const f = await fixture(t, { submodule: true });
  assert.equal(await cloneGithubDataset(f.root, f.input, f.run), 'ds-sample');
  const localGit = (...args: string[]) => execFileSync('git', args, { cwd: f.destination, encoding: 'utf8' }).trim();
  assert.equal(localGit('branch', '--show-current'), 'main');
  assert.equal(localGit('rev-parse', 'HEAD'), f.sha);
  assert.equal(localGit('rev-parse', '--abbrev-ref', '@{upstream}'), 'origin/main');
  assert.equal(localGit('rev-list', '--count', 'HEAD'), '1');
  assert.equal(localGit('status', '--porcelain'), '');
  assert.equal(localGit('remote', 'get-url', 'origin'), 'https://github.com/example/ds-sample.git');
  assert.deepEqual(await fs.readFile(join(f.destination, 'data', 'binary.dat')), Buffer.from([0, 128, 255, 13, 10]));
  assert.ok((await fs.stat(join(f.destination, 'script.sh'))).mode & 0o100);
  for (const path of [f.hookMarker, join(f.destination, 'should-not-run'), join(f.destination, '.git', 'penjaga-clone-pending'), join(f.destination, 'old-resource.txt')]) {
    await assert.rejects(fs.lstat(path), { code: 'ENOENT' });
  }
  assert.equal(f.calls.some(({ args }) => args.includes('push') || args.includes('commit') || args.includes('submodule')), false);
});

test('rejects malformed input and existing directories or links without contacting GitHub', async (t) => {
  const f = await fixture(t);
  for (const repository of ['example/../outside', 'example/ds-UPPER', 'example/ds-a--b', `example/ds-${'a'.repeat(100)}`]) {
    await assert.rejects(cloneGithubDataset(f.root, { ...f.input, repository }, f.run), { status: 400 });
  }
  await fs.mkdir(f.destination);
  await assert.rejects(cloneGithubDataset(f.root, f.input, f.run), { status: 409 });
  await fs.rmdir(f.destination); await fs.symlink(f.source, f.destination);
  await assert.rejects(cloneGithubDataset(f.root, f.input, f.run), { status: 409 });
  assert.deepEqual(f.calls, []);
});

test('refuses changed main, provider identity and visibility before allocating output', async (t) => {
  const f = await fixture(t);
  for (const change of ['main', 'id', 'private'] as const) {
    f.state.main = f.sha; f.state.id = f.input.id; f.state.private = f.input.private;
    if (change === 'main') f.state.main = 'a'.repeat(40);
    if (change === 'id') f.state.id++;
    if (change === 'private') f.state.private = false;
    await assert.rejects(cloneGithubDataset(f.root, f.input, f.run), { status: 409 });
    await assert.rejects(fs.lstat(f.destination), { code: 'ENOENT' });
  }
});

test('refuses revoked access safely before allocating output', async (t) => {
  const f = await fixture(t);
  await assert.rejects(cloneGithubDataset(f.root, f.input, async () => { throw new Error('token secret'); }), (cause: unknown) => {
    assert.ok(cause instanceof GithubCloneError);
    assert.doesNotMatch(cause.message, /token secret/);
    return true;
  });
  await assert.rejects(fs.lstat(f.destination), { code: 'ENOENT' });
});

test('refuses unsafe paths, symbolic links and checkout size/depth/count limits before download', async (t) => {
  const f = await fixture(t);
  const blob = f.tree.find((entry) => entry.type === 'blob')!;
  const cases: TreeEntry[][] = [
    [{ ...blob, path: '../outside' }], [{ ...blob, path: '.git/config' }], [{ ...blob, path: 'x\\y' }],
    [{ ...blob, path: `${'x/'.repeat(10)}deep` }], [{ ...blob, path: 'a'.repeat(1025) }],
    [{ ...blob, mode: '120000' }], [{ ...blob, size: 16 * 1024 * 1024 + 1 }],
    Array.from({ length: 5 }, (_, index) => ({ ...blob, path: `large-${index}`, size: 16 * 1024 * 1024 })),
    Array.from({ length: 10001 }, (_, index) => ({ ...blob, path: `entry-${index}` })),
    [{ ...blob, path: 'A.txt' }, { ...blob, path: 'a.txt' }],
  ];
  for (const tree of cases) {
    f.state.fakeTree = tree;
    await assert.rejects(cloneGithubDataset(f.root, f.input, f.run), { status: 400 });
    await assert.rejects(fs.lstat(f.destination), { code: 'ENOENT' });
  }
  f.state.fakeTree = f.tree; f.state.truncated = true;
  await assert.rejects(cloneGithubDataset(f.root, f.input, f.run), { status: 400 });
  assert.equal(f.calls.some(({ args }) => args.includes('fetch')), false);
});

test('refuses executable and LFS checkout filters without running checkout', async (t) => {
  for (const filter of ['evil', 'lfs', 'unset', 'unspecified']) {
    await t.test(filter, async (t) => {
      const f = await fixture(t, { filter });
      await assert.rejects(cloneGithubDataset(f.root, f.input, f.run), /filters/);
      assert.equal(f.calls.some(({ args }) => args.includes('switch')), false);
      await fs.access(join(f.destination, '.git', 'penjaga-clone-pending'));
      await assert.rejects(fs.lstat(f.hookMarker), { code: 'ENOENT' });
      await assert.rejects(fs.lstat(f.filterMarker), { code: 'ENOENT' });
    });
  }
});

test('retains incomplete network/checkout output and refuses to overwrite it on retry', async (t) => {
  for (const failure of ['failFetch', 'failCheckout', 'tamper'] as const) {
    await t.test(failure, async (t) => {
      const f = await fixture(t);
      f.state[failure] = true;
      await assert.rejects(cloneGithubDataset(f.root, f.input, f.run), /retained for inspection/);
      await fs.access(join(f.destination, '.git', 'penjaga-clone-pending'));
      const count = f.calls.length;
      await assert.rejects(cloneGithubDataset(f.root, f.input, f.run), { status: 409 });
      assert.equal(f.calls.length, count);
    });
  }
});

test('serializes concurrent checkout attempts for the same destination', async (t) => {
  const f = await fixture(t);
  const results = await Promise.allSettled([
    cloneGithubDataset(f.root, f.input, f.run),
    cloneGithubDataset(f.root, f.input, f.run),
  ]);
  assert.deepEqual(results.filter((result) => result.status === 'fulfilled').map((result) => result.value), ['ds-sample']);
  const rejected = results.find((result) => result.status === 'rejected');
  assert.ok(rejected?.status === 'rejected' && rejected.reason instanceof GithubCloneError);
  assert.equal(rejected.reason.status, 409);
});

test('detects main advancing after download and leaves the snapshot unmaterialized', async (t) => {
  const f = await fixture(t);
  const run: Command = async (program, args, cwd) => {
    const output = await f.run(program, args, cwd);
    if (args.includes('fetch')) f.state.main = 'a'.repeat(40);
    return output;
  };
  await assert.rejects(cloneGithubDataset(f.root, f.input, run), { status: 409 });
  await assert.rejects(fs.lstat(join(f.destination, 'README.md')), { code: 'ENOENT' });
});
