import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { createServer } from 'vite';
import type { GithubCloneInput } from '../src/lib/github-datasets.ts';

test('one-click clone accepts the preview fields and rejects cross-origin, oversized and malformed requests', async (t) => {
  const directory = await fs.mkdtemp(join(tmpdir(), 'steward-github-action-'));
  t.after(() => fs.rm(directory, { recursive: true, force: true }));
  const app = fileURLToPath(new URL('../', import.meta.url));
  const server = await createServer({
    root: app, configFile: false, publicDir: false, logLevel: 'error', cacheDir: directory,
    server: { middlewareMode: true, watch: null, ws: false },
    resolve: { alias: { $lib: join(app, 'src/lib') } },
    plugins: [{
      name: 'github-action-boundaries',
      enforce: 'pre',
      resolveId(id) {
        if (id === '$app/paths') return '\0paths';
        if (id.endsWith('/server/github-clone.ts') || id === 'virtual:clone') return '\0clone';
      },
      load(id) {
        if (id === '\0paths') return `export function resolve(route, params) { return route.replace('[name]', params.name); }`;
        if (id === '\0clone') return `
          export const calls = [];
          export class GithubCloneError extends Error {}
          export async function cloneGithubDataset(root, input) { calls.push(input); return 'ds-example'; }
        `;
      },
    }],
  });
  t.after(() => server.close());
  const { actions } = await server.ssrLoadModule('/src/routes/github/[owner]/[name]/+page.server.ts') as {
    actions: { default: (event: {
      request: Request; params: { owner: string; name: string }; url: URL;
      setHeaders: (headers: Record<string, string>) => void;
    }) => Promise<{ status: number; data: { message: string } }> };
  };
  const { calls } = await server.ssrLoadModule('virtual:clone') as { calls: GithubCloneInput[] };
  const url = new URL('http://localhost:3000/github/example/ds-example');
  const fields = new URLSearchParams({ id: '42', private: 'true', sha: 'a'.repeat(40) });
  const submit = (body: BodyInit, headers: Record<string, string> = {}) => actions.default({
    request: new Request(url, { method: 'POST', body, headers: {
      origin: url.origin, 'content-type': 'application/x-www-form-urlencoded', ...headers,
    } }), params: { owner: 'example', name: 'ds-example' }, url, setHeaders() {},
  });
  assert.equal((await submit(fields, { origin: 'https://elsewhere.invalid' })).status, 403);
  assert.equal((await submit(fields, { 'content-type': 'multipart/form-data' })).status, 415);
  assert.equal((await submit('x'.repeat(2049))).status, 413);
  assert.equal((await submit(new Uint8Array([0xff]))).status, 400);
  for (const body of [
    new URLSearchParams({ private: 'true', sha: 'a'.repeat(40) }),
    new URLSearchParams({ ...Object.fromEntries(fields), confirmed: 'yes' }),
    new URLSearchParams({ ...Object.fromEntries(fields), id: '9007199254740992' }),
    new URLSearchParams({ ...Object.fromEntries(fields), private: 'yes' }),
    new URLSearchParams({ ...Object.fromEntries(fields), sha: 'invalid' }),
    `${fields}&id=43`, `${fields}&destination=outside`,
  ]) assert.equal((await submit(body)).status, 400);
  assert.deepEqual(calls, []);
  await assert.rejects(submit(fields), (cause: unknown) => {
    assert.ok(cause && typeof cause === 'object' && 'status' in cause && 'location' in cause);
    assert.equal(cause.status, 303);
    assert.equal(cause.location, '/datasets/ds-example?view=readme');
    return true;
  });
  assert.deepEqual(calls, [{ repository: 'example/ds-example', id: 42, private: true, sha: 'a'.repeat(40) }]);
});
