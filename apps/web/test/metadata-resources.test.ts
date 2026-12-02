import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { svelte } from '@sveltejs/vite-plugin-svelte';
import { createServer } from 'vite';
import { MAX_RESOURCE_ROWS, resourceFormModel, type ResourceFields, type ResourceModel } from '../src/lib/resource-fields.ts';
import type { DraftRow } from '../src/lib/draft-checks.ts';
import { MetadataDraft } from '../src/lib/metadata-draft.ts';

type Button = { 'aria-label'?: string; disabled?: boolean; onclick: () => Promise<void> };

// Compile the real Resources section and capture its button handlers at the UI boundary.
// This exercises draft integration without a DOM; it is not an interactive browser test.
test('available resource previews follow added rows and enter the draft only through Add', async (t) => {
  const directory = await fs.mkdtemp(join(tmpdir(), 'steward-resources-'));
  t.after(() => fs.rm(directory, { recursive: true, force: true }));
  const app = fileURLToPath(new URL('../', import.meta.url));
  const server = await createServer({ root: app, configFile: false, publicDir: false, logLevel: 'error', cacheDir: directory,
    server: { middlewareMode: true, watch: null, ws: false }, resolve: { alias: { $lib: join(app, 'src/lib') } },
    plugins: [{
      name: 'resource-button-boundary', enforce: 'pre',
      resolveId(id) {
        if (id === 'virtual:resource-buttons' || id.includes('/components/ui/button/index.js')) return '\0resource-buttons';
      },
      load(id) {
        if (id === '\0resource-buttons') return 'export const buttons = []; export function Button(renderer, props) { buttons.push(props); }';
      },
    }, svelte({ configFile: false })],
  });
  t.after(() => server.close());
  const { render } = await server.ssrLoadModule('svelte/server');
  const { default: Resources } = await server.ssrLoadModule('/src/lib/components/metadata-resources.svelte');
  const { buttons } = await server.ssrLoadModule('virtual:resource-buttons') as { buttons: Button[] };
  const options: ResourceModel['options'] = [
    { path: 'notes<img>.txt', kind: 'file' }, { path: 'images', kind: 'directory' },
  ];
  const text = JSON.stringify({ resources: [{ name: 'existing', title: 'Existing', path: 'existing.csv' }] });
  const model = resourceFormModel(text, options);
  const view = (value: ResourceModel, onedit: (rows: DraftRow<ResourceFields>[], issues: string[]) => void = () => assert.fail('Rendering must not edit metadata.')) => {
    buttons.length = 0;
    return render(Resources, { props: { model: value, countUrl: '/resources', onedit } }).body.replace(/<!--[\s\S]*?-->/g, '');
  };
  const html = view(model);
  const available = html.indexOf('aria-label="Available resources"');
  const added = html.indexOf('aria-label="Resource 1"');
  assert.ok(added >= 0 && available > added);
  const previews = html.slice(available);
  const inputs = [...previews.matchAll(/<input\b(?:[^>"']|"[^"]*"|'[^']*')*>/g)].map(([input]) => input);
  assert.equal(inputs.length, 8, 'each candidate previews Name, Path, Title and Format');
  for (const input of inputs) {
    assert.match(input, /\sreadonly(?:[\s=>])/);
    assert.doesNotMatch(input, /\s(?:required|aria-invalid|name)=/);
  }
  assert.match(previews, /notes&lt;img(?:&gt;|>)\.txt/);
  assert.match(previews, /value="images\/"/);
  assert.doesNotMatch(previews, /<img\b|Recount resource|resource title is required/);
  assert.match(previews, /not in the JSON draft until added/);
  assert.equal(buttons.filter((button) => button['aria-label']?.startsWith('Add resource ')).length, 2);

  const covered = resourceFormModel(JSON.stringify({ resources: [
    { name: 'notes', title: 'Notes', path: 'notes<img>.txt' },
    { name: 'images', title: 'Images', path: 'images/' },
  ] }), options);
  assert.doesNotMatch(view(covered), /Available resources/);
  assert.doesNotMatch(view(resourceFormModel('{"resources":[{"path":["images/"]}]}', options)), /Available resources/);
  assert.doesNotMatch(view({ ...model, options: [], message: 'Could not list resource paths.' }), /Available resources/);

  const draft = new MetadataDraft(text);
  const before = draft.text();
  let listingIssues: string[] = [];
  view(model, (resources, issues) => { draft.update({ resources }); listingIssues = issues; });
  assert.equal(draft.text(), before);
  const add = buttons.find((button) => button['aria-label'] === 'Add resource images/');
  const remove = buttons.find((button) => button['aria-label'] === 'Remove resource existing');
  assert.ok(add);
  assert.ok(remove);
  assert.equal(add.disabled, false);
  await add.onclick();
  assert.deepEqual(JSON.parse(draft.text()).resources, [
    { name: 'existing', title: 'Existing', path: 'existing.csv' },
    { name: 'images', path: 'images/' },
  ]);
  assert.deepEqual(listingIssues, ['Not listed in resources: notes<img>.txt']);
  const updated = resourceFormModel(draft.text(), options);
  const after = view(updated);
  assert.match(after, /aria-label="Resource 2"/);
  assert.match(after, /Title\s+is required/);
  assert.ok(!buttons.some((button) => button['aria-label'] === 'Add resource images/'));
  assert.ok(buttons.some((button) => button['aria-label'] === 'Add resource notes<img>.txt'));
  await remove.onclick();
  assert.deepEqual(JSON.parse(draft.text()).resources, [{ name: 'images', path: 'images/' }], 'retaining a removed row must not leave it in the JSON draft');
  assert.deepEqual(listingIssues, ['Not listed in resources: existing.csv', 'Not listed in resources: notes<img>.txt']);

  view({ ...model, rows: Array.from({ length: MAX_RESOURCE_ROWS }, () => model.rows[0]) });
  const limited = buttons.find((button) => button['aria-label'] === 'Add resource images/');
  assert.ok(limited?.disabled);
  await limited.onclick();
});
