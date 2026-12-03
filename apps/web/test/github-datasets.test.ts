import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { GithubBrowseError, listGithubDatasets, readGithubDataset } from '../src/lib/server/github-datasets.ts';
import type { Command } from '../src/lib/server/portal-checkout.ts';
import type { ReadmeNode } from '../src/lib/readme.ts';

const sha = 'a'.repeat(40);
const treeSha = 'b'.repeat(40);
const metadataSha = 'c'.repeat(40);
const readmeSha = 'd'.repeat(40);
const metadata = JSON.stringify({ name: 'ds-example', title: 'Supplied title', description: 'Supplied description',
  keywords: ['task:test', 'project:test', 'stage:curated'], resources: [{ name: 'input', title: 'Input', path: 'private.csv' }] });
interface ApiRepository { id: number; full_name: string; name: string; private: boolean; archived: boolean; default_branch: string }
const repository = (name = 'ds-example'): ApiRepository => ({ id: 42, full_name: `example/${name}`, name, private: true, archived: false, default_branch: 'master' });
const failure = (status: number, headers = '') => new Error('secret token: never expose', {
  cause: Object.assign(new Error('private raw command'), { stdout: `HTTP/2.0 ${status} Failed\r\n${headers}\r\n{}\n` }),
});

type Options = {
  repos?: ApiRepository[]; collaboratorRepos?: ApiRepository[]; account?: 'Organization' | 'User'; self?: boolean;
  text?: string; readme?: string; descriptorMode?: string; readmeMode?: string; missing?: boolean;
  noMain?: boolean; revoked?: boolean; fail?: string; status?: number; headers?: string;
  oversized?: boolean; invalidUtf8?: boolean; truncated?: boolean; malformedBlob?: boolean; snapshotSha?: string;
};
function fixture(options: Options = {}) {
  const calls: { program: string; args: string[]; cwd?: string }[] = [];
  const text = options.text ?? metadata;
  const readme = options.readme ?? '# Dataset\n\nRead-only content.';
  const snapshotSha = options.snapshotSha ?? sha;
  const metadataBytes = options.invalidUtf8 ? 1 : Buffer.byteLength(text);
  const run: Command = async (program, args, cwd) => {
    calls.push({ program, args, cwd });
    assert.equal(program, 'gh');
    assert.equal(args[args.indexOf('--hostname') + 1], 'github.com');
    assert.equal(args[args.indexOf('--method') + 1], 'GET');
    assert.ok(!args.includes('--paginate'));
    const path = args[1];
    if (path === options.fail) throw failure(options.status ?? 403, options.headers);
    if (path === 'users/example') return JSON.stringify({ login: 'example', type: options.account ?? 'Organization' });
    if (path === 'user') return JSON.stringify({ login: options.self === false ? 'someone-else' : 'example' });
    if (path.startsWith('user/repos?affiliation=collaborator&')) return JSON.stringify(options.collaboratorRepos ?? []);
    if (/^(?:orgs\/example|users\/example|user)\/repos\?/.test(path)) return JSON.stringify(options.repos ?? [repository()]);
    if (/^repos\/example\/[^/]+$/.test(path)) {
      if (options.revoked) throw failure(404);
      return JSON.stringify({ ...repository(path.split('/')[2]), archived: true });
    }
    if (path.endsWith('/git/ref/heads/main')) {
      if (options.noMain) throw failure(404);
      return JSON.stringify({ ref: 'refs/heads/main', object: { type: 'commit', sha: snapshotSha } });
    }
    if (path.endsWith(`/git/commits/${snapshotSha}`)) return JSON.stringify({ sha: snapshotSha, tree: { sha: treeSha } });
    if (path.endsWith(`/git/trees/${treeSha}`)) return JSON.stringify({ sha: treeSha, truncated: options.truncated ?? false, tree: [
      ...(!options.missing ? [{ path: 'datapackage.json', mode: options.descriptorMode ?? '100644', type: 'blob', sha: metadataSha,
        size: options.oversized ? 6 * 1024 * 1024 : metadataBytes }] : []),
      { path: 'README.md', mode: options.readmeMode ?? '100644', type: 'blob', sha: readmeSha, size: Buffer.byteLength(readme) },
      { path: 'buckets.csv', mode: '100644', type: 'blob', sha: 'e'.repeat(40), size: 123 },
      { path: 'private.csv', mode: '100644', type: 'blob', sha: 'f'.repeat(40), size: 999999999 },
    ] });
    if (path.endsWith(`/git/blobs/${metadataSha}`)) return JSON.stringify({ sha: metadataSha, encoding: 'base64',
      size: metadataBytes, content: options.malformedBlob ? '%%%bad' : options.invalidUtf8 ? '/w==' : Buffer.from(text).toString('base64') });
    if (path.endsWith(`/git/blobs/${readmeSha}`)) return JSON.stringify({ sha: readmeSha, encoding: 'base64',
      size: Buffer.byteLength(readme), content: Buffer.from(readme).toString('base64') });
    throw new Error(`Unexpected synthetic endpoint: ${path}`);
  };
  return { run, calls };
}

async function temporaryRoot(t: { after(fn: () => Promise<void>): void }) {
  const root = await fs.realpath(await fs.mkdtemp(join(tmpdir(), 'penjaga-github-')));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  return root;
}

function nodesOf(nodes: ReadmeNode[]): ReadmeNode[] {
  return nodes.flatMap((node) => [node, ...('children' in node ? nodesOf(node.children) : [])]);
}

test('lists private owned organization candidates, preserves archived flags and supplied summaries, and never reads README or resources', async () => {
  const f = fixture({ repos: [{ ...repository(), archived: true }, repository('ordinary-repo')] });
  const result = await listGithubDatasets('example', 1, undefined, f.run);
  assert.equal(result.hasNext, false);
  assert.equal(result.datasets.length, 1);
  const dataset = result.datasets[0];
  assert.equal(dataset.private, true);
  assert.equal(dataset.archived, true);
  assert.equal(dataset.title, 'Supplied title');
  assert.equal(dataset.description, 'Supplied description');
  assert.deepEqual(dataset.summary, { task: ['test'], project: ['test'], stage: ['curated'], creators: [] });
  assert.equal(dataset.sha, sha);
  assert.ok(dataset.localError);
  assert.deepEqual(f.calls.filter(({ args }) => args[1].includes('/git/blobs/')).map(({ args }) => args[1]),
    [`repos/example/ds-example/git/blobs/${metadataSha}`]);
  assert.ok(f.calls.some(({ args }) => args[1].startsWith('orgs/example/repos?type=all&')));
  assert.ok(f.calls.every(({ args }) => !args[1].includes('master') && !args[1].includes('contents/') && !args[1].includes('recursive')));
});

test('continuation counts all examined repositories, including a full page with no dataset candidates', async () => {
  const f = fixture({ repos: Array.from({ length: 20 }, (_, index) => repository(`ordinary-${index}`)) });
  const result = await listGithubDatasets('example', 7, undefined, f.run);
  assert.deepEqual(result.datasets, []);
  assert.equal(result.page, 7);
  assert.equal(result.hasNext, true);
  assert.ok(f.calls.some(({ args }) => args[1].includes('per_page=20&page=7')));
});

test('self listing includes private owned repositories rather than collaborator repositories', async () => {
  const f = fixture({ account: 'User' });
  await listGithubDatasets('example', 1, undefined, f.run);
  assert.ok(f.calls.some(({ args }) => args[1].startsWith('user/repos?affiliation=owner&visibility=all&')));
});

test('other accounts combine owned public repositories with accessible private collaborations, excluding unrelated owners', async () => {
  const f = fixture({ account: 'User', self: false, repos: [{ ...repository('ds-public'), private: false }], collaboratorRepos: [
    repository('ds-private'), { ...repository('ds-unrelated'), full_name: 'someone-else/ds-unrelated' },
  ] });
  const result = await listGithubDatasets('example', 1, undefined, f.run);
  assert.deepEqual(result.datasets.map((dataset) => [dataset.repository, dataset.private]), [
    ['example/ds-public', false], ['example/ds-private', true],
  ]);
  assert.equal(result.hasNext, false);
  assert.ok(f.calls.some(({ args }) => args[1].startsWith('users/example/repos?type=owner&')));
  assert.ok(f.calls.some(({ args }) => args[1].startsWith('user/repos?affiliation=collaborator&visibility=private&')));
  assert.ok(f.calls.every(({ args }) => !args[1].includes('someone-else/') && !args[1].includes('ds-unrelated/git/')));
});

test('an exhausted public page does not hide continuation through unrelated private collaboration pages', async () => {
  const f = fixture({ account: 'User', self: false, repos: [], collaboratorRepos: Array.from({ length: 20 }, (_, index) => ({
    ...repository(`ds-private-${index}`), full_name: `someone-else/ds-private-${index}`,
  })) });
  const result = await listGithubDatasets('example', 3, undefined, f.run);
  assert.deepEqual(result.datasets, []);
  assert.equal(result.page, 3);
  assert.equal(result.hasNext, true);
  assert.equal(f.calls.filter(({ args }) => args[1].includes('/repos?') && args[1].includes('per_page=20&page=3')).length, 2);
  assert.ok(f.calls.every(({ args }) => !args[1].startsWith('repos/')));
});

test('rejects unsafe owner, repository and page inputs before invoking commands', async () => {
  const f = fixture();
  for (const owner of ['../example', '-example', 'example?token=secret', 'example/github.com', '']) {
    await assert.rejects(listGithubDatasets(owner, 1, undefined, f.run), { status: 400 });
  }
  for (const page of [0, -1, 1.5, Number.NaN, Number.MAX_SAFE_INTEGER]) {
    await assert.rejects(listGithubDatasets('example', page, undefined, f.run), { status: 400 });
  }
  await assert.rejects(readGithubDataset('example', '../ds-example', undefined, f.run), { status: 400 });
  assert.deepEqual(f.calls, []);
});

test('does not accept a repository listing from another owner', async () => {
  const f = fixture({ repos: [{ ...repository(), full_name: 'someone-else/ds-example' }] });
  await assert.rejects(listGithubDatasets('example', 1, undefined, f.run), { status: 502 });
});

test('missing main is explicit and never falls back to the default branch', async () => {
  const f = fixture({ noMain: true });
  const result = await readGithubDataset('example', 'ds-example', undefined, f.run);
  assert.equal(result.dataset.status, 'no-main');
  assert.equal(result.dataset.sha, null);
  assert.equal(result.dataset.summary, null);
  assert.equal(result.text, null);
  assert.equal(result.readme, null);
  assert.ok(!f.calls.some(({ args }) => /master|\/git\/trees\/|\/git\/blobs\//.test(args[1])));
});

test('revoked access during main lookup is unavailable, not a missing-main claim', async () => {
  const f = fixture({ noMain: true, revoked: true });
  const list = await listGithubDatasets('example', 1, undefined, f.run);
  assert.equal(list.datasets[0].status, 'unavailable');
  assert.equal(list.datasets[0].summary, null);
  assert.match(list.datasets[0].message, /access|permission|available/i);
});

test('missing metadata still permits a README preview and does not invent a title or description', async () => {
  const f = fixture({ missing: true });
  const result = await readGithubDataset('example', 'ds-example', undefined, f.run);
  assert.equal(result.dataset.status, 'missing');
  assert.equal(result.dataset.title, '');
  assert.equal(result.dataset.description, '');
  assert.equal(result.dataset.summary, null);
  assert.ok(result.readme);
});

test('strict metadata admission rejects malformed, duplicate-key, unsafe numeric and non-object JSON', async () => {
  for (const text of ['{"title":"x",}', '{"title":"x","title":"y"}', '{"count":9007199254740993}', '[]', 'null']) {
    const f = fixture({ text });
    const result = await readGithubDataset('example', 'ds-example', undefined, f.run);
    assert.equal(result.dataset.status, 'issues');
    assert.ok(result.dataset.issues.length);
    assert.equal(result.dataset.title, '');
    assert.equal(result.dataset.summary, null);
    assert.equal(result.text, text);
    assert.ok(result.readme);
  }
});

test('metadata checks use bundled policy and never infer missing title or description', async () => {
  const f = fixture({ text: '{"name":"example","title":42,"resources":[]}' });
  const result = await readGithubDataset('example', 'ds-example', undefined, f.run);
  assert.equal(result.dataset.status, 'issues');
  assert.equal(result.dataset.title, '');
  assert.equal(result.dataset.description, '');
  assert.deepEqual(result.dataset.summary, { task: [], project: [], stage: [], creators: [] });
});

test('summary uses only supplied string keyword values and creator titles without inferring malformed fields', async () => {
  const f = fixture({ text: JSON.stringify({
    keywords: ['task:one', 'task:two', 'project:given', 'stage:raw', 'other:value', 42, null],
    contributors: [
      { title: 'Creator', roles: ['creator', 'contact'] },
      { title: 'Contact', roles: ['contact'] },
      { name: 'No title', roles: ['creator'] },
      { title: 42, roles: ['creator'] },
      { title: 'Wrong roles', roles: 'creator' }, null,
    ],
  }) });
  const result = await readGithubDataset('example', 'ds-example', undefined, f.run);
  assert.deepEqual(result.dataset.summary, {
    task: ['one', 'two'], project: ['given'], stage: ['raw'], creators: ['Creator'],
  });
  const malformed = fixture({ text: '{"keywords":{},"contributors":"creator"}' });
  const other = await readGithubDataset('example', 'ds-example', undefined, malformed.run);
  assert.deepEqual(other.dataset.summary, { task: [], project: [], stage: [], creators: [] });
});

test('rejects linked, oversized and invalid UTF-8 metadata while preserving independent README viewing', async () => {
  for (const options of [{ descriptorMode: '120000' }, { oversized: true }, { invalidUtf8: true }, { malformedBlob: true }]) {
    const f = fixture(options);
    const result = await readGithubDataset('example', 'ds-example', undefined, f.run);
    assert.equal(result.dataset.status, 'issues');
    assert.ok(result.dataset.issues.length);
    assert.equal(result.text, null);
    assert.ok(result.readme);
    if ('oversized' in options || 'descriptorMode' in options) {
      assert.ok(!f.calls.some(({ args }) => args[1].endsWith(`/git/blobs/${metadataSha}`)));
    }
  }
});

test('does not trust a truncated root tree as proof that metadata is missing', async () => {
  const f = fixture({ truncated: true, missing: true });
  const result = await readGithubDataset('example', 'ds-example', undefined, f.run);
  assert.equal(result.dataset.status, 'unavailable');
  assert.ok(!f.calls.some(({ args }) => args[1].includes('/git/blobs/')));
});

test('README and descriptor use one main snapshot and render hostile text without images or executable links', async () => {
  const f = fixture({ readme: '<script>steal()</script>\n\n![secret](https://evil.test/image) [bad](javascript:alert(1))\n\n[good](https://example.test)' });
  const result = await readGithubDataset('example', 'ds-example', undefined, f.run);
  assert.equal(result.dataset.sha, sha);
  const nodes = nodesOf(result.readme!.nodes);
  assert.ok(nodes.some((node) => 'text' in node && node.text.includes('<script>')));
  assert.ok(nodes.every((node) => !('href' in node) || node.href === 'https://example.test'));
  assert.ok(nodes.every((node) => !['script', 'img'].includes(node.tag)));
  assert.equal(f.calls.filter(({ args }) => args[1].endsWith('/git/ref/heads/main')).length, 1);
  assert.deepEqual(f.calls.filter(({ args }) => args[1].includes('/git/blobs/')).map(({ args }) => args[1]), [
    `repos/example/ds-example/git/blobs/${metadataSha}`, `repos/example/ds-example/git/blobs/${readmeSha}`,
  ]);
});

test('README symlinks are not fetched and do not hide metadata', async () => {
  const f = fixture({ readmeMode: '120000' });
  const result = await readGithubDataset('example', 'ds-example', undefined, f.run);
  assert.ok(result.text);
  assert.equal(result.readme, null);
  assert.match(result.readmeMessage, /regular/i);
  assert.ok(!f.calls.some(({ args }) => args[1].endsWith(`/git/blobs/${readmeSha}`)));
});

test('classifies authentication, permission, rate-limit and network failures without raw command output', async () => {
  for (const [status, headers, expected, pattern] of [
    [401, '', 401, /authenticat/i], [403, '', 403, /permission|access/i],
    [403, 'X-RateLimit-Remaining: 0\r\n', 429, /rate limit/i], [429, '', 429, /rate limit/i],
    [503, '', 503, /unavailable|network/i],
  ] as const) {
    const f = fixture({ fail: 'users/example', status, headers });
    await assert.rejects(listGithubDatasets('example', 1, undefined, f.run), (error: unknown) => {
      assert.ok(error instanceof GithubBrowseError);
      assert.equal(error.status, expected);
      assert.match(error.message, pattern);
      assert.doesNotMatch(error.message, /secret token|private raw command/);
      return true;
    });
  }
  const f = fixture();
  const run: Command = async () => { throw Object.assign(new Error('secret token'), { code: 'ENETUNREACH' }); };
  await assert.rejects(listGithubDatasets('example', 1, undefined, run), (error: unknown) =>
    error instanceof GithubBrowseError && error.status === 503 && !error.message.includes('secret'));
  const detail = await readGithubDataset('example', 'ds-example', undefined,
    async (program, args, cwd) => args[1].endsWith(`/git/blobs/${metadataSha}`) ? Promise.reject(failure(403)) : f.run(program, args, cwd));
  assert.equal(detail.dataset.status, 'unavailable');
  assert.match(detail.dataset.message, /permission|access/i);
  assert.ok(detail.readme);
});

test('matches safe exact fetch and push identities, offers duplicate local copies, and does not mutate Git or files', async (t) => {
  const root = await temporaryRoot(t);
  for (const name of ['ds-one', 'ds-two', 'ds-unrelated']) await fs.mkdir(join(root, name, '.git'), { recursive: true });
  const f = fixture();
  const gitCalls: string[][] = [];
  const run: Command = async (program, args, cwd) => {
    if (program !== 'git') return f.run(program, args, cwd);
    gitCalls.push(args);
    if (args.includes('rev-parse')) return `${cwd}\n`;
    if (cwd?.endsWith('ds-unrelated')) return 'https://github.com/example/ds-other.git\n';
    return args.includes('--push') ? 'git@github.com:EXAMPLE/ds-example.git\n' : 'https://github.com/example/ds-example.git\n';
  };
  const result = await readGithubDataset('example', 'ds-example', root, run);
  assert.deepEqual(result.dataset.localNames, ['ds-one', 'ds-two']);
  assert.equal(result.dataset.localError, null);
  assert.equal(result.destination, join(root, 'ds-example'));
  assert.equal(result.dataset.cloneError, null);
  assert.ok(gitCalls.every((args) => args.includes('rev-parse') || args.includes('get-url')));
  assert.deepEqual(await fs.readdir(root), ['ds-one', 'ds-two', 'ds-unrelated']);
});

test('credential-bearing, multiple, mismatched origins and pending checkouts are never ready matches', async (t) => {
  for (const [fetch, push, pending] of [
    ['https://token@github.com/example/ds-example.git', 'https://github.com/example/ds-example.git', false],
    ['https://github.com/example/ds-example.git\nhttps://evil.test/repo', 'https://github.com/example/ds-example.git', false],
    ['https://github.com/example/ds-example.git', 'https://github.com/example/ds-other.git', false],
    ['https://github.com/example/ds-example.git', 'https://github.com/example/ds-example.git', true],
  ] as const) {
    const root = await temporaryRoot(t);
    await fs.mkdir(join(root, 'ds-local', '.git'), { recursive: true });
    if (pending) await fs.writeFile(join(root, 'ds-local', '.git', 'penjaga-clone-pending'), 'pending');
    const f = fixture();
    const run: Command = async (program, args, cwd) => program !== 'git' ? f.run(program, args, cwd)
      : args.includes('rev-parse') ? `${cwd}\n` : args.includes('--push') ? push : fetch;
    const result = await readGithubDataset('example', 'ds-example', root, run);
    assert.deepEqual(result.dataset.localNames, []);
    assert.ok(result.dataset.localError);
  }
});

test('same-name unrelated folders and symlinks are collisions, not verified local availability', async (t) => {
  for (const link of [false, true]) {
    const root = await temporaryRoot(t);
    if (link) await fs.symlink(join(root, 'absent'), join(root, 'ds-example'));
    else await fs.mkdir(join(root, 'ds-example'));
    const f = fixture();
    const result = await readGithubDataset('example', 'ds-example', root, f.run);
    assert.deepEqual(result.dataset.localNames, []);
    assert.match(result.dataset.cloneError!, /exists|occupied/i);
    assert.equal(result.destination, join(root, 'ds-example'));
  }
});

test('invalid local folder names remain browsable without silent renaming', async (t) => {
  const root = await temporaryRoot(t);
  const f = fixture();
  const result = await readGithubDataset('example', 'ds-Upper_Case', root, f.run);
  assert.equal(result.dataset.repository, 'example/ds-Upper_Case');
  assert.ok(result.dataset.cloneError);
  assert.equal(result.destination, null);
});

test('unavailable root or Git identity reports unknown local availability rather than remote-only certainty', async (t) => {
  const root = await temporaryRoot(t);
  await fs.mkdir(join(root, 'ds-local', '.git'), { recursive: true });
  const f = fixture();
  const run: Command = async (program, args, cwd) => {
    if (program === 'git') throw new Error('private output');
    return f.run(program, args, cwd);
  };
  const result = await readGithubDataset('example', 'ds-example', root, run);
  assert.deepEqual(result.dataset.localNames, []);
  assert.ok(result.dataset.localError);
  assert.doesNotMatch(result.dataset.localError!, /private output/);
  const missingRoot = await readGithubDataset('example', 'ds-example', join(root, 'absent'), f.run);
  assert.ok(missingRoot.dataset.localError);
  assert.ok(missingRoot.dataset.cloneError);
  assert.equal(missingRoot.destination, null);
});

test('bounds local directory inspection and visibly reports incomplete matching', async (t) => {
  const root = await temporaryRoot(t);
  await Promise.all(Array.from({ length: 101 }, (_, index) => fs.mkdir(join(root, `ds-${index}`, '.git'), { recursive: true })));
  const f = fixture();
  let localInspections = 0;
  const run: Command = async (program, args, cwd) => {
    if (program !== 'git') return f.run(program, args, cwd);
    if (args.includes('rev-parse')) { localInspections++; return `${cwd}\n`; }
    return 'https://github.com/example/ds-other.git\n';
  };
  const result = await readGithubDataset('example', 'ds-example', root, run);
  assert.ok(localInspections <= 100);
  assert.ok(result.dataset.localError);
});

test('fresh detail requests resolve changed main snapshots instead of reusing stale previews', async () => {
  const before = fixture();
  const changedSha = '1'.repeat(40);
  const after = fixture({ snapshotSha: changedSha, text: metadata.replace('Supplied title', 'Changed title') });
  const first = await readGithubDataset('example', 'ds-example', undefined, before.run);
  const second = await readGithubDataset('example', 'ds-example', undefined, after.run);
  assert.equal(first.dataset.sha, sha);
  assert.equal(second.dataset.sha, changedSha);
  assert.equal(first.dataset.title, 'Supplied title');
  assert.equal(second.dataset.title, 'Changed title');
  assert.ok(after.calls.some(({ args }) => args[1].endsWith(`/git/commits/${changedSha}`)));
});

test('a successful HTTP envelope is parsed without forwarding its headers to the client', async () => {
  const f = fixture();
  const run: Command = async (program, args, cwd) => `HTTP/2.0 200 OK\r\nX-Private-Header: secret\r\n\r\n${await f.run(program, args, cwd)}`;
  const result = await readGithubDataset('example', 'ds-example', undefined, run);
  assert.equal(result.dataset.status, 'valid');
  assert.doesNotMatch(JSON.stringify(result), /X-Private-Header|secret/);
});

test('a bounded root-tree failure is unavailable rather than a missing descriptor', async () => {
  const f = fixture();
  const run: Command = async (program, args, cwd) => args[1].endsWith(`/git/trees/${treeSha}`)
    ? JSON.stringify({ sha: treeSha, truncated: false, tree: Array.from({ length: 2001 }, (_, index) => ({ path: `entry-${index}` })) })
    : f.run(program, args, cwd);
  const result = await readGithubDataset('example', 'ds-example', undefined, run);
  assert.equal(result.dataset.status, 'unavailable');
  assert.match(result.dataset.message, /2,000|limit/i);
});

test('oversized README is not downloaded and preserves usable metadata', async () => {
  const f = fixture();
  const run: Command = async (program, args, cwd) => {
    const output = await f.run(program, args, cwd);
    if (!args[1].endsWith(`/git/trees/${treeSha}`)) return output;
    const tree = JSON.parse(output) as { tree: { path: string; size: number }[] };
    tree.tree.find((entry) => entry.path === 'README.md')!.size = 6 * 1024 * 1024;
    return JSON.stringify(tree);
  };
  const result = await readGithubDataset('example', 'ds-example', undefined, run);
  assert.equal(result.dataset.status, 'valid');
  assert.equal(result.readme, null);
  assert.match(result.readmeMessage, /5 MiB/);
  assert.ok(!f.calls.some(({ args }) => args[1].endsWith(`/git/blobs/${readmeSha}`)));
});

test('remote inspection never exceeds four simultaneous requests and retains every candidate in its page', async () => {
  const f = fixture({ repos: Array.from({ length: 20 }, (_, index) => repository(`ds-example-${index}`)) });
  let active = 0;
  let peak = 0;
  const run: Command = async (program, args, cwd) => {
    active++;
    peak = Math.max(peak, active);
    try {
      await Promise.resolve();
      return await f.run(program, args, cwd);
    } finally { active--; }
  };
  const result = await listGithubDatasets('example', 1, undefined, run);
  assert.equal(result.datasets.length, 20);
  assert.equal(result.hasNext, true);
  assert.ok(peak <= 4);
  assert.ok(result.datasets.every((dataset) => dataset.status === 'valid'));
});

test('oversized and malformed API responses fail safely instead of being treated as empty repository pages', async () => {
  for (const output of ['not-json private response', 'x'.repeat(8 * 1024 * 1024 + 1)]) {
    const run: Command = async () => output;
    await assert.rejects(listGithubDatasets('example', 1, undefined, run), (error: unknown) =>
      error instanceof GithubBrowseError && error.status === 502 && !error.message.includes('private response'));
  }
});
