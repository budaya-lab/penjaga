import assert from 'node:assert/strict';
import { test } from 'node:test';
import { readPushedSource } from '../src/lib/server/portal-source.ts';
import type { Command } from '../src/lib/server/portal-checkout.ts';

const descriptor = { name: 'ds-example', title: 'Example', description: 'Description', resources: [] };
const sha = 'a'.repeat(40);
function fixture(options: { symlink?: boolean; changed?: boolean; wrongRepo?: boolean; bucket?: boolean; bucketMode?: string; badBucket?: boolean; bucketReachable?: boolean; csv?: string } = {}) {
  const endpoints: string[] = [];
  const run: Command = async (program, args) => {
    if (program === 'git') {
      if (args.includes('--show-toplevel')) return '/datasets/ds-example\n';
      if (args.includes('config')) return 'git@github.com:example/ds-example.git\n';
      if (args.includes('symbolic-ref')) return 'metadata/review\n';
      throw new Error('Unexpected Git operation');
    }
    assert.equal(program, 'gh');
    const path = args[1];
    endpoints.push(path);
    if (path === 'repos/example/ds-example') return JSON.stringify({ id: 42, private: true, full_name: options.wrongRepo ? 'example/ds-other' : 'example/ds-example' });
    if (path.includes('/git/ref/heads/metadata%2Freview')) return JSON.stringify({ ref: 'refs/heads/metadata/review', object: { type: 'commit', sha } });
    if (path === `repos/example/ds-example/git/commits/${sha}`) return JSON.stringify({ sha, tree: { sha: 'b'.repeat(40) } });
    if (path.includes(`/git/trees/${'b'.repeat(40)}`)) return JSON.stringify({ truncated: false, tree: [{ type: 'blob', mode: options.symlink ? '120000' : '100644', path: 'datapackage.json' }] });
    if (path.includes('/contents/datapackage.json')) {
      assert.ok(path.endsWith(`?ref=${sha}`));
      return JSON.stringify({ encoding: 'base64', content: Buffer.from(JSON.stringify({ ...descriptor, ...(options.changed ? { title: 'Other' } : {}) })).toString('base64') });
    }
    if (path.includes('/releases?')) return JSON.stringify(options.bucket ? [{ tag_name: 'v1.2.0', draft: false, prerelease: false }] : []);
    if (path === 'graphql') {
      const query = args.find((arg) => arg.startsWith('query=')) ?? '';
      assert.doesNotMatch(query, /\b(?:files|patch|history|commits|text)\b/);
      return JSON.stringify({ data: { repository: { ref: { compare: {
        status: options.bucketReachable === false ? 'BEHIND' : 'AHEAD',
        baseTarget: { oid: 'c'.repeat(40), tree: { oid: 'd'.repeat(40) } },
      } } } } });
    }
    if (path === `repos/example/ds-example/git/trees/${'d'.repeat(40)}`) return JSON.stringify({ truncated: false, tree: [{ path: 'buckets.csv', type: 'blob', mode: options.bucketMode ?? '100644' }] });
    if (path.includes(`/contents/buckets.csv?ref=${'c'.repeat(40)}`)) return JSON.stringify({ encoding: 'base64', content: Buffer.from(options.csv ?? (options.badBucket ? 'kind,count\nA,-1\n' : 'kind,count\n001,0\nA,2\n')).toString('base64') });
    throw new Error('Unexpected endpoint');
  };
  return { run, endpoints };
}

test('reads only metadata at the pushed branch head and compares saved metadata, independent of JSON formatting', async () => {
  const f = fixture();
  const result = await readPushedSource('/datasets/ds-example', JSON.stringify(descriptor, null, 2), f.run);
  assert.equal(result.sha, sha);
  assert.equal(result.branch, 'metadata/review');
  assert.equal(result.repository, 'example/ds-example');
  assert.ok(f.endpoints.every((path) => !path.includes('/compare/') && !/^repos\/[^/]+\/[^/]+\/commits\//.test(path)));
  assert.deepEqual(f.endpoints.filter((path) => path.includes('/contents/')), [`repos/example/ds-example/contents/datapackage.json?ref=${sha}`]);
});

test('reads a validated bucket summary only from a main-reachable release', async () => {
  const f = fixture({ bucket: true });
  const result = await readPushedSource('/datasets/ds-example', JSON.stringify(descriptor), f.run);
  assert.equal(result.bucketFile?.ref, 'v1.2.0');
  assert.equal(Buffer.from(result.bucketFile!.bytes).toString(), 'kind,count\n001,0\nA,2\n');
  assert.equal(result.bucketFile?.total, 2);
  assert.deepEqual(result.bucketFile?.rows, [{ label: '001', value: 0 }, { label: 'A', value: 2 }]);
  assert.ok(f.endpoints.includes('graphql'));
  assert.ok(f.endpoints.every((path) => !path.includes('/compare/') && !/^repos\/[^/]+\/[^/]+\/commits\//.test(path)));
  assert.ok(f.endpoints.some((path) => path.includes('/contents/buckets.csv?ref=')));
});

test('omits summaries from releases that are not reachable from main', async () => {
  const f = fixture({ bucket: true, bucketReachable: false });
  const result = await readPushedSource('/datasets/ds-example', JSON.stringify(descriptor), f.run);
  assert.equal(result.bucketFile, undefined);
  assert.ok(!f.endpoints.some((path) => path.includes('/contents/buckets.csv')));
});

test('fails closed when an advertised bucket file is invalid or not a regular blob', async () => {
  for (const options of [{ badBucket: true }, { bucketMode: '120000' }]) {
    const f = fixture({ bucket: true, ...options });
    await assert.rejects(readPushedSource('/datasets/ds-example', JSON.stringify(descriptor), f.run), /bucket summary|regular CSV/i);
  }
});

test('rejects portal-incompatible bucket headers and count syntax during source preview', async () => {
  for (const csv of ['kind,score\nA,1\n', 'kind,count\nA,0.75\n', 'kind,count\nA,1e2\n']) {
    const f = fixture({ bucket: true, csv });
    await assert.rejects(readPushedSource('/datasets/ds-example', JSON.stringify(descriptor), f.run), /portal.*count.*decimal digits/i);
  }
  const quoted = fixture({ bucket: true, csv: '"kind",count\n"A,B","2"\n' });
  const result = await readPushedSource('/datasets/ds-example', JSON.stringify(descriptor), quoted.run);
  assert.deepEqual(result.bucketFile?.rows, [{ label: 'A,B', value: 2 }]);
});

test('blocks unpushed saved metadata, wrong repository identity and symlinked descriptors', async () => {
  const changed = fixture({ changed: true });
  await assert.rejects(readPushedSource('/datasets/ds-example', JSON.stringify(descriptor), changed.run), /Publish to GitHub/);
  const linked = fixture({ symlink: true });
  await assert.rejects(readPushedSource('/datasets/ds-example', JSON.stringify(descriptor), linked.run), /regular/);
  assert.ok(!linked.endpoints.some((path) => path.includes('/contents/')));
  const wrong = fixture({ wrongRepo: true });
  await assert.rejects(readPushedSource('/datasets/ds-example', JSON.stringify(descriptor), wrong.run), /identity/);
});

test('rejects unsafe source remotes before any network request', async () => {
  for (const remote of ['https://token@github.com/example/ds-example', 'https://github.com/example/ds-example?secret=x', 'file:///private/data', 'https://other.invalid/a/b']) {
    const run: Command = async (program, args) => {
      assert.equal(program, 'git');
      return args.includes('config') ? remote : '/datasets/ds-example';
    };
    await assert.rejects(readPushedSource('/datasets/ds-example', JSON.stringify(descriptor), run), /remote/);
  }
});
