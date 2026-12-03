import { fail, redirect } from '@sveltejs/kit';
import { resolve } from '$app/paths';
import { createDataset, DatasetCreateError } from '../../../lib/server/dataset-create.ts';
import type { Actions } from './$types';

/** A small, native form POST; reject before any template or dataset writes. */
async function datasetName(request: Request): Promise<string> {
  const reader = request.body?.getReader();
  if (!reader) throw new DatasetCreateError('Supply a dataset name.', 400);
  const chunks: Uint8Array[] = [];
  let size = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      size += value.byteLength;
      if (size > 1024) throw new RangeError('Creation form exceeds the 1 KiB limit.');
      chunks.push(value);
    }
  } finally { reader.releaseLock(); }
  const fields = new URLSearchParams(new TextDecoder('utf-8', { fatal: true }).decode(Buffer.concat(chunks)));
  if ([...fields.keys()].length !== 1 || !fields.has('name')) throw new DatasetCreateError('Supply only one dataset name.', 400);
  return fields.get('name')!;
}

export const actions = {
  default: async ({ request, url }) => {
    if (request.headers.get('origin') !== url.origin) return fail(403, { name: '', message: 'Forbidden' });
    if (request.headers.get('content-type')?.split(';')[0].trim().toLowerCase() !== 'application/x-www-form-urlencoded')
      return fail(415, { name: '', message: 'Submit the dataset creation form.' });
    let name = '';
    try {
      name = await datasetName(request);
      await createDataset(process.env.DATASET_ROOT, name);
    } catch (cause) {
      if (cause instanceof RangeError) return fail(413, { name, message: cause.message });
      if (cause instanceof TypeError) return fail(400, { name, message: 'Supply a valid UTF-8 creation form.' });
      if (cause instanceof DatasetCreateError) {
        if (cause.status === 500) console.error('Dataset creation failed.');
        return fail(cause.status, { name, message: cause.message });
      }
      console.error('Dataset creation failed unexpectedly.');
      return fail(500, { name, message: 'Could not create the dataset. Check the local configuration and retry.' });
    }
    redirect(303, `${resolve('/datasets/[name]', { name })}?view=metadata`);
  },
} satisfies Actions;
