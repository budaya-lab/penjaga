<script lang="ts">
  import { enhance } from '$app/forms';
  import { resolve } from '$app/paths';
  import ReadmeBody from '$lib/components/readme-body.svelte';
  import JsonSyntax from '$lib/components/json-syntax.svelte';
  import { highlightJson } from '$lib/json-highlight.ts';
  import { Button } from '$lib/components/ui/button/index.js';
  import * as Alert from '$lib/components/ui/alert/index.js';
  import DatasetStatus from '../../dataset-status.svelte';
  import type { PageProps } from './$types';
  let { data, form }: PageProps = $props();
  let pending = $state(false);
  let dataset = $derived(data.dataset);
  let tokens = $derived(highlightJson(data.text ?? ''));
  let canClone = $derived(Boolean(dataset.sha && data.destination && !dataset.localNames.length && !dataset.cloneError));
  let detailUrl = $derived(resolve('/github/[owner]/[name]', { owner: dataset.repository.split('/')[0], name: dataset.name }));
</script>

<svelte:head><title>{dataset.title || dataset.name} — GitHub — Penjaga</title></svelte:head>

<section aria-labelledby="remote-heading" class="flex min-w-0 flex-col gap-4">
  <header class="flex flex-wrap items-start justify-between gap-4">
    <div class="flex min-w-0 flex-col gap-2">
      <a href={resolve(`/github?${new URLSearchParams({ owner: dataset.repository.split('/')[0] })}`)} class="text-sm text-muted-foreground underline underline-offset-4" data-sveltekit-reload>GitHub datasets</a>
      <h1 id="remote-heading" class="font-heading text-3xl font-semibold wrap-anywhere">{dataset.title || dataset.name}</h1>
      <p class="text-sm text-muted-foreground wrap-anywhere">{dataset.repository}</p>
      {#if dataset.description}<p class="max-w-prose text-sm wrap-anywhere">{dataset.description}</p>{/if}
    </div>
    <div class="form-ui flex flex-wrap gap-2">
      <Button href={detailUrl} variant="outline" data-sveltekit-reload>Refresh preview</Button>
      {#each dataset.localNames as name (name)}<Button href={resolve('/datasets/[name]', { name })} data-sveltekit-reload>Open local{dataset.localNames.length > 1 ? `: ${name}` : ''}</Button>{/each}
    </div>
  </header>
  <DatasetStatus {dataset} />
  <p class="text-sm text-muted-foreground wrap-anywhere">Branch: <strong>main</strong>{#if dataset.sha} · Snapshot: <code>{dataset.sha}</code>{/if}</p>
  {#if dataset.status === 'no-main'}
    <Alert.Root><Alert.Title>No main branch</Alert.Title><Alert.Description>README, metadata preview and checkout require main. No default branch or other ref is substituted.</Alert.Description></Alert.Root>
  {/if}
  {#if dataset.message}<p class="text-sm text-muted-foreground">{dataset.message}</p>{/if}
  {#if dataset.issues.length}
    <section aria-labelledby="issues-heading" class="flex flex-col gap-2">
      <h2 id="issues-heading" class="font-heading text-lg font-semibold">Metadata issues</h2>
      <ul class="list-disc pl-5 text-sm">{#each dataset.issues as issue, index (index)}<li>{issue}</li>{/each}</ul>
    </section>
  {/if}
  <p class="text-xs leading-relaxed text-muted-foreground">Read-only preview of root README and datapackage.json at this snapshot. No resources, buckets or linked content are downloaded. Metadata checks do not establish resource availability or overall dataset quality.</p>
  {#if dataset.localError}<Alert.Root><Alert.Title>Local availability unresolved</Alert.Title><Alert.Description>{dataset.localError}</Alert.Description></Alert.Root>{/if}
  {#if dataset.cloneError && !dataset.localNames.length}<Alert.Root><Alert.Title>Clone unavailable</Alert.Title><Alert.Description>{dataset.cloneError}</Alert.Description></Alert.Root>{/if}
  {#if form?.message}<Alert.Root variant="destructive"><Alert.Title>Checkout not completed</Alert.Title><Alert.Description>{form.message} Refresh the preview before retrying.</Alert.Description></Alert.Root>{/if}
  {#if canClone}
    <section aria-labelledby="clone-heading" class="flex flex-col gap-3 rounded-md border p-4">
      <h2 id="clone-heading" class="font-heading text-lg font-semibold">Clone locally</h2>
      <dl class="grid min-w-0 gap-2 text-sm sm:grid-cols-[auto_1fr]">
        <dt class="text-muted-foreground">Repository</dt><dd class="wrap-anywhere">{dataset.repository} · {dataset.private ? 'Private' : 'Public'}</dd>
        <dt class="text-muted-foreground">Branch / snapshot</dt><dd class="wrap-anywhere">main · <code>{dataset.sha}</code></dd>
        <dt class="text-muted-foreground">Destination</dt><dd class="wrap-anywhere"><code>{data.destination}</code></dd>
      </dl>
      <p class="max-w-prose text-sm">This downloads tracked repository content into a new local folder. The clone is shallow: only the latest confirmed main commit, without historical files. Existing destinations are never overwritten.</p>
      <p class="max-w-prose text-xs leading-relaxed text-muted-foreground">Limits: 10,000 tree entries, depth 10, 1,024 UTF-8 bytes per path, 16 MiB per file and 64 MiB of tracked file content; each command has a 120-second timeout. Unsafe paths, symlinks and checkout filters (including LFS filters) are refused. LFS objects and submodule contents are not downloaded. Interrupted output is retained for inspection; retries cannot overwrite it.</p>
      <form method="POST" action={detailUrl} enctype="application/x-www-form-urlencoded" class="form-ui" aria-busy={pending} use:enhance={({ cancel }) => {
        if (pending) { cancel(); return; }
        pending = true;
        return async ({ update }) => {
          try { await update({ reset: false }); } finally { pending = false; }
        };
      }}>
        <input type="hidden" name="id" value={dataset.id} />
        <input type="hidden" name="private" value={String(dataset.private)} />
        <input type="hidden" name="sha" value={dataset.sha ?? ''} />
        <Button type="submit" disabled={pending}>{pending ? 'Cloning locally…' : 'Clone locally'}</Button>
      </form>
      <p role="status" aria-live="polite" class="text-sm text-muted-foreground">{pending ? 'Downloading and verifying the checkout. Keep this page open; do not submit again.' : ''}</p>
    </section>
  {/if}
  <section aria-labelledby="readme-heading" class="flex min-w-0 flex-col gap-3">
    <h2 id="readme-heading" class="font-heading text-xl font-semibold">README</h2>
    {#if data.readme && !data.readme.empty}
      {#if data.readme.template}<p class="text-sm text-muted-foreground">This README matches a known dataset template.</p>{/if}
      <ReadmeBody nodes={data.readme.nodes} />
    {:else}<p class="text-sm text-muted-foreground">{data.readmeMessage || 'No README is available at this snapshot.'}</p>{/if}
  </section>
  <section aria-labelledby="json-heading" class="flex min-w-0 flex-col gap-3">
    <h2 id="json-heading" class="font-heading text-xl font-semibold">datapackage.json</h2>
    {#if data.text !== null}<pre class="max-w-full overflow-auto rounded-md border bg-muted/30 p-4 text-xs leading-relaxed"><code><JsonSyntax {tokens} /></code></pre>
    {:else}<p class="text-sm text-muted-foreground">No metadata preview is available at this snapshot.</p>{/if}
  </section>
</section>
