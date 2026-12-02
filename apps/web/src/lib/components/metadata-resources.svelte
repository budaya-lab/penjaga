<script lang="ts">
    import { tick } from "svelte";
    import type { DraftRow } from "$lib/draft-checks.ts";
    import MetadataResourceRow from "$lib/components/metadata-resource-row.svelte";
    import { Button } from "$lib/components/ui/button/index.js";
    import * as Field from "$lib/components/ui/field/index.js";
    import { Input } from "$lib/components/ui/input/index.js";
    import { createResourceCounter } from "$lib/resource-counter.ts";
    import {
        MAX_RESOURCE_ROWS,
        resourceFieldEdits,
        availableResources,
        resourceListingIssues,
        type ResourceFields,
        type ResourceModel,
    } from "$lib/resource-fields.ts";

    let { model, countUrl, onedit }: {
        model: ResourceModel;
        countUrl: string;
        onedit: (rows: DraftRow<ResourceFields>[], issues: string[]) => void;
    } = $props();
    const untouched = (): ResourceFields => ({ name: null, path: null, title: null, format: null });
    type Row = { id: number; fields: ResourceFields; edits: ResourceFields; removed?: boolean };
    let rows = $derived<Row[]>(
        model.rows.map((fields, id) => ({ id, fields, edits: untouched() })),
    );
    let activeRows = $derived(rows.filter((row) => !row.removed));
    let available = $derived(availableResources(rows, model.message ? [] : model.options));
    let nextId = MAX_RESOURCE_ROWS;
    let counter = $derived(createResourceCounter(countUrl));
    let container = $state<HTMLFieldSetElement | null>(null);
    let addButton = $state<HTMLButtonElement | null>(null);
    let announcement = $state("");
    const uid = $props.id();
    const candidateControls = [
        { key: "name", label: "Name" },
        { key: "path", label: "Path" },
        { key: "title", label: "Title" },
        { key: "format", label: "Format" },
    ] as const;

    function report() {
        onedit(
            rows.filter((row) => !row.removed).map((row) => ({ id: row.id, fields: row.edits })),
            resourceListingIssues(availableResources(rows, model.message ? [] : model.options)),
        );
    }

    function update(id: number, fields: ResourceFields, edited?: keyof ResourceFields) {
        rows = rows.map((row) => row.id !== id ? row : {
            ...row, fields,
            edits: edited ? resourceFieldEdits(row.edits, fields, edited) : row.edits,
        });
        if (edited) report();
    }

    async function add(fields: ResourceFields = { name: "", path: "", title: "", format: "" }, restoreId?: number) {
        if (rows.filter((row) => !row.removed).length >= MAX_RESOURCE_ROWS) return;
        const id = restoreId ?? nextId++;
        rows = restoreId === undefined
            ? [...rows, { id, fields, edits: { ...fields } }]
            : rows.map((row) => row.id === id ? { ...row, removed: false } : row);
        report();
        announcement = "Resource added.";
        await tick();
        container
            ?.querySelector<HTMLInputElement>(`input[name="resource-${id}-${fields.path ? "title" : "path"}"]`)
            ?.focus();
    }

    async function remove(id: number) {
        const index = rows.filter((row) => !row.removed).findIndex((row) => row.id === id);
        rows = rows.map((row) => row.id === id ? { ...row, removed: true } : row);
        report();
        announcement = "Resource removed.";
        await tick();
        const input = container
            ?.querySelectorAll<HTMLInputElement>('input[name$="-path"]')
            .item(Math.min(index, rows.filter((row) => !row.removed).length - 1));
        if (input) input.focus();
        else addButton?.focus();
    }
</script>

<Field.Set
    id="root/resources"
    aria-label="Resources"
    class="scroll-mt-28 gap-4"
    bind:ref={container}
>
    <Field.Legend class="mb-2">Resources</Field.Legend>
    <Field.Description class="text-xs">
        Choose a dataset-relative path. Root files and folders are suggested.
        Counts are read-only: CSV/TSV data rows, JSON array items, JSONL records
        or files recursively in a folder. Choosing a path fills Name and Format
        and updates the JSON draft, even when the resource cannot be counted.
    </Field.Description>
    {#if model.message}<p role="status" class="text-sm wrap-anywhere">
            {model.message}
        </p>{/if}
    <Field.Group class="gap-4">
        {#each activeRows as row, index (row.id)}
            <MetadataResourceRow
                id={row.id}
                position={index + 1}
                fields={row.fields}
                options={model.options}
                required={model.required}
                {counter}
                onchange={(fields, edited) => update(row.id, fields, edited)}
                onremove={() => remove(row.id)}
            />
        {:else}<p class="text-sm text-muted-foreground">
                No resources yet.
            </p>{/each}
    </Field.Group>
    <div>
        <Button
            type="button"
            variant="outline"
            size="sm"
            bind:ref={addButton}
            onclick={() => add()}
            disabled={activeRows.length >= MAX_RESOURCE_ROWS}>Add a resource</Button
        >
    </div>
    {#if available.length}
        <Field.Set aria-label="Available resources" class="gap-4">
            <Field.Legend>Available resources</Field.Legend>
            <Field.Description class="text-xs">
                These files and folders are not currently listed. They are not in the JSON draft until added.
            </Field.Description>
            <Field.Group class="gap-4">
                {#each available as item, index (item.key)}
                    {@const fields = item.fields}
                    <Field.Set aria-label={`Available resource ${fields.path}`} class="gap-3">
                        <Field.Group class="grid gap-3 sm:grid-cols-6 lg:grid-cols-[minmax(0,1fr)_minmax(0,1fr)_minmax(0,1.3fr)_5rem_6rem_auto]">
                            {#each candidateControls as control (control.key)}
                                <Field.Field>
                                    <Field.Label for={`${uid}-candidate-${index}-${control.key}`}>{control.label}</Field.Label>
                                    <Input
                                        id={`${uid}-candidate-${index}-${control.key}`}
                                        value={fields[control.key] ?? ""}
                                        readonly
                                    />
                                </Field.Field>
                            {/each}
                            <Field.Field>
                                <Field.Label for={`${uid}-candidate-${index}-count`}>Count</Field.Label>
                                <output id={`${uid}-candidate-${index}-count`} class="flex min-h-8 items-center text-xs text-muted-foreground">Not counted</output>
                            </Field.Field>
                            <Field.Field>
                                <Field.Label for={`${uid}-candidate-${index}-add`} aria-hidden="true" class="pointer-events-none hidden sm:flex">&#160;</Field.Label>
                                <Button
                                    id={`${uid}-candidate-${index}-add`}
                                    type="button"
                                    variant="outline"
                                    size="sm"
                                    aria-label={`Add resource ${fields.path}`}
                                    onclick={() => add(fields, item.id)}
                                    disabled={activeRows.length >= MAX_RESOURCE_ROWS}>Add</Button
                                >
                            </Field.Field>
                        </Field.Group>
                    </Field.Set>
                {/each}
            </Field.Group>
        </Field.Set>
    {/if}
    <span role="status" class="sr-only">{announcement}</span>
</Field.Set>
