import { error } from '@sveltejs/kit';
import { GithubBrowseError, listGithubDatasets } from '$lib/server/github-datasets.ts';
import type { PageServerLoad } from './$types';

export const load = (({ url, setHeaders }) => {
  setHeaders({ 'cache-control': 'no-store' });
  const owner = url.searchParams.get('owner') ?? '';
  const pageText = url.searchParams.get('page') ?? '1';
  if (!/^[1-9]\d{0,3}$/.test(pageText)) error(400, 'Choose a valid repository page.');
  const page = Number(pageText);
  if (!owner) return { owner, page: 1, listing: null };

  // Return the page shell immediately; pending GitHub work is not a failed page.
  const listing = listGithubDatasets(owner, page, process.env.DATASET_ROOT).then(
    (result) => ({ ...result, message: '' }),
    (cause: unknown) => {
      if (!(cause instanceof GithubBrowseError)) console.error('GitHub dataset listing failed unexpectedly.');
      return {
        datasets: [], hasNext: false,
        message: cause instanceof GithubBrowseError
          ? cause.message
          : 'Could not load GitHub datasets. Refresh to retry; your saved account is retained.',
      };
    },
  );
  return { owner, page, listing };
}) satisfies PageServerLoad;
