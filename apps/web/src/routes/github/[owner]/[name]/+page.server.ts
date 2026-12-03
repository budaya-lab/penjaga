import { error, fail, redirect } from '@sveltejs/kit';
import { resolve } from '$app/paths';
import { GithubBrowseError, readGithubDataset } from '$lib/server/github-datasets.ts';
import { cloneGithubDataset, GithubCloneError } from '$lib/server/github-clone.ts';
import type { GithubCloneInput } from '$lib/github-datasets.ts';
import type { Actions, PageServerLoad } from './$types';

export const load = (async ({ params, request, setHeaders }) => {
  if (request.method === 'GET') setHeaders({ 'cache-control': 'no-store' });
  try {
    return await readGithubDataset(params.owner, params.name, process.env.DATASET_ROOT);
  } catch (cause) {
    if (cause instanceof GithubBrowseError) error(cause.status, cause.message);
    error(500, 'Could not preview this GitHub dataset.');
  }
}) satisfies PageServerLoad;

async function cloneInput(request: Request, repository: string): Promise<GithubCloneInput | null> {
  const reader = request.body?.getReader();
  if (!reader) return null;
  const chunks: Uint8Array[] = [];
  let size = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      size += value.byteLength;
      if (size > 2048) {
        await reader.cancel();
        throw new RangeError('Clone request exceeds the 2 KiB limit.');
      }
      chunks.push(value);
    }
  } finally { reader.releaseLock(); }
  const fields = new URLSearchParams(new TextDecoder('utf-8', { fatal: true }).decode(Buffer.concat(chunks)));
  const expected = ['id', 'private', 'sha'];
  if ([...fields.keys()].length !== expected.length || expected.some((key) => fields.getAll(key).length !== 1)) return null;
  const id = fields.get('id')!;
  const privacy = fields.get('private');
  const sha = fields.get('sha')!;
  if (!/^[1-9]\d*$/.test(id) || !Number.isSafeInteger(Number(id)) || (privacy !== 'true' && privacy !== 'false') || !/^[0-9a-f]{40}$/.test(sha)) return null;
  return { repository, id: Number(id), private: privacy === 'true', sha };
}

export const actions = {
  default: async ({ params, request, url, setHeaders }) => {
    setHeaders({ 'cache-control': 'no-store' });
    if (request.headers.get('origin') !== url.origin) return fail(403, { message: 'Start the clone from this application.' });
    if (request.headers.get('content-type')?.split(';')[0].trim().toLowerCase() !== 'application/x-www-form-urlencoded') return fail(415, { message: 'Submit the clone form.' });
    let name: string;
    try {
      const input = await cloneInput(request, `${params.owner}/${params.name}`);
      if (!input) return fail(400, { message: 'Refresh the preview and use Clone locally.' });
      name = await cloneGithubDataset(process.env.DATASET_ROOT, input);
    } catch (cause) {
      if (cause instanceof RangeError) return fail(413, { message: 'Clone request exceeds the 2 KiB limit.' });
      if (cause instanceof TypeError) return fail(400, { message: 'Submit a valid UTF-8 clone request.' });
      if (cause instanceof GithubCloneError) return fail(cause.status, { message: cause.message });
      return fail(500, { message: 'Could not clone this repository. Refresh the preview and inspect the destination before retrying.' });
    }
    redirect(303, `${resolve('/datasets/[name]', { name })}?view=readme`);
  },
} satisfies Actions;
