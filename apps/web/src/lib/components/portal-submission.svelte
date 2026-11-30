<script lang="ts">
    import { onMount } from "svelte";
    import DatasetPanel from "$lib/components/dataset-panel.svelte";
    import PortalConfirmation from "$lib/components/portal-confirmation.svelte";
    import PortalDiff from "$lib/components/portal-diff.svelte";
    import PortalSourceGap from "$lib/components/portal-source-gap.svelte";
    import * as Alert from "$lib/components/ui/alert/index.js";
    import { Button } from "$lib/components/ui/button/index.js";
    import {
        isPortalStep,
        type PortalPreview,
        type PortalResult,
        type PortalSourceDifference,
        type PortalStep,
        readPortalResponse,
    } from "$lib/portal.ts";

    let {
        endpoint,
        metadataUrl,
        blocked = false,
    }: { endpoint: string; metadataUrl: string; blocked?: boolean } = $props();
    let preview = $state.raw<PortalPreview | null>(null);
    let difference = $state.raw<PortalSourceDifference | null>(null);
    let pending = $state<"preview" | "submit" | null>(null);
    let busy = $derived(pending !== null);
    let error = $state("");
    let errorStep = $state<PortalStep>("preview");
    let failedChecks = $state.raw<string[]>([]);
    let result = $state.raw<Extract<
        PortalResult,
        { status: "submitted" | "unchanged" }
    > | null>(null);
    let pushedVerified = $derived(
        !!preview ||
            !!result ||
            (!!error &&
                ["dependencies", "validation", "push", "pr"].includes(
                    errorStep,
                )),
    );
    const failures: Record<PortalStep, { title: string; next: string }> = {
        source: {
            title: "Could not check the GitHub version",
            next: "Check the dataset branch and your GitHub access, then check again. No unverified metadata will be submitted.",
        },
        preview: {
            title: "Could not prepare the catalogue preview",
            next: "The catalogue preview is not ready. Correct the issue below, then check again; unfinished managed-clone work is kept.",
        },
        dependencies: {
            title: "Portal setup did not finish",
            next: "The portal tools could not be installed. Check network access and pnpm, then check again.",
        },
        validation: {
            title: "The proposed portal change failed its checks",
            next: "The saved metadata is on GitHub, but the portal rejected the proposed catalogue change. This attempt did not push it. The check details need review; saving again will not fix that.",
        },
        push: {
            title: "The portal proposal push was not confirmed",
            next: "Your dataset metadata is ready. The local portal proposal commit is kept; retrying reuses it rather than making another commit.",
        },
        pr: {
            title: "The portal PR could not be confirmed",
            next: "The proposal branch may already be pushed. Retry to find or update the existing PR; no automatic merge takes place.",
        },
    };

    onMount(() => {
        void request("preview");
    });

    async function request(action: "preview" | "submit") {
        if (busy || blocked || (action === "submit" && !preview)) return;
        pending = action;
        error = "";
        failedChecks = [];
        result = null;
        if (action === "preview") {
            preview = null;
            difference = null;
        }
        try {
            const response = await fetch(endpoint, {
                method: "POST",
                headers: { "content-type": "application/json" },
                body: JSON.stringify(
                    action === "preview"
                        ? { action }
                        : {
                              action,
                              revision: preview?.revision,
                              confirmed: true,
                          },
                ),
            });
            const value: unknown = await response.json();
            if (!response.ok) {
                if (
                    value !== null &&
                    typeof value === "object" &&
                    "message" in value &&
                    typeof value.message === "string"
                ) {
                    errorStep =
                        "step" in value && isPortalStep(value.step)
                            ? value.step
                            : action === "submit"
                              ? "validation"
                              : "preview";
                    error = value.message;
                    if ("checks" in value && Array.isArray(value.checks))
                        failedChecks = value.checks
                            .filter(
                                (check): check is string =>
                                    typeof check === "string" &&
                                    /^scripts\/[a-z0-9-]{1,80}\.test\.(?:ts|mjs)$/.test(
                                        check,
                                    ),
                            )
                            .slice(0, 8);
                    if (errorStep === "source" || errorStep === "preview")
                        preview = null;
                    return;
                }
                throw new Error(
                    "The portal returned an unreadable error. Check again before submitting.",
                );
            }
            const data = readPortalResponse(value);
            if (data.status === "needs-push") {
                difference = data.source;
                preview = null;
            } else if (data.status === "preview") {
                preview = data.preview;
                difference = null;
            } else {
                result = data;
                preview = null;
                difference = null;
            }
        } catch (cause) {
            errorStep = action === "submit" ? "pr" : "preview";
            error =
                cause instanceof Error
                    ? cause.message
                    : "The request could not be confirmed. Check the local server, then check again.";
        } finally {
            pending = null;
        }
    }
</script>

<div data-portal-submitting={pending === "submit"} data-form-style="outlined">
    <DatasetPanel
        title="Portal submission"
        description="Save locally, publish to GitHub, then review the portal change. Nothing is merged automatically."
        {busy}
    >
        {#snippet actions()}
            <Button
                type="button"
                variant="outline"
                disabled={busy || blocked}
                onclick={() => request("preview")}
            >
                {pending === "preview"
                    ? "Checking…"
                    : difference || error
                      ? "Check again"
                      : "Refresh preview"}
            </Button>
        {/snippet}
        {#if result?.status === "submitted"}<PortalConfirmation {result} />{/if}
        <ol
            aria-label="Portal submission readiness"
            class="flex list-decimal flex-col gap-2 pl-5 text-sm"
        >
            <li>
                <strong>Save metadata:</strong>
                {blocked
                    ? "Action needed — there are unsaved or unresolved edits."
                    : "Saved on disk."}
            </li>
            <li>
                <strong>Publish to GitHub:</strong>
                {blocked
                    ? "Waiting for Save."
                    : difference
                      ? `Action needed — ${difference.branch} has different metadata.`
                      : pushedVerified
                        ? "Verified for this preview."
                        : busy
                          ? "Checking the pushed branch…"
                          : "Not verified yet."}
            </li>
            <li>
                <strong>Review portal PR:</strong>
                {result?.status === "submitted"
                    ? "PR created or updated. Review it on GitHub."
                    : result?.status === "unchanged"
                      ? "No catalogue changes needed."
                      : difference || blocked
                        ? "Waiting for the saved metadata to be pushed."
                        : preview
                          ? preview.changed
                              ? "Ready for your review below."
                              : "No catalogue changes needed."
                          : error
                            ? "Blocked — see the step below."
                            : "Preparing the catalogue preview."}
            </li>
        </ol>
        {#if blocked}
            <Alert.Root>
                <Alert.Title
                    >Save your edits before checking the portal</Alert.Title
                >
                <Alert.Description
                    >Return to Metadata, resolve any incomplete input, and save.
                    Then choose Publish to GitHub if Git shows changes.</Alert.Description
                >
            </Alert.Root>
            <Button href={metadataUrl} variant="outline">Open metadata</Button>
        {:else if difference}
            <PortalSourceGap source={difference} {metadataUrl} />
        {/if}
        {#if error}
            <Alert.Root variant="destructive">
                <Alert.Title>{failures[errorStep].title}</Alert.Title>
                <Alert.Description>
                    <p>{failures[errorStep].next}</p>
                    <p>{error}</p>
                    {#if failedChecks.length}<ul class="list-disc pl-5">
                            {#each failedChecks as check (check)}<li>
                                    Failed check: <code>{check}</code>
                                </li>{/each}
                        </ul>{/if}
                </Alert.Description>
            </Alert.Root>
            {#if errorStep === "source"}<Button
                    href={metadataUrl}
                    variant="outline">Check metadata and branch</Button
                >{/if}
        {/if}
        {#if busy}<p role="status" class="text-sm">
                {pending === "submit"
                    ? "Validating the portal change, then pushing its proposal and creating the PR…"
                    : "Reading the saved and pushed metadata, then preparing the portal preview…"}
            </p>{/if}
        {#if result?.status === "unchanged"}<p role="status" class="text-sm">
                {result.message}
            </p>{/if}
        {#if preview && !blocked}
            <h3 class="font-heading text-lg font-semibold">
                {preview.action === "add" ? "Add to portal" : "Update portal"}:
                review changes
            </h3>
            <dl class="grid grid-cols-[auto_1fr] gap-x-4 gap-y-1 text-sm">
                <dt class="text-muted-foreground">Repository</dt>
                <dd class="min-w-0 wrap-anywhere">{preview.repository}</dd>
                <dt class="text-muted-foreground">Branch</dt>
                <dd class="min-w-0 wrap-anywhere">{preview.branch}</dd>
                <dt class="text-muted-foreground">Pushed commit</dt>
                <dd>{preview.sha.slice(0, 8)}</dd>
            </dl>
            <section
                aria-label="Portal content"
                class="flex min-w-0 flex-col gap-2"
            >
                <h4 class="font-heading text-lg font-semibold wrap-anywhere">
                    {String(preview.after.name ?? "")}
                </h4>
                <p class="text-sm text-muted-foreground wrap-anywhere">
                    {String(preview.after.namespace ?? "")} / {String(
                        preview.after.slug ?? "",
                    )}
                </p>
                <p class="whitespace-pre-wrap wrap-anywhere">
                    {String(preview.after.description ?? "")}
                </p>
            </section>
            <PortalDiff before={preview.before} after={preview.after} />
            {#if preview.bucketSummary}
                <section
                    aria-label="Public bucket summary preview"
                    class="flex flex-col gap-2 rounded-md border p-3"
                >
                    <h4 class="font-heading text-base font-semibold">
                        Public bucket summary
                    </h4>
                    <p class="text-sm">
                        Release {preview.bucketSummary.release} →
                        <code>{preview.bucketSummary.path}</code>
                    </p>
                    <p class="text-sm">
                        This file will be public, including for restricted
                        datasets. Review its labels and counts.
                    </p>
                    {#if preview.bucketSummary.total > preview.bucketSummary.rows.length}
                        <p class="text-sm">
                            Showing the first {preview.bucketSummary.rows
                                .length} of {preview.bucketSummary.total} rows; the
                            full validated CSV will be included.
                        </p>
                    {/if}
                    <div class="max-w-full overflow-x-auto rounded-md border">
                        <table class="w-full text-left text-sm">
                            <caption class="sr-only"
                                >First {preview.bucketSummary.rows.length} rows from
                                the public bucket summary</caption
                            >
                            <thead
                                ><tr
                                    ><th scope="col" class="p-2"
                                        >{preview.bucketSummary.labelColumn}</th
                                    ><th scope="col" class="p-2"
                                        >{preview.bucketSummary.valueColumn}</th
                                    ></tr
                                ></thead
                            >
                            <tbody
                                >{#each preview.bucketSummary.rows as row (row.label)}<tr
                                        class="border-t"
                                        ><th scope="row" class="p-2 font-normal"
                                            >{row.label}</th
                                        ><td class="p-2">{row.value}</td></tr
                                    >{/each}</tbody
                            >
                        </table>
                    </div>
                </section>
            {/if}
            <ul
                aria-label="Portal preview notes"
                class="list-disc pl-5 text-sm"
            >
                {#each preview.warnings as warning (warning)}<li>
                        {warning}
                    </li>{/each}
            </ul>
            {#if preview.changed}
                <div class="flex flex-wrap items-center gap-2 border-t pt-3">
                    <Button
                        type="button"
                        disabled={busy}
                        onclick={() => request("submit")}
                        >{pending === "submit"
                            ? "Submitting…"
                            : "Submit to the portal"}</Button
                    >
                </div>
            {:else}
                <p role="status" class="text-sm">
                    The portal already contains this metadata. No PR is needed.
                </p>
            {/if}
        {/if}
    </DatasetPanel>
</div>

<style>
    :global(body:has([data-portal-submitting="true"])),
    :global(body:has([data-portal-submitting="true"]) *) {
        cursor: wait !important;
    }
</style>
