import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { svelte } from '@sveltejs/vite-plugin-svelte';
import { createServer } from 'vite';

test('shows a named success confirmation, numbered PR link and publication warning', async (t) => {
  const directory = await fs.mkdtemp(join(tmpdir(), 'steward-portal-confirmation-'));
  t.after(() => fs.rm(directory, { recursive: true, force: true }));
  const app = fileURLToPath(new URL('../', import.meta.url));
  const server = await createServer({
    root: app, configFile: false, publicDir: false, logLevel: 'error', cacheDir: directory,
    server: { middlewareMode: true, watch: null, ws: false },
    resolve: { alias: { $lib: join(app, 'src/lib') } },
    plugins: [svelte({ configFile: false })],
  });
  t.after(() => server.close());
  const { render } = await server.ssrLoadModule('svelte/server');
  const { default: Confirmation } = await server.ssrLoadModule('/src/lib/components/portal-confirmation.svelte');
  const html = render(Confirmation, { props: { result: {
    status: 'submitted', url: 'https://github.com/budaya-lab/data-portal/pull/53',
    message: 'Portal PR prepared. Publication still requires review and merge.',
  } } }).body.replace(/<!--[\s\S]*?-->/g, '');
  assert.match(html, /role="status"/);
  assert.match(html, /aria-live="polite"/);
  assert.match(html, /Successfully submitted portal PR #53/);
  assert.match(html, /Publication still requires review and merge/);
  assert.match(html, /href="https:\/\/github\.com\/budaya-lab\/data-portal\/pull\/53"/);
  assert.match(html, /Review PR #53 on GitHub/);
});
