import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { bucketSummaryChanged, writeBucketSummary } from '../src/lib/server/portal-bucket-file.ts';

async function fixture(t: import('node:test').TestContext) {
  const root = await fs.realpath(await fs.mkdtemp(join(tmpdir(), 'steward-portal-bucket-')));
  await fs.mkdir(join(root, 'public/data'), { recursive: true });
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  return root;
}

const bytes = Buffer.from('kind,count\nA,1\n');
const path = 'public/data/buckets/example/ds-example.csv';

test('writes a new bucket file exclusively and detects a verified change to an owned file', async (t) => {
  const root = await fixture(t);
  assert.equal(await bucketSummaryChanged(root, { bytes, path, managed: false }), true);
  await writeBucketSummary(root, { bytes, path, managed: false }, false);
  assert.deepEqual(await fs.readFile(join(root, path)), bytes);
  assert.equal(await bucketSummaryChanged(root, { bytes, path, managed: true }), false);
  const updated = Buffer.from('kind,count\nA,2\n');
  assert.equal(await bucketSummaryChanged(root, { bytes: updated, path, managed: true }), true);
  await writeBucketSummary(root, { bytes: updated, path, managed: true }, false);
  assert.deepEqual(await fs.readFile(join(root, path)), updated);
});

test('refuses to overwrite unowned files, unsafe paths and linked bucket directories', async (t) => {
  const root = await fixture(t);
  const target = join(root, path);
  await fs.mkdir(join(root, 'public/data/buckets/example'), { recursive: true });
  await fs.writeFile(target, bytes);
  await assert.rejects(bucketSummaryChanged(root, { bytes, path, managed: false }), /without a matching catalogue resource/);
  await assert.rejects(bucketSummaryChanged(root, { bytes, path: 'public/data/buckets/../private/ds-example.csv', managed: false }), /unsafe/);

  const linkedRoot = await fixture(t);
  const outside = join(linkedRoot, 'outside');
  await fs.mkdir(outside);
  await fs.symlink(outside, join(linkedRoot, 'public/data/buckets'));
  await assert.rejects(bucketSummaryChanged(linkedRoot, { bytes, path, managed: false }), /symlink/);
  assert.deepEqual(await fs.readdir(outside), []);
});
