import { json } from '@sveltejs/kit';
import { DatasetTextError } from '../../../../../lib/server/dataset-text.ts';
import { DatasetGitError, inspectDatasetPublish } from '../../../../../lib/server/dataset-git.ts';
import type { RequestHandler } from './$types';

// Explicit dialog inspection only. Passive Git status never scans repository files or contacts GitHub.
export const GET: RequestHandler = async ({ params }) => {
  try { return json(await inspectDatasetPublish(process.env.DATASET_ROOT, params.name)); }
  catch (cause) {
    if (cause instanceof DatasetGitError) return json({ status: 'error', message: cause.message }, { status: 409 });
    if (cause instanceof DatasetTextError && cause.status !== 500) return json({ status: 'error', message: cause.message }, { status: cause.status });
    console.error('Dataset publication inspection failed.');
    return json({ status: 'error', message: 'Could not inspect publication. Check Git and GitHub access, then retry.' }, { status: 500 });
  }
};
