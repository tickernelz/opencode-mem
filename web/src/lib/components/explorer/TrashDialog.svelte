<script lang="ts">
  import AppDialog from "$lib/components/ui/app-dialog.svelte";
  import Button from "$lib/components/ui/button.svelte";
  import { useI18n } from "$lib/i18n/context.svelte";
  import { GAP, STACK } from "$lib/ui/styles";
  import { cn } from "$lib/utils";

  export type TrashItem = {
    id: string;
    content: string;
    deletedAt: number;
    mergedInto?: string;
    supersededBy?: string;
    projectName?: string;
    containerTag: string;
  };

  let {
    open = $bindable(false),
    items = [],
    loading = false,
    error,
    onRestore,
    onClose,
  }: {
    open?: boolean;
    items?: TrashItem[];
    loading?: boolean;
    error?: string | null;
    onRestore: (id: string) => void | Promise<void>;
    onClose?: () => void;
  } = $props();

  const i18n = useI18n();
</script>

<AppDialog
  bind:open
  title={i18n.t("modal-trash-title")}
  class="sm:max-w-2xl"
  onOpenChange={(next) => {
    if (!next) onClose?.();
  }}
>
  {#if loading}
    <p class="text-muted-foreground text-sm">{i18n.t("loading-trash")}</p>
  {:else if error}
    <p role="alert" class="text-destructive">{error}</p>
  {:else if items.length === 0}
    <p class="text-muted-foreground text-sm">{i18n.t("empty-trash")}</p>
  {:else}
    <ul class={STACK}>
      {#each items as item (item.id)}
        <li class="rounded border p-3 [overflow-wrap:anywhere]">
          <p class="line-clamp-3 text-sm whitespace-pre-wrap">{item.content}</p>
          <div class={cn("text-muted-foreground mt-2 flex flex-wrap items-center text-xs", GAP)}>
            <span>{new Date(item.deletedAt).toLocaleString(i18n.language)}</span>
            {#if item.projectName}
              <span>{item.projectName}</span>
            {/if}
            {#if item.mergedInto}
              <span>{i18n.t("trash-merged-into", { id: item.mergedInto })}</span>
            {/if}
            {#if item.supersededBy}
              <span>{i18n.t("trash-superseded-by", { id: item.supersededBy })}</span>
            {/if}
            <Button type="button" size="sm" variant="outline" onclick={() => onRestore(item.id)}>
              {i18n.t("btn-restore")}
            </Button>
          </div>
        </li>
      {/each}
    </ul>
  {/if}
</AppDialog>
