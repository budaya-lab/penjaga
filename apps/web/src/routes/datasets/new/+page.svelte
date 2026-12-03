<script lang="ts">
    import { resolve } from "$app/paths";
    import { Button } from "$lib/components/ui/button/index.js";
    import * as Field from "$lib/components/ui/field/index.js";
    import { Input } from "$lib/components/ui/input/index.js";
    import type { PageProps } from "./$types";

    let { form }: PageProps = $props();
    let creating = $state(false);
</script>

<svelte:head>
    <title>New dataset — Penjaga</title>
</svelte:head>

<section aria-labelledby="create-heading" data-form-style="outlined" class="flex w-full max-w-3xl flex-col gap-4">
    <h1 id="create-heading" class="font-heading text-3xl font-semibold">New dataset</h1>
    <p class="max-w-prose text-sm leading-relaxed text-muted-foreground">
        Create a local folder from tpl-dataset, without example data or example metadata.
        You can describe the dataset in Metadata next. Nothing is published to GitHub.
    </p>
    <form method="POST" onsubmit={() => { creating = true; }} aria-busy={creating} class="flex flex-col gap-4">
        <Field.Group>
            <Field.Field data-invalid={!!form?.message}>
                <Field.Label for="dataset-name">Dataset name *</Field.Label>
                <Input id="dataset-name" name="name" value={form?.name ?? ""}
                    placeholder="ds-my-dataset" autocomplete="off" required maxlength={100}
                    pattern="ds-[a-z0-9]+(-[a-z0-9]+)*" readonly={creating}
                    aria-invalid={!!form?.message}
                    aria-describedby={form?.message ? "name-help create-error" : "name-help"} />
                <Field.Description id="name-help">
                    The exact folder name under DATASET_ROOT. Use lowercase letters, numbers and single hyphens, starting with ds-.
                </Field.Description>
            </Field.Field>
        </Field.Group>
        {#if form?.message}
            <p id="create-error" role="alert" class="text-sm text-destructive">{form.message}</p>
        {/if}
        <p class="max-w-prose text-sm text-muted-foreground">
            Git and network access are needed to cache the template on first use.
            No dataset scripts run and no dependencies are installed.
        </p>
        <div class="flex flex-wrap gap-2">
            <Button type="submit" disabled={creating}>{creating ? "Creating…" : "Create dataset"}</Button>
            <Button href={resolve("/")} variant="outline">Cancel</Button>
        </div>
        <p role="status" aria-live="polite" class="text-sm text-muted-foreground">{creating ? "Preparing the template and creating your local dataset…" : ""}</p>
    </form>
</section>
