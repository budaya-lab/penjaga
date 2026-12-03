<script lang="ts">
  import { onMount, onDestroy } from 'svelte';
  import { Button } from '$lib/components/ui/button/index.js';
  import * as Field from '$lib/components/ui/field/index.js';
  import { Textarea } from '$lib/components/ui/textarea/index.js';
  import { Input } from '$lib/components/ui/input/index.js';
  import { DEFAULT_COMMIT_MESSAGE, readDatasetBranch, readDatasetPublishPreview, requestDatasetCommit, type DatasetBranch, type DatasetPublishPreview } from '$lib/dataset-git.ts';

  let { saving, saveMessage, saveError, dirty, syncError, reloadUrl, commitUrl, gitUrl, branchState,
    metadataText, onsave, checksPending = false, hasIssues = false, committing = $bindable(false) }: {
    saving: boolean; saveMessage: string; saveError: string; dirty: boolean; syncError: string;
    reloadUrl: string; commitUrl?: string; gitUrl?: string; branchState?: DatasetBranch; metadataText: () => string;
    onsave: () => Promise<void>; checksPending?: boolean; hasIssues?: boolean; committing?: boolean;
  } = $props();
  const id = $props.id();
  let gitState = $derived(branchState);
  let refreshing = $state(false);
  let showDialog: (() => void) | undefined;
  let closeDialog: (() => void) | undefined;
  function connectDialog(element: HTMLDialogElement) {
    showDialog = () => element.showModal();
    closeDialog = () => element.close();
    return () => { showDialog = undefined; closeDialog = undefined; };
  }
  let message = $state(DEFAULT_COMMIT_MESSAGE);
  let commitMessage = $state('');
  let commitError = $state('');
  let publicationUrl = $state('');
  let inspecting = $state(false);
  let preview = $state<DatasetPublishPreview>();
  let owner = $state('');
  let previewRequest = 0;
  let statusRequest = 0;
  let canCommit = $derived(!!commitUrl && !saving && !committing && !refreshing && !inspecting && !dirty && !syncError && !checksPending && !hasIssues && gitState?.status === 'ready');
  let status = $derived.by(() => {
    if (saving) return 'Saving metadata…';
    if (committing) return 'Publishing saved changes to GitHub…';
    if (dirty || syncError) return 'Unsaved edits. Save before publishing.';
    if (checksPending) return 'Checking metadata before publishing…';
    if (hasIssues) return 'Resolve metadata checks before publishing. Save can still keep incomplete work locally.';
    if (refreshing) return 'Checking saved files and unpushed commits…';
    if (gitState?.status !== 'ready') return gitState?.message ?? 'Git status has not been checked.';
    if (gitState.changes.length) return `Saved changes in ${gitState.changes.join(' and ')} need a commit.`;
    if (gitState.ahead) return `${gitState.ahead} local commit${gitState.ahead === 1 ? '' : 's'} ready to push.`;
    return 'Publish to GitHub inspects all repository changes and handles branch setup.';
  });

  onMount(() => { if (gitUrl) void refreshGit(); });
  onDestroy(() => { statusRequest++; previewRequest++; });

  async function refreshGit() {
    if (!gitUrl) return;
    const request = ++statusRequest;
    refreshing = true;
    try {
      const response = await fetch(gitUrl, { cache: 'no-store' });
      if (!response.ok) throw new Error('Git status request failed');
      const state = readDatasetBranch(await response.json());
      if (request === statusRequest) gitState = state;
    } catch (cause) {
      console.error('Dataset Git status request failed.', cause instanceof Error ? cause.name : 'Unknown error');
      if (request === statusRequest) gitState = { status: 'unavailable', message: 'Could not check Git status. Use Check Git to retry.' };
    } finally { if (request === statusRequest) refreshing = false; }
  }

  async function save() {
    commitMessage = '';
    commitError = '';
    publicationUrl = '';
    await onsave();
    await refreshGit();
  }

  function openCommit() {
    if (!canCommit) return;
    showDialog?.();
    void inspectPublish();
  }

  async function inspectPublish() {
    if (!commitUrl) return;
    const request = ++previewRequest;
    inspecting = true;
    preview = undefined;
    commitError = '';
    try {
      const response = await fetch(`${commitUrl}/preview`, { cache: 'no-store' });
      const value: unknown = await response.json();
      if (!response.ok) throw new Error(value && typeof value === 'object' && 'message' in value && typeof value.message === 'string' ? value.message : 'Could not inspect publication.');
      if (request === previewRequest) {
        preview = readDatasetPublishPreview(value);
        if (!owner || preview.kind === 'pr') owner = preview.owner;
      }
    } catch (cause) {
      if (request === previewRequest) commitError = cause instanceof Error ? cause.message : 'Could not inspect publication.';
    } finally { if (request === previewRequest) inspecting = false; }
  }

  async function commit() {
    if (!canCommit || !preview || !message.trim()) return;
    committing = true;
    commitMessage = '';
    commitError = '';
    try {
      const value = await requestDatasetCommit(commitUrl!, metadataText, message, preview, owner);
      if (value.status === 'error') {
        commitError = value.message;
        preview = undefined;
        return;
      }
      commitMessage = value.message;
      publicationUrl = value.url ?? '';
      gitState = { status: 'ready', branch: value.branch, changes: [], ahead: 0 };
      closeDialog?.();
    } catch (cause) {
      console.error('Dataset commit request failed.', cause instanceof Error ? cause.name : 'Unknown error');
      commitError = 'The result could not be confirmed. Inspect publication again; local commits and any created repository or PR are kept for retry.';
      preview = undefined;
    } finally {
      await refreshGit();
      committing = false;
    }
  }
</script>

<div class="sticky bottom-0 flex flex-col gap-2 border-t bg-background py-3" aria-busy={saving || committing} data-dataset-submitting={committing}>
  <div class="flex flex-wrap items-center gap-2 text-sm text-muted-foreground">
    <p>Branch: {#if gitState?.status === 'ready'}<code class="wrap-anywhere">{gitState.branch}</code>{:else}Unavailable{/if}</p>
    <Button type="button" variant="ghost" size="sm" disabled={!gitUrl || refreshing || saving || committing} onclick={refreshGit}>{refreshing ? 'Checking Git…' : 'Check Git'}</Button>
  </div>
  <p role="status" aria-live="polite" class="text-sm">{status}</p>
  {#if saveMessage}<p class="text-sm text-muted-foreground">{saveMessage}</p>{/if}
  {#if saveError}<p role="alert" class="text-sm text-destructive">{saveError}</p>{/if}
  <div class="flex flex-wrap items-center gap-2">
    <Button type="button" disabled={saving || committing || !!syncError || !dirty} onclick={save}>Save changes</Button>
    <Button type="button" variant="outline" disabled={!canCommit} onclick={openCommit}>
      {committing ? 'Publishing…' : 'Publish to GitHub'}
    </Button>
    <Button type="button" variant="outline" disabled>Reset form</Button>
    <Button href={reloadUrl} variant="ghost" data-sveltekit-reload>Reload file</Button>
  </div>
  {#if commitMessage && !dirty}
    <p role="status" class="text-sm">{commitMessage}
      {#if publicationUrl}<Button href={publicationUrl} variant="link" size="sm" target="_blank" rel="noopener noreferrer">Open on GitHub</Button>{/if}
    </p>
  {/if}
</div>

<dialog {@attach connectDialog} aria-labelledby={`${id}-title`} aria-describedby={`${id}-scope`}
  oncancel={(event) => { if (committing) event.preventDefault(); }}
  class="m-auto w-full max-w-lg rounded-lg border bg-background p-6 text-foreground shadow-lg backdrop:bg-foreground/20">
  <form onsubmit={(event) => { event.preventDefault(); void commit(); }} class="flex flex-col gap-4" aria-busy={committing}>
    <h2 id={`${id}-title`} class="font-heading text-xl font-semibold">Publish to GitHub</h2>
    <p id={`${id}-scope`} class="text-sm text-muted-foreground">Publish all tracked changes and nonignored new files, including existing local commits. Ignore rules do not remove tracked files or history. You decide what belongs in this repository. This does not create a release or submit to the portal.</p>
    {#if inspecting}<p role="status" class="text-sm">Inspecting repository files and GitHub…</p>{/if}
    {#if preview}
      {#if preview.kind === 'create'}
        <Field.Field>
          <Field.Label for={`${id}-owner`}>GitHub owner *</Field.Label>
          <Input id={`${id}-owner`} bind:value={owner} maxlength={39} pattern={"[A-Za-z0-9]([A-Za-z0-9\\-]{0,37}[A-Za-z0-9])?"} disabled={committing} required />
          <Field.Description>Your GitHub username, or an organization where you can create repositories. Always private.</Field.Description>
        </Field.Field>
        <p class="text-sm">Create <strong>{owner}/{preview.repository.split('/')[1]}</strong> privately and publish <code>main</code>.</p>
      {:else}
        <p class="text-sm"><strong>{preview.private ? 'Private' : 'Public'} repository: {preview.repository}</strong>. Steward handles <code>{preview.branch}</code> and opens or updates its PR.</p>
      {/if}
      {#if preview.changes.length}
        <ul class="max-h-48 overflow-auto pl-5 text-sm list-disc">{#each preview.changes as path (path)}<li><code class="wrap-anywhere">{path}</code></li>{/each}</ul>
      {:else}<p class="text-sm">No working-file changes. Existing commits or PRs will be checked.</p>{/if}
    {/if}
    <Field.Field>
      <Field.Label for={`${id}-message`}>Commit message *</Field.Label>
      <Textarea id={`${id}-message`} bind:value={message} rows={4} maxlength={200} disabled={committing} required />
    </Field.Field>
    {#if commitError}<p role="alert" class="text-sm text-destructive">{commitError}</p>{/if}
    <div class="flex flex-wrap justify-end gap-2">
      <Button type="button" variant="ghost" disabled={committing} onclick={() => closeDialog?.()}>Cancel</Button>
      {#if !preview && !inspecting}<Button type="button" variant="outline" disabled={committing} onclick={inspectPublish}>Retry inspection</Button>{/if}
      <Button type="submit" disabled={!canCommit || !preview || !message.trim()}>{committing ? 'Publishing…' : 'Publish to GitHub'}</Button>
    </div>
  </form>
</dialog>

<style>
  :global(body:has([data-dataset-submitting="true"])),
  :global(body:has([data-dataset-submitting="true"]) *) { cursor: wait !important; }
</style>
