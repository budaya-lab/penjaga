import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { svelte } from '@sveltejs/vite-plugin-svelte';
import { createServer } from 'vite';
import type { GithubDatasetList } from '../src/lib/github-datasets.ts';

test('GitHub page distinguishes pending, successful and failed listing requests', async (t) => {
  const directory = await fs.mkdtemp(join(tmpdir(), 'steward-github-loading-'));
  t.after(() => fs.rm(directory, { recursive: true, force: true }));
  const app = fileURLToPath(new URL('../', import.meta.url));
  const server = await createServer({
    root: app, configFile: false, publicDir: false, logLevel: 'error', cacheDir: directory,
    server: { middlewareMode: true, watch: null, ws: false },
    resolve: { alias: { $lib: join(app, 'src/lib') } },
    plugins: [{
      name: 'github-loading-boundaries', enforce: 'pre',
      resolveId(id) {
        if (id.endsWith('/server/github-datasets.ts') || id === 'virtual:listings') return '\0listings';
        if (id === '$app/paths' || id === '$app/navigation') return '\0navigation';
      },
      load(id) {
        if (id === '\0navigation') return `
          export function resolve(route) { return route; }
          export async function goto() {}
        `;
        if (id === '\0listings') return `
          export const pending = [];
          export class GithubBrowseError extends Error {
            constructor(status, message) { super(message); this.status = status; }
          }
          export function listGithubDatasets(owner, page) {
            const request = Promise.withResolvers();
            pending.push({ ...request, owner, page });
            return request.promise;
          }
        `;
      },
    }, svelte({ configFile: false })],
  });
  t.after(() => server.close());
  type Result = { owner: string; page: number; listing: Promise<{ datasets: GithubDatasetList['datasets']; hasNext: boolean; message: string }> | null };
  const { load } = await server.ssrLoadModule('/src/routes/github/+page.server.ts') as {
    load: (event: { url: URL; setHeaders: (headers: Record<string, string>) => void }) => Result;
  };
  const service = await server.ssrLoadModule('virtual:listings') as {
    pending: { owner: string; page: number; resolve: (result: GithubDatasetList) => void; reject: (cause: Error) => void }[];
    GithubBrowseError: new (status: number, message: string) => Error;
  };
  const { render } = await server.ssrLoadModule('svelte/server');
  const { default: Page } = await server.ssrLoadModule('/src/routes/github/+page.svelte');
  const view = (data: Record<string, unknown>) => render(Page, { props: { data } }).body.replace(/<!--[\s\S]*?-->/g, '');
  const request = (search = '') => load({
    url: new URL(`http://localhost/github${search}`),
    setHeaders(headers) { assert.equal(headers['cache-control'], 'no-store'); },
  });

  const add = request();
  assert.equal(add.listing, null);
  assert.equal(service.pending.length, 0);

  const page = request('?owner=slow&page=2');
  assert.ok(page.listing instanceof Promise, 'The shell must return without waiting for GitHub.');
  const pending = view(page);
  assert.match(pending, /role="status"[^>]*>Loading datasets for slow/);
  assert.doesNotMatch(pending, /Internal Server Error|GitHub browsing unavailable|No ds-\* repositories|<table\b/);
  assert.equal(service.pending[0].owner, 'slow');
  assert.equal(service.pending[0].page, 2);
  service.pending[0].resolve({ owner: 'slow', page: 2, hasNext: true, datasets: [{
    repository: 'slow/ds-example', id: 1, name: 'ds-example', private: true, archived: false,
    sha: 'a'.repeat(40), status: 'valid', title: 'Supplied dataset', description: '',
    summary: { task: ['classification'], project: ['example'], stage: ['curated'], creators: ['Alice'] },
    issues: [], message: '', localNames: [], localError: null, cloneError: null,
  }] });
  const result = await page.listing;
  const ready = view({ ...page, listing: result });
  assert.match(ready, /<table\b/);
  assert.match(ready, /Supplied dataset/);
  assert.match(ready, /Alice/);
  assert.match(ready, />Next</);
  assert.doesNotMatch(ready, /Loading datasets for|GitHub browsing unavailable/);

  const denied = request('?owner=private');
  service.pending[1].reject(new service.GithubBrowseError(403, 'Check repository access and organization SSO.'));
  const deniedResult = await denied.listing;
  const deniedView = view({ ...denied, listing: deniedResult });
  assert.match(deniedView, /GitHub browsing unavailable/);
  assert.match(deniedView, /Check repository access and organization SSO/);
  assert.match(deniedView, /Retry loading datasets/);
  assert.doesNotMatch(deniedView, /Internal Server Error|No ds-\* repositories/);

  const logger = t.mock.method(console, 'error', () => {});
  const unexpected = request('?owner=broken');
  service.pending[2].reject(new Error('private path and credential details'));
  const unexpectedResult = await unexpected.listing;
  const failure = view({ ...unexpected, listing: unexpectedResult });
  assert.match(failure, /your saved account is retained/);
  assert.match(failure, /Retry loading datasets/);
  assert.doesNotMatch(failure, /Internal Server Error|private path|credential details/);
  assert.equal(logger.mock.callCount(), 1);
  assert.deepEqual(logger.mock.calls[0].arguments, ['GitHub dataset listing failed unexpectedly.']);

  const retry = request('?owner=broken');
  service.pending[3].resolve({ owner: 'broken', page: 1, datasets: [], hasNext: false });
  const retried = view({ ...retry, listing: await retry.listing });
  assert.match(retried, /No ds-\* repositories on this page/);
  assert.doesNotMatch(retried, /GitHub browsing unavailable|Loading datasets for/);
});
