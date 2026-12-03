import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test, type TestContext } from 'node:test';
import { createDataset, TEMPLATE_REMOTE, TEMPLATE_REVISION } from '../src/lib/server/dataset-create.ts';
import { command, type Command } from '../src/lib/server/portal-checkout.ts';
import { discoverDatasets } from '../src/lib/server/discovery.ts';

async function fixture(t: TestContext, unsafe?: 'link' | 'large') {
  const base = await fs.realpath(await fs.mkdtemp(join(tmpdir(), 'steward-create-')));
  t.after(() => fs.rm(base, { recursive: true, force: true }));
  const root = join(base, 'datasets');
  const home = join(base, 'home');
  const template = join(base, 'template');
  for (const directory of [root, home, template]) await fs.mkdir(directory);
  const git = (...args: string[]) => execFileSync('git', ['-c', 'core.hooksPath=/dev/null', '-c', 'user.name=Test', '-c', 'user.email=test@example.invalid', ...args], { cwd: template, encoding: 'utf8' }).trim();
  git('init', '--template=', '-b', 'main');
  await fs.mkdir(join(template, 'scripts'));
  for (const [path, text] of Object.entries({
    'datapackage.json': '{"name":"example","version":"9.0.0","created":"2000-01-01T00:00:00Z","contributors":[{"title":"Example"}]}',
    'input.csv': 'example\n1\n', 'CHANGELOG.md': 'Inherited history', '.release-please-manifest.json': '{".":"9.0.0"}',
    'README.md': '# Template', '.gitignore': 'node_modules/\n.env\n', 'package.json': '{"private":true}',
    'scripts/never-run.ts': 'throw new Error("Template scripts must not run");',
  })) await fs.writeFile(join(template, path), text);
  if (unsafe === 'link') await fs.symlink('input.csv', join(template, 'linked.csv'));
  if (unsafe === 'large') await fs.writeFile(join(template, 'large.txt'), 'x'.repeat(1024 * 1024 + 1));
  git('add', '.'); git('commit', '-m', 'Synthetic template');
  const revision = git('rev-parse', 'HEAD');
  await fs.writeFile(join(template, 'README.md'), 'Uncommitted template change');
  let fetches = 0;
  const run: Command = async (program, args, cwd) => {
    assert.equal(program, 'git', 'creation must not execute dataset scripts or package managers');
    if (args.includes('fetch')) fetches++;
    return command(program, args.map((arg) => arg === TEMPLATE_REMOTE ? template : arg.replaceAll(TEMPLATE_REVISION, revision)), cwd);
  };
  return { root, home, template, run, fetches: () => fetches };
}

test('creates a fresh local dataset from the pinned committed template and reuses its cache', async (t) => {
  const f = await fixture(t);
  assert.equal(await createDataset(f.root, 'ds-example', f.run, f.home), 'ds-example');
  const directory = join(f.root, 'ds-example');
  assert.deepEqual(JSON.parse(await fs.readFile(join(directory, 'datapackage.json'), 'utf8')), {
    $schema: 'https://datapackage.org/profiles/2.0/datapackage.json', name: 'ds-example', version: '0.0.0',
    title: '', description: '', keywords: [], resources: [],
  });
  assert.equal(await fs.readFile(join(directory, 'README.md'), 'utf8'), '# Template');
  assert.equal(await fs.readFile(join(directory, 'scripts/never-run.ts'), 'utf8'), 'throw new Error("Template scripts must not run");');
  assert.deepEqual(JSON.parse(await fs.readFile(join(directory, '.release-please-manifest.json'), 'utf8')), {});
  for (const name of ['input.csv', 'CHANGELOG.md', 'node_modules']) await assert.rejects(fs.access(join(directory, name)));
  const git = (...args: string[]) => execFileSync('git', args, { cwd: directory, encoding: 'utf8', stdio: 'pipe' }).trim();
  assert.equal(git('branch', '--show-current'), 'main');
  assert.equal(git('remote'), '');
  assert.equal(git('tag'), '');
  assert.throws(() => git('rev-parse', '--verify', 'HEAD'));
  assert.match(await fs.readFile(join(directory, '.git/penjaga-dataset'), 'utf8'), new RegExp(TEMPLATE_REVISION));
  await createDataset(f.root, 'ds-second', f.run, f.home);
  assert.equal(f.fetches(), 1);
  assert.deepEqual(await discoverDatasets(f.root), ['ds-example', 'ds-second']);
  assert.equal(await fs.readFile(join(f.template, 'README.md'), 'utf8'), 'Uncommitted template change');
});

test('refuses invalid names and existing targets before setting up the template', async (t) => {
  const f = await fixture(t);
  for (const name of ['', 'example', 'ds-', 'ds-../escape', '../ds-escape', 'ds-Upper', 'ds-a/b', 'ds-a\\b', 'ds-a\n', null, 'ds-' + 'a'.repeat(100)]) {
    await assert.rejects(createDataset(f.root, name, f.run, f.home), /Use a lowercase ds-/);
  }
  await fs.mkdir(join(f.root, 'ds-existing'));
  await fs.writeFile(join(f.root, 'ds-existing/keep.txt'), 'keep');
  await fs.symlink(f.template, join(f.root, 'ds-link'));
  for (const name of ['ds-existing', 'ds-link']) await assert.rejects(createDataset(f.root, name, f.run, f.home), /already exists/);
  assert.equal(f.fetches(), 0);
  assert.equal(await fs.readFile(join(f.root, 'ds-existing/keep.txt'), 'utf8'), 'keep');
});

test('refuses unowned or linked caches without changing their contents', async (t) => {
  const f = await fixture(t);
  const parent = join(f.home, '.cache/penjaga');
  await fs.mkdir(parent, { recursive: true });
  const cache = join(parent, 'tpl-dataset');
  await fs.mkdir(cache);
  await fs.writeFile(join(cache, 'keep.txt'), 'keep');
  await assert.rejects(createDataset(f.root, 'ds-new', f.run, f.home), /template cache/i);
  assert.equal(await fs.readFile(join(cache, 'keep.txt'), 'utf8'), 'keep');
  await fs.rename(cache, join(parent, 'unowned'));
  await fs.symlink(f.template, cache);
  await assert.rejects(createDataset(f.root, 'ds-new', f.run, f.home), /template cache/i);
  assert.equal(f.fetches(), 0);
  assert.deepEqual(await fs.readdir(f.root), []);
});

test('rejects linked template entries before creating a dataset directory', async (t) => {
  const f = await fixture(t, 'link');
  await assert.rejects(createDataset(f.root, 'ds-new', f.run, f.home), /regular files/);
  assert.deepEqual(await fs.readdir(f.root), []);
});

test('bounds template file sizes before creating a dataset', async (t) => {
  const f = await fixture(t, 'large');
  await assert.rejects(createDataset(f.root, 'ds-new', f.run, f.home), /1 MiB file or 8 MiB total limit/);
  assert.deepEqual(await fs.readdir(f.root), []);
});

test('keeps failed new files for inspection without overwriting them on retry', async (t) => {
  const f = await fixture(t);
  const failing: Command = async (program, args, cwd) => {
    if (args.includes('init') && !args.includes('--bare')) throw new Error('Synthetic Git init failure');
    return f.run(program, args, cwd);
  };
  await assert.rejects(createDataset(f.root, 'ds-new', failing, f.home), /folder is retained/);
  const descriptor = await fs.readFile(join(f.root, 'ds-new/datapackage.json'), 'utf8');
  await assert.rejects(createDataset(f.root, 'ds-new', f.run, f.home), /already exists/);
  assert.equal(await fs.readFile(join(f.root, 'ds-new/datapackage.json'), 'utf8'), descriptor);
});

test('rejects cache overlap and linked parents before writing outside the dataset root', async (t) => {
  const f = await fixture(t);
  await assert.rejects(createDataset(f.home, 'ds-new', f.run, f.home), /cache must be outside/);
  await fs.symlink(f.template, join(f.home, '.cache'));
  await assert.rejects(createDataset(f.root, 'ds-new', f.run, f.home), /cache cannot use linked/);
  assert.equal(f.fetches(), 0);
  assert.deepEqual(await fs.readdir(f.root), []);
  await assert.rejects(fs.access(join(f.template, 'penjaga')));
});

test('template network failures are actionable and retry without adopting other directories', async (t) => {
  const f = await fixture(t);
  const failing: Command = async (program, args, cwd) => {
    if (args.includes('fetch')) throw new Error('Synthetic network failure');
    return f.run(program, args, cwd);
  };
  await assert.rejects(createDataset(f.root, 'ds-new', failing, f.home), /template.*network|network.*template/i);
  assert.deepEqual(await fs.readdir(f.root), []);
  await createDataset(f.root, 'ds-new', f.run, f.home);
  assert.deepEqual(await discoverDatasets(f.root), ['ds-new']);
});
