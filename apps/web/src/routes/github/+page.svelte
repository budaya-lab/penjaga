<script lang="ts">
  import { goto } from '$app/navigation';
  import { resolve } from '$app/paths';
  import MetadataStatus from '$lib/components/metadata-status.svelte';
  import { Button } from '$lib/components/ui/button/index.js';
  import { Input } from '$lib/components/ui/input/index.js';
  import * as Field from '$lib/components/ui/field/index.js';
  import * as Empty from '$lib/components/ui/empty/index.js';
  import * as Alert from '$lib/components/ui/alert/index.js';
  import * as Table from '$lib/components/ui/table/index.js';
  import { Skeleton } from '$lib/components/ui/skeleton/index.js';
  import { githubAccounts } from '$lib/github-accounts.ts';
  import type { PageProps } from './$types';

  let { data }: PageProps = $props();
  let adding = $state(false);
  let navigationError = $state('');
  const columns = [
    { label: 'Task', key: 'task', width: 'w-32' },
    { label: 'Project', key: 'project', width: 'w-36' },
    { label: 'Stage', key: 'stage', width: 'w-28' },
    { label: 'Creators', key: 'creators', width: 'w-40' },
  ] as const;
  function pageUrl(page: number) {
    return `${resolve('/github')}?${new URLSearchParams({ owner: data.owner, page: String(page) })}`;
  }
  async function addAccount(event: SubmitEvent & { currentTarget: HTMLFormElement }) {
    event.preventDefault();
    if (adding) return;
    const owner = githubAccounts.add(String(new FormData(event.currentTarget).get('owner') ?? ''));
    if (!owner) return;
    adding = true;
    navigationError = '';
    try {
      await goto(resolve(`/github?${new URLSearchParams({ owner })}`));
    } catch {
      navigationError = 'Account saved, but its page could not open. Select the account in the sidebar to retry.';
    } finally {
      adding = false;
    }
  }
</script>

<svelte:head><title>{data.owner ? `${data.owner} datasets` : 'Add GitHub account'} — Penjaga</title></svelte:head>

<section aria-labelledby="github-heading" class="flex min-w-0 flex-col gap-4">
  <header class="flex flex-wrap items-start justify-between gap-4">
    <div class="flex min-w-0 flex-col gap-2">
      <h1 id="github-heading" class="font-heading text-3xl font-semibold wrap-anywhere">{data.owner || 'Add account'}</h1>
      <p class="max-w-prose text-sm leading-relaxed text-muted-foreground">
        {data.owner ? 'GitHub ds-* repositories accessible to your existing gh login. Previews always use main.' : 'Bookmark a GitHub account or organisation, not a new login. All accounts use the same existing gh login.'}
      </p>
    </div>
    {#if data.owner}<Button href={pageUrl(data.page)} variant="outline" data-sveltekit-reload>Refresh</Button>{/if}
  </header>
  {#if !data.owner}
    <form onsubmit={addAccount} class="form-ui">
      <Field.Group class="max-w-xl">
        <Field.Field>
          <Field.Label for="github-owner">GitHub account or organisation <span aria-hidden="true">*</span></Field.Label>
          <Input id="github-owner" name="owner" required pattern={String.raw`[A-Za-z0-9](?:[A-Za-z0-9\-]{0,37}[A-Za-z0-9])?`} maxlength={39} autocomplete="off" placeholder="Account or organisation" aria-describedby="github-access" disabled={!$githubAccounts.ready || adding} />
          <Field.Description id="github-access">Names are remembered in this browser profile for this app’s origin, including after app restarts. Only repositories accessible to your existing gh login are shown; organisation membership does not guarantee private access.</Field.Description>
        </Field.Field>
        <Field.Field orientation="horizontal"><Button type="submit" disabled={!$githubAccounts.ready || adding}>{adding ? 'Opening account…' : 'Add account'}</Button></Field.Field>
      </Field.Group>
    </form>
    {#if adding}<p role="status" class="text-sm text-muted-foreground">Opening the account. Your bookmark has been saved.</p>{/if}
    {#if navigationError}<Alert.Root variant="destructive"><Alert.Title>Account page unavailable</Alert.Title><Alert.Description>{navigationError}</Alert.Description></Alert.Root>{/if}
    <noscript><p class="text-sm text-muted-foreground">Adding accounts needs JavaScript and browser storage. Existing GitHub preview URLs remain available without JavaScript.</p></noscript>
  {:else}
    <p class="text-xs leading-relaxed text-muted-foreground">Browsing reads root metadata only, not resources or buckets. Metadata checks do not establish resource availability or overall dataset quality.</p>
    {#await data.listing}
      <div class="flex flex-col gap-4">
        <p role="status" class="text-sm text-muted-foreground">Loading datasets for {data.owner}… You can switch accounts while this loads.</p>
        <div aria-hidden="true" class="flex flex-col gap-2">
          <Skeleton class="h-10 w-full" />
          <Skeleton class="h-10 w-full" />
          <Skeleton class="h-10 w-full" />
        </div>
      </div>
    {:then listing}
    {#if listing?.message}
      <Alert.Root variant="destructive"><Alert.Title>GitHub browsing unavailable</Alert.Title><Alert.Description>{listing.message}</Alert.Description></Alert.Root>
      <Button href={pageUrl(data.page)} variant="outline" class="w-fit" data-sveltekit-reload>Retry loading datasets</Button>
    {:else if listing?.datasets.length}
      <div class="min-w-0 overflow-hidden rounded-md border">
        <Table.Root class="min-w-[88rem] table-fixed">
          <Table.Caption class="mt-0 border-t px-3 py-2 text-xs">Showing {listing.datasets.length} datasets on page {data.page}; summaries contain supplied metadata only.</Table.Caption>
          <Table.Header>
            <Table.Row>
              <Table.Head scope="col" class="w-56 h-9 px-3 py-2 normal-case tracking-normal">Dataset</Table.Head>
              <Table.Head scope="col" class="w-32 h-9 px-3 py-2 normal-case tracking-normal">Metadata</Table.Head>
              {#each columns as column (column.key)}
                <Table.Head scope="col" class="{column.width} h-9 px-3 py-2 normal-case tracking-normal">{column.label}</Table.Head>
              {/each}
              <Table.Head scope="col" class="w-28 h-9 px-3 py-2 normal-case tracking-normal">Branch</Table.Head>
              <Table.Head scope="col" class="w-32 h-9 px-3 py-2 normal-case tracking-normal">Visibility</Table.Head>
              <Table.Head scope="col" class="w-56 h-9 px-3 py-2 normal-case tracking-normal">Local availability</Table.Head>
            </Table.Row>
          </Table.Header>
          <Table.Body>
            {#each listing.datasets as dataset (dataset.id)}
              <Table.Row>
                <Table.Cell class="w-56 px-3 py-2">
                  <div class="flex min-w-0 flex-col gap-0.5">
                    <a href={resolve('/github/[owner]/[name]', { owner: data.owner, name: dataset.name })} class="block max-w-full whitespace-normal wrap-anywhere font-medium underline-offset-4 hover:underline focus-visible:outline-2 focus-visible:outline-ring" title={dataset.repository} data-sveltekit-reload>{dataset.name}</a>
                    <p class="whitespace-normal wrap-anywhere text-xs leading-relaxed text-muted-foreground">{dataset.title || (dataset.summary === null ? 'Unavailable' : 'Not supplied')}</p>
                  </div>
                </Table.Cell>
                <Table.Cell class="w-32 px-3 py-2">
                  <MetadataStatus dataset={dataset.status === 'valid'
                    ? { status: 'passed', issueCount: 0 }
                    : dataset.status === 'issues'
                      ? { status: 'issues', issueCount: dataset.issues.length }
                      : { status: 'unavailable', message: dataset.message }} />
                </Table.Cell>
                {#each columns as column (column.key)}
                  {@const value = dataset.summary === null ? 'Unavailable' : dataset.summary[column.key].join('; ') || 'Not supplied'}
                  <Table.Cell class="{column.width} whitespace-normal wrap-anywhere px-3 py-2" title={value}>{value}</Table.Cell>
                {/each}
                <Table.Cell class="w-28 whitespace-normal wrap-anywhere px-3 py-2">{dataset.sha ? 'main' : dataset.status === 'no-main' ? 'No main' : 'Unavailable'}</Table.Cell>
                <Table.Cell class="w-32 whitespace-normal wrap-anywhere px-3 py-2">
                  {dataset.private ? 'Private' : 'Public'}{#if dataset.archived}<span class="block text-xs text-muted-foreground">Archived</span>{/if}
                </Table.Cell>
                <Table.Cell class="w-56 whitespace-normal wrap-anywhere px-3 py-2">
                  <div class="flex min-w-0 flex-col items-start gap-1">
                    {#each dataset.localNames as name (name)}
                      <a href={resolve('/datasets/[name]', { name })} class="max-w-full wrap-anywhere underline underline-offset-4 focus-visible:outline-2 focus-visible:outline-ring" data-sveltekit-reload>Open local{dataset.localNames.length > 1 ? `: ${name}` : ''}</a>
                    {:else}
                      <span>{dataset.localError ? 'Unknown' : 'Not available locally'}</span>
                    {/each}
                    {#if dataset.localError}<p class="text-xs leading-snug text-muted-foreground">{dataset.localError}</p>{/if}
                    {#if dataset.cloneError && !dataset.localNames.length}<p class="text-xs leading-snug text-muted-foreground">{dataset.cloneError}</p>{/if}
                  </div>
                </Table.Cell>
              </Table.Row>
            {/each}
          </Table.Body>
        </Table.Root>
      </div>
    {:else}
      <Empty.Root class="border"><Empty.Header><Empty.Title>No ds-* repositories on this page</Empty.Title><Empty.Description>Pages include other repository names. Continue to the next page when available.</Empty.Description></Empty.Header></Empty.Root>
    {/if}
    <nav aria-label="Repository pages" class="form-ui flex flex-wrap items-center gap-3">
      {#if data.page > 1}<Button href={pageUrl(data.page - 1)} variant="outline" data-sveltekit-reload>Previous</Button>{/if}
      <span class="text-sm text-muted-foreground">Page {data.page}</span>
      {#if listing?.hasNext}<Button href={pageUrl(data.page + 1)} variant="outline" data-sveltekit-reload>Next</Button><span class="text-xs text-muted-foreground">More repositories may be available.</span>{/if}
    </nav>
    {:catch}
      <Alert.Root variant="destructive"><Alert.Title>Dataset loading interrupted</Alert.Title><Alert.Description>The connection ended before the datasets finished loading. Your saved account is retained.</Alert.Description></Alert.Root>
      <Button href={pageUrl(data.page)} variant="outline" class="w-fit" data-sveltekit-reload>Retry loading datasets</Button>
    {/await}
    <noscript><p class="text-sm text-muted-foreground">Enable JavaScript to load the dataset table. README and metadata preview URLs remain available without JavaScript.</p></noscript>
  {/if}
</section>
