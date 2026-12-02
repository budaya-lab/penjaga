import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { svelte } from '@sveltejs/vite-plugin-svelte';
import { createServer } from 'vite';
import { contributorFormModel } from '../src/lib/contributor-fields.ts';
import { draftIssues } from '../src/lib/draft-checks.ts';
import { licenseFormModel } from '../src/lib/license-fields.ts';
import { MetadataDraft } from '../src/lib/metadata-draft.ts';
import { resourceFormModel } from '../src/lib/resource-fields.ts';
import { sourceFormModel } from '../src/lib/source-fields.ts';

// Render the real form and action controls without Git commands or dataset reads.
test('unlisted resources appear in Issues without blocking publishing or changing metadata checks', async (t) => {
  const directory = await fs.mkdtemp(join(tmpdir(), 'steward-form-'));
  t.after(() => fs.rm(directory, { recursive: true, force: true }));
  const app = fileURLToPath(new URL('../', import.meta.url));
  const server = await createServer({ root: app, configFile: false, publicDir: false, logLevel: 'error', cacheDir: directory,
    server: { middlewareMode: true, watch: null, ws: false }, resolve: { alias: { $lib: join(app, 'src/lib') } }, plugins: [svelte({ configFile: false })] });
  t.after(() => server.close());
  const { render } = await server.ssrLoadModule('svelte/server');
  const { default: Form } = await server.ssrLoadModule('/src/lib/components/metadata-form.svelte');
  const data = { name: 'example', title: 'Example', description: 'Description',
    keywords: ['task:example', 'project:example', 'stage:master'],
    resources: [{ name: 'input', title: 'Input', path: 'input.csv' }],
  };
  const view = (listed = false) => {
    const text = JSON.stringify({ ...data, resources: listed
      ? [...data.resources, { name: 'extra', title: 'Extra', path: 'extra<img>.csv' }] : data.resources });
    const issues = draftIssues(text);
    assert.deepEqual(issues, []);
    const draft = new MetadataDraft(text);
    const before = draft.text();
    const html = render(Form, { props: {
      ...data, version: '', created: '', keywordFields: { tasks: ['example'], projects: ['example'], stage: 'master', extraKeywords: [] },
      resourceModel: resourceFormModel(text, [{ path: 'input.csv', kind: 'file' }, { path: 'extra<img>.csv', kind: 'file' }]),
      resourceCountUrl: '/resources', sourceModel: sourceFormModel(text), licenseModel: licenseFormModel(text),
      contributorModel: contributorFormModel(text), stageOptions: [{ value: 'master', label: 'Master' }],
      issues, draft, reloadUrl: '/reload', saveUrl: '/save', commitUrl: '/commit', datasetId: 'ds-example',
      branchState: { status: 'ready', branch: 'feat/metadata', changes: ['datapackage.json'], ahead: 0 },
      ondraft: () => assert.fail('Rendering must not edit the draft.'),
    } }).body.replace(/<!--[\s\S]*?-->/g, '');
    assert.equal(draft.text(), before);
    const publish = [...html.matchAll(/<button\b[^>]*>[\s\S]*?<\/button>/g)]
      .find(([button]) => button.includes('Publish to GitHub'))?.[0];
    assert.ok(publish);
    assert.doesNotMatch(publish, /\sdisabled(?:[=\s/>])/);
    return html;
  };
  const html = view();
  assert.match(html, /Issues\s+\(1\)/);
  const checks = html.slice(html.indexOf('id="metadata-validation"'));
  assert.match(checks, /Not listed in resources: extra&lt;img(?:&gt;|>)\.csv/);
  assert.match(checks, /do not block Save or Publish to GitHub/);
  assert.doesNotMatch(checks, /<img\b/);
  const listed = view(true);
  assert.match(listed, /Issues\s+\(0\)/);
  assert.doesNotMatch(listed, /Not listed in resources:/);
});
