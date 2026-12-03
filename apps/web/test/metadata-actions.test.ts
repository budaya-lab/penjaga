import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { svelte } from '@sveltejs/vite-plugin-svelte';
import { createServer } from 'vite';
import { DEFAULT_COMMIT_MESSAGE, hasDatasetChanges, readDatasetBranch, readDatasetPublishPreview, requestDatasetCommit } from '../src/lib/dataset-git.ts';

test('publish inspection is available on main and for resource-only work, with confirmation before writes', async (t) => {
  const directory = await fs.mkdtemp(join(tmpdir(), 'steward-metadata-actions-'));
  t.after(() => fs.rm(directory, { recursive: true, force: true }));
  const app = fileURLToPath(new URL('../', import.meta.url));
  const server = await createServer({ root: app, configFile: false, publicDir: false, logLevel: 'error', cacheDir: directory,
    server: { middlewareMode: true, watch: null, ws: false }, resolve: { alias: { $lib: join(app, 'src/lib') } }, plugins: [svelte({ configFile: false })] });
  t.after(() => server.close());
  const { render } = await server.ssrLoadModule('svelte/server');
  const { default: Actions } = await server.ssrLoadModule('/src/lib/components/metadata-actions.svelte');
  const ready = { status: 'ready', branch: 'refactor/metadata', changes: ['datapackage.json'], ahead: 0 };
  const props = { saving: false, committing: false, saveMessage: '', saveError: '', dirty: false, syncError: '',
    reloadUrl: '/reload', commitUrl: '/commit', branchState: ready, metadataText: () => '{}', onsave: async () => {} };
  const view = (patch = {}) => render(Actions, { props: { ...props, ...patch } }).body.replace(/<!--[\s\S]*?-->/g, '');
  const html = view();
  const dialog = html.match(/<dialog\b[\s\S]*?<\/dialog>/)?.[0];
  assert.ok(dialog);
  assert.doesNotMatch(dialog.match(/<dialog\b[^>]*>/)![0], /\sopen(?:=|[\s>])/);
  assert.match(dialog, /<textarea\b[^>]*rows="4"[^>]*>[\s\S]*?<\/textarea>/);
  assert.ok(dialog.includes(DEFAULT_COMMIT_MESSAGE));
  assert.match(dialog, /Commit message/);
  assert.doesNotMatch(html.replace(dialog, ''), /Commit message/);
  assert.match(html, /refactor\/metadata/);
  const action = (body: string) => [...body.replace(/<dialog\b[\s\S]*?<\/dialog>/g, '').matchAll(/<button\b[^>]*>[\s\S]*?<\/button>/g)]
    .find(([button]) => /Publish to GitHub/.test(button))?.[0] ?? '';
  assert.match(action(html), /Publish to GitHub/);
  assert.match(dialog, /does not create a release or submit to the portal/);
  assert.doesNotMatch(action(html), /\sdisabled(?:=|[\s/>])/);
  const clean = view({ branchState: { ...ready, changes: [] } });
  assert.doesNotMatch(action(clean), /\sdisabled(?:=|[\s/>])/);
  assert.match(clean, /inspects all repository changes/);
  const main = view({ branchState: { ...ready, branch: 'main', ahead: null, changes: [] } });
  assert.doesNotMatch(action(main), /\sdisabled(?:=|[\s/>])/);
  assert.doesNotMatch(main, /Switch to a feature branch|has not been published/);
  const ahead = view({ branchState: { ...ready, changes: [], ahead: 1 } });
  assert.match(action(ahead), /Publish to GitHub/);
  assert.doesNotMatch(action(ahead), /\sdisabled(?:=|[\s/>])/);
  assert.match(ahead, /1 local commit ready to push/);
  for (const patch of [{ dirty: true }, { saving: true }, { checksPending: true }, { hasIssues: true }, { syncError: 'Pending edit' }])
    assert.match(action(view(patch)), /\sdisabled(?:=|[\s/>])/);
});

test('Git-state admission distinguishes clean, uncommitted, unpushed and unknown status', () => {
  const clean = { status: 'ready', branch: 'metadata/review', changes: [], ahead: 0 };
  assert.equal(hasDatasetChanges(readDatasetBranch(clean)), false);
  assert.equal(hasDatasetChanges(readDatasetBranch({ ...clean, changes: ['datapackage.json'] })), true);
  assert.equal(hasDatasetChanges(readDatasetBranch({ ...clean, ahead: 1 })), true);
  assert.equal(hasDatasetChanges({ status: 'unavailable', message: 'Check Git' }), false);
  for (const value of [{ ...clean, changes: ['data.csv'] }, { ...clean, ahead: -1 }, { status: 'ready', branch: 'missing-state' }])
    assert.throws(() => readDatasetBranch(value), /Git status/);
});

test('first publication sends the chosen owner, private visibility and confirmed destination', async () => {
  const preview = readDatasetPublishPreview({ kind: 'create', repository: 'example/ds-new', owner: 'example', private: true,
    sourceBranch: 'main', branch: 'main', changes: ['datapackage.json', 'data.csv'] });
  const reply = await requestDatasetCommit('/commit', () => '{}', 'Initial dataset', preview, 'chosen-org', async (_url, options) => {
    assert.deepEqual(JSON.parse(String(options?.body)), { text: '{}', message: 'Initial dataset', branch: 'main', targetBranch: 'main',
      destination: 'chosen-org/ds-new', private: true, owner: 'chosen-org' });
    return Response.json({ status: 'pushed', message: 'Published', branch: 'main', commit: 'a'.repeat(40), url: 'https://github.com/chosen-org/ds-new' });
  });
  assert.equal(reply.status, 'pushed');
  assert.throws(() => readDatasetPublishPreview({ ...preview, kind: ['create'] }), /Could not inspect/);
  await assert.rejects(requestDatasetCommit('/commit', () => '{}', 'Initial dataset', preview, 'chosen-org', async () =>
    Response.json({ status: 'pr', message: 'Published', branch: 'main', commit: 'a'.repeat(40), url: 'https://untrusted.example/pull/1' })), /unrecognized publication link/);
});

test('confirmation reads the latest saved text and edited message, and preserves actionable server failures', async () => {
  let text = '{"title":"Loaded"}';
  const getText = () => text;
  text = '{"title":"Saved after editing"}';
  const editedMessage = 'fix(metadata): correct description\n\nUse the confirmed source description.';
  const requests: unknown[] = [];
  const preview = { kind: 'pr' as const, repository: 'example/ds-example', owner: 'example', private: true,
    sourceBranch: 'metadata/review', branch: 'metadata/review', changes: ['datapackage.json'] };
  const result = await requestDatasetCommit('/commit', getText, editedMessage, preview, 'example', async (_url, options) => {
    requests.push(JSON.parse(String(options?.body)));
    return Response.json({ status: 'pushed', message: 'Pushed', branch: 'metadata/review', commit: 'a'.repeat(40) });
  });
  assert.deepEqual(requests, [{ text, message: editedMessage, branch: 'metadata/review', targetBranch: 'metadata/review', destination: 'example/ds-example', private: true }]);
  assert.equal(result.status, 'pushed');
  const failed = await requestDatasetCommit('/commit', getText, editedMessage, preview, 'example', async () =>
    Response.json({ status: 'error', message: 'The remote branch has newer commits.' }, { status: 409 }));
  assert.deepEqual(failed, { status: 'error', message: 'The remote branch has newer commits.' });
});
