import assert from 'node:assert/strict';
import { test } from 'node:test';
import policy from '@penjaga/validator/policy' with { type: 'json' };
import { resourceDefaults, changeResourcePath, resourceFieldEdits, resourceFormModel, resourceDraftIssues, unlistedResources, resourceCandidate, availableResources, resourceListingIssues } from '../src/lib/resource-fields.ts';
import { MetadataDraft } from '../src/lib/metadata-draft.ts';
import { draftIssues } from '../src/lib/draft-checks.ts';
import { createResourceCounter } from '../src/lib/resource-counter.ts';

const options = [{ path: 'items.csv', kind: 'file' as const }, { path: 'images.v2', kind: 'directory' as const }];

test('finds unlisted root items, accepting directory paths with or without a trailing slash', () => {
  assert.deepEqual(unlistedResources([], options), options);
  assert.deepEqual(unlistedResources(['items.csv'], options), [options[1]]);
  assert.deepEqual(unlistedResources(['items.csv', 'images.v2'], options), []);
  assert.deepEqual(unlistedResources(['items.csv', 'images.v2/'], options), []);
  assert.deepEqual(unlistedResources([null, '', '../items.csv', 'images.v2/nested.json'], options), options);
  assert.deepEqual(unlistedResources(['items.csv'], []), []);
});

test('unlisted items follow resource path edits and row removal without mutating inputs', () => {
  const paths = ['items.csv', 'images.v2/'];
  const before = structuredClone(options);
  assert.deepEqual(unlistedResources(paths, options), []);
  paths[0] = 'other.csv';
  assert.deepEqual(unlistedResources(paths, options), [options[0]]);
  paths.pop();
  assert.deepEqual(unlistedResources(paths, options), options);
  paths.push('items.csv', 'images.v2/');
  assert.deepEqual(unlistedResources(paths, options), []);
  assert.deepEqual(options, before);
});

test('available resources retain removed nested and excluded entries without discovering new nested paths', () => {
  const rows = [
    { id: 0, fields: { name: 'all', path: 'sources/', title: 'All sources', format: '' } },
    { id: 1, fields: { name: 'subset', path: 'sources/subset/', title: 'Selected sources', format: '' }, removed: true },
    { id: 2, fields: { name: 'buckets', path: 'buckets.csv', title: 'Summary', format: 'csv' }, removed: true },
    { id: 3, fields: { name: '', path: '', title: '', format: '' }, removed: true },
  ];
  const rootOptions = [{ path: 'sources', kind: 'directory' as const }, { path: 'input.csv', kind: 'file' as const }];
  const before = structuredClone(rows);
  const available = availableResources(rows, rootOptions);
  assert.deepEqual(available, [
    { key: 1, id: 1, fields: rows[1].fields },
    { key: 2, id: 2, fields: rows[2].fields },
    { key: 'input.csv', id: undefined, fields: { name: 'input', path: 'input.csv', title: '', format: 'csv' } },
  ]);
  assert.deepEqual(resourceListingIssues(available), [
    'Not listed in resources: sources/subset/',
    'Not listed in resources: buckets.csv',
    'Not listed in resources: input.csv',
  ]);
  assert.deepEqual(resourceListingIssues([]), []);
  rows[0] = { ...rows[0], removed: true };
  const removedRoot = availableResources(rows, rootOptions);
  assert.equal(removedRoot.filter((item) => item.fields.path === 'sources/').length, 1, 'keep the known root row, not a fresh default');
  assert.equal(removedRoot[0].fields.title, 'All sources');
  rows[1].removed = false;
  assert.ok(!availableResources(rows, rootOptions).some((item) => item.id === 1));
  assert.deepEqual(availableResources(before, []), available.slice(0, 2), 'known removals need no filesystem listing');
});

test('candidate defaults leave titles blank and enter the JSON draft only when added', () => {
  const draft = new MetadataDraft('{"resources":[]}');
  const file = resourceCandidate({ path: 'items.CSV', kind: 'file' });
  const directory = resourceCandidate({ path: 'images.v2', kind: 'directory' });
  assert.deepEqual(file, { name: 'items', path: 'items.CSV', title: '', format: 'csv' });
  assert.deepEqual(directory, { name: 'images.v2', path: 'images.v2/', title: '', format: '' });
  assert.deepEqual(JSON.parse(draft.text()).resources, []);
  draft.update({ resources: [{ id: 200, fields: file }, { id: 201, fields: directory }] });
  assert.deepEqual(JSON.parse(draft.text()).resources, [
    { name: 'items', path: 'items.CSV', format: 'csv' },
    { name: 'images.v2', path: 'images.v2/' },
  ]);
  assert.ok(draftIssues(draft.text()).includes('resource title is required'));
});

test('derives basename and final extension, leaving directory format empty', () => {
  assert.deepEqual(resourceDefaults('folder/observations.CSV'), { name: 'observations', format: 'csv' });
  assert.deepEqual(resourceDefaults('archive.tar.gz'), { name: 'archive.tar', format: 'gz' });
  assert.deepEqual(resourceDefaults('images.v2/', 'directory'), { name: 'images.v2', format: '' });
  assert.deepEqual(resourceDefaults('README'), { name: 'README', format: '' });
  assert.deepEqual(resourceDefaults(''), { name: '', format: '' });
});

test('path changes update defaults but preserve manual name/title/format edits', () => {
  const fields = { name: 'items', path: 'items.csv', title: 'Supplied title', format: 'csv' };
  assert.deepEqual(changeResourcePath(fields, 'new.json', options), { ...fields, name: 'new', path: 'new.json', format: 'json' });
  assert.deepEqual(changeResourcePath({ ...fields, name: 'custom', format: 'custom' }, 'new.json', options),
    { ...fields, name: 'custom', path: 'new.json', format: 'custom' });
  assert.deepEqual(changeResourcePath(fields, 'images.v2/', options), { ...fields, name: 'images.v2', path: 'images.v2/', format: '' });
});

test('prefills supplied strings without hiding missing metadata behind display-only defaults', () => {
  const model = resourceFormModel(JSON.stringify({ resources: [
    { path: 'items.csv', title: ' Items ' },
    { name: 'custom', path: 'images.v2', title: 'Images', format: 'invalid-for-directory', count: 999 },
    { name: '', path: ['one.csv', 'two.csv'], title: 4, format: {} },
    null,
  ] }), options);
  assert.deepEqual(model.required, policy.resource.requiredFields);
  assert.deepEqual(model.rows[0], { name: '', path: 'items.csv', title: ' Items ', format: '' });
  assert.deepEqual(model.rows[1], { name: 'custom', path: 'images.v2', title: 'Images', format: '' });
  assert.deepEqual(model.rows[2], { name: '', path: null, title: null, format: null });
  assert.deepEqual(model.rows[3], { name: null, path: null, title: null, format: null });
  assert.equal(JSON.stringify(model).includes('999'), false);
  assert.ok(model.message.includes('unsupported'));
  assert.deepEqual(resourceFormModel('{}', options).rows, []);
  assert.deepEqual(resourceFormModel('{broken', options).rows, []);
  assert.ok(resourceFormModel('{"resources":{}}', options).message);
});

test('selecting an uncountable JSON path synchronizes its generated name and format before counting', async () => {
  const draft = new MetadataDraft(JSON.stringify({ name: 'example', title: 'Example', description: 'Description',
    keywords: ['task:example', 'project:example', 'stage:master'], resources: [] }));
  const blank = { name: '', title: '', path: '', format: '' };
  const fields = changeResourcePath(blank, 'settings.json', []);
  let edits = resourceFieldEdits({ name: null, title: null, path: null, format: null }, fields, 'path');
  edits = resourceFieldEdits(edits, { ...fields, title: 'Settings' }, 'title');
  draft.update({ resources: [{ id: 200, fields: edits }] });
  const beforeCount = draft.text();
  assert.deepEqual(JSON.parse(beforeCount).resources, [{ name: 'settings', path: 'settings.json', format: 'json', title: 'Settings' }]);
  assert.deepEqual(draftIssues(beforeCount), []);
  const counter = createResourceCounter('/count', async () => new Response(JSON.stringify({ status: 'unsupported', message: 'JSON is not an array.' })));
  assert.equal((await counter('settings.json'))?.status, 'unsupported');
  assert.equal(draft.text(), beforeCount);
  assert.equal(Object.hasOwn(JSON.parse(draft.text()).resources[0], 'count'), false);
});

test('path edits retain manual name/format overrides; unrelated edits do not accept defaults', () => {
  const untouched = { name: null, title: null, path: null, format: null };
  const current = { name: 'custom', title: 'Title', path: 'old.csv', format: 'custom' };
  const changed = changeResourcePath(current, 'settings.json', []);
  assert.deepEqual(resourceFieldEdits(untouched, changed, 'path'),
    { name: 'custom', title: null, path: 'settings.json', format: 'custom' });
  assert.deepEqual(resourceFieldEdits(untouched, changed, 'title'), { ...untouched, title: 'Title' });
  const folder = changeResourcePath(current, 'images.v2/', options);
  assert.deepEqual(resourceFieldEdits(untouched, folder, 'path'),
    { name: 'custom', title: null, path: 'images.v2/', format: '' });
});

test('draft resource checks reuse shared policy, including required titles and duplicate names', () => {
  const valid = { name: 'items', path: 'items.csv', title: 'Items', format: 'csv' };
  assert.deepEqual(resourceDraftIssues([valid]), []);
  assert.ok(resourceDraftIssues([{ ...valid, title: '' }]).includes('resource title is required'));
  assert.ok(resourceDraftIssues([{ ...valid, name: 'Upper Case' }]).includes('each resource needs a valid lowercase name'));
  assert.ok(resourceDraftIssues([valid, valid]).includes('resource names must be unique: items'));
  assert.ok(resourceDraftIssues([{ ...valid, path: '../outside.csv' }]).some((issue) => issue.includes('safe')));
  assert.ok(resourceDraftIssues([]).includes('resources must contain at least one resource'));
});
