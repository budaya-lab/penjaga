<script lang="ts">
    import { onMount } from "svelte";
    import { goto } from "$app/navigation";
    import CircleAlertIcon from "@lucide/svelte/icons/circle-alert";
    import FileQuestionIcon from "@lucide/svelte/icons/file-question-mark";
    import FolderIcon from "@lucide/svelte/icons/folder";
    import PlusIcon from "@lucide/svelte/icons/plus";
    import UserRoundIcon from "@lucide/svelte/icons/user-round";
    import XIcon from "@lucide/svelte/icons/x";
    import { asset, resolve } from "$app/paths";
    import { page } from "$app/state";
    import { githubAccounts } from "$lib/github-accounts.ts";
    import * as Sidebar from "$lib/components/ui/sidebar/index.js";

    const sidebar = Sidebar.useSidebar();
    const views = [
        { label: "All datasets", status: "all", icon: FolderIcon },
        { label: "Metadata issues", status: "issues", icon: CircleAlertIcon },
        { label: "Unavailable", status: "unavailable", icon: FileQuestionIcon },
    ];
    const activeOwner = $derived(
        page.route.id?.startsWith("/github")
            ? page.params.owner ?? page.url.searchParams.get("owner")
            : null,
    );

    onMount(() => githubAccounts.load());

    function removeOwner(owner: string) {
        if (
            githubAccounts.remove(owner) &&
            activeOwner?.toLowerCase() === owner.toLowerCase()
        ) {
            void goto(resolve("/github"));
        }
    }
</script>

<Sidebar.Root variant="inset" collapsible="offcanvas">
    <Sidebar.Header class="p-4">
        <a
            href={resolve("/")}
            data-sveltekit-reload
            class="flex items-center gap-3 py-2 focus-visible:outline-2 focus-visible:outline-ring"
        >
            <img src={asset("favicon.png")} alt="" class="size-9" />
            <span class="flex flex-col gap-0.5">
                <span class="font-heading text-xl font-semibold">Penjaga</span>
                <span class="text-xs text-muted-foreground"
                    >Dataset Steward</span
                >
            </span>
        </a>
    </Sidebar.Header>
    <Sidebar.Content>
        <Sidebar.Group>
            <Sidebar.GroupLabel>Workspace</Sidebar.GroupLabel>
            <Sidebar.GroupContent>
                <nav aria-label="Dataset views">
                    <Sidebar.Menu>
                        {#each views as view (view.status)}
                            {@const active =
                                page.route.id === "/" &&
                                (page.url.searchParams.get("status") ??
                                    "all") === view.status}
                            <Sidebar.MenuItem>
                                <Sidebar.MenuButton isActive={active}>
                                    {#snippet child({ props })}
                                        <a
                                            {...props}
                                            href={view.status === "all"
                                                ? resolve("/")
                                                : `${resolve("/")}?status=${view.status}`}
                                            aria-current={active
                                                ? "page"
                                                : undefined}
                                            data-sveltekit-reload
                                            onclick={() =>
                                                sidebar.setOpenMobile(false)}
                                        >
                                            <view.icon aria-hidden="true" />
                                            <span>{view.label}</span>
                                        </a>
                                    {/snippet}
                                </Sidebar.MenuButton>
                            </Sidebar.MenuItem>
                        {/each}
                    </Sidebar.Menu>
                </nav>
            </Sidebar.GroupContent>
        </Sidebar.Group>
        <Sidebar.Group>
            <Sidebar.GroupLabel>GitHub</Sidebar.GroupLabel>
            <Sidebar.GroupContent>
                <nav aria-label="GitHub accounts">
                    <Sidebar.Menu>
                        {#each $githubAccounts.owners as owner (owner)}
                            {@const active = activeOwner?.toLowerCase() === owner.toLowerCase()}
                            <Sidebar.MenuItem>
                                <Sidebar.MenuButton isActive={active}>
                                    {#snippet child({ props })}
                                        <a
                                            {...props}
                                            href={resolve(`/github?${new URLSearchParams({ owner })}`)}
                                            aria-current={active ? "page" : undefined}
                                            data-sveltekit-reload
                                            onclick={() => sidebar.setOpenMobile(false)}
                                        >
                                            <UserRoundIcon aria-hidden="true" />
                                            <span>{owner}</span>
                                        </a>
                                    {/snippet}
                                </Sidebar.MenuButton>
                                <Sidebar.MenuAction
                                    type="button"
                                    aria-label={`Remove ${owner} from sidebar`}
                                    title={`Remove ${owner} from sidebar`}
                                    onclick={() => removeOwner(owner)}
                                >
                                    <XIcon aria-hidden="true" />
                                </Sidebar.MenuAction>
                            </Sidebar.MenuItem>
                        {/each}
                        <Sidebar.MenuItem>
                            <Sidebar.MenuButton isActive={page.route.id === "/github" && !activeOwner}>
                                {#snippet child({ props })}
                                    <a
                                        {...props}
                                        href={resolve("/github")}
                                        aria-current={page.route.id === "/github" && !activeOwner ? "page" : undefined}
                                        data-sveltekit-reload
                                        onclick={() => sidebar.setOpenMobile(false)}
                                    >
                                        <PlusIcon aria-hidden="true" />
                                        <span>Add account</span>
                                    </a>
                                {/snippet}
                            </Sidebar.MenuButton>
                        </Sidebar.MenuItem>
                    </Sidebar.Menu>
                </nav>
                {#if $githubAccounts.error}
                    <p role="alert" class="px-2 py-2 text-xs leading-relaxed text-destructive">
                        {$githubAccounts.error}
                    </p>
                {/if}
            </Sidebar.GroupContent>
        </Sidebar.Group>
    </Sidebar.Content>
    <Sidebar.Footer class="p-5">
        <p class="text-xs leading-relaxed text-muted-foreground">
            Local workspace.<br />Files stay in your dataset folders.
        </p>
    </Sidebar.Footer>
</Sidebar.Root>
