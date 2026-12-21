<script lang="ts">
  import Broom from "@lucide/svelte/icons/broom";
  import MoonStar from "@lucide/svelte/icons/moon-star";
  import Plus from "@lucide/svelte/icons/plus";
  import RefreshCw from "@lucide/svelte/icons/refresh-cw";
  import Trash2 from "@lucide/svelte/icons/trash-2";
  import TriangleAlert from "@lucide/svelte/icons/triangle-alert";
  import MemoryList from "$lib/components/explorer/MemoryList.svelte";
  import TagFilter from "$lib/components/explorer/TagFilter.svelte";
  import Alert from "$lib/components/ui/alert.svelte";
  import AlertDescription from "$lib/components/ui/alert-description.svelte";
  import Button from "$lib/components/ui/button.svelte";
  import Checkbox from "$lib/components/ui/checkbox.svelte";
  import SearchInput from "$lib/components/ui/search-input.svelte";
  import { useI18n } from "$lib/i18n/context.svelte";
  import type { MemoriesExplorer } from "$lib/stores/memories-explorer.svelte";
  import { GAP, ICON, ICON_SM, PAGE_TOOLBAR, STACK } from "$lib/ui/styles";
  import { cn } from "$lib/utils";

  let { explorer }: { explorer: MemoriesExplorer } = $props();
  const i18n = useI18n();
</script>

<div class={cn(PAGE_TOOLBAR, "@container/memories")}>
  <div
    class="grid grid-cols-[4rem_minmax(0,1fr)] items-center gap-2 @min-[26rem]/memories:grid-cols-[9rem_minmax(0,1fr)] @min-[38rem]/memories:grid-cols-[9rem_minmax(0,1fr)_auto]"
  >
    <TagFilter
      tags={explorer.tags}
      value={explorer.selectedTags}
      allLabel={i18n.t("opt-all-tags")}
      filterLabel={i18n.t("btn-filter")}
      clearLabel={i18n.t("btn-filter-clear")}
      searchPlaceholder={i18n.t("placeholder-filter")}
      renameLabel={i18n.t("btn-rename-tag")}
      saveLabel={i18n.t("btn-save-tag-label")}
      onRename={explorer.renameTag}
      onChange={explorer.onTagFilterChange}
    />

    <div class="min-w-0">
      <SearchInput
        id="search-input"
        class="w-full"
        placeholder={i18n.t("placeholder-search")}
        bind:value={explorer.searchInput}
        showClear={explorer.isSearching || !!explorer.searchInput}
        onClear={explorer.clearSearch}
        onSearch={explorer.performSearch}
        onkeydown={(e) => e.key === "Enter" && explorer.performSearch()}
      />
    </div>

    <div
      class="col-span-full grid grid-cols-[repeat(5,2.5rem)] justify-between gap-2 @min-[38rem]/memories:col-span-1 @min-[64rem]/memories:grid-cols-[8rem_12rem_8rem_7.5rem_2.5rem]"
    >
      {#each [{ key: "btn-cleanup", icon: Broom, run: explorer.maintenance.runCleanup }, { key: "btn-deduplicate", icon: RefreshCw, run: explorer.maintenance.runDeduplication }, { key: "btn-trash", icon: Trash2, run: explorer.maintenance.openTrash }, { key: "btn-dreaming", icon: MoonStar, run: explorer.maintenance.runDreaming, busy: explorer.maintenance.dreamingBusy }] as action (action.key)}
        {@const label = i18n.t(action.key)}
        <Button
          type="button"
          variant="outline"
          class="px-0"
          aria-label={label}
          title={label}
          disabled={action.busy}
          onclick={action.run}
        >
          <action.icon class={ICON_SM} aria-hidden="true" />
          <span class="hidden @min-[64rem]/memories:inline">{label}</span>
        </Button>
      {/each}
      <Button
        variant="default"
        size="icon"
        aria-label={i18n.t("btn-add-memory")}
        title={i18n.t("btn-add-memory")}
        onclick={() => (explorer.editor.addOpen = true)}
      >
        <Plus class={ICON} aria-hidden="true" />
      </Button>
    </div>
  </div>
</div>

{#if explorer.maintenance.migrationNeeded}
  <Alert variant="destructive" class={STACK}>
    <TriangleAlert aria-hidden="true" />
    <AlertDescription class={STACK}>
      <p>{explorer.maintenance.migrationMessage || i18n.t("migration-mismatch")}</p>
      <label class={cn("flex items-start text-sm", GAP)}>
        <Checkbox
          checked={explorer.maintenance.migrationConfirmed}
          onCheckedChange={(v) => (explorer.maintenance.migrationConfirmed = v === true)}
          class="mt-0.5"
        />
        <span>{i18n.t("migration-understand")}</span>
      </label>
      <div class={cn("flex flex-wrap", GAP)}>
        <Button
          variant="destructive"
          size="sm"
          disabled={!explorer.maintenance.migrationConfirmed}
          onclick={() => explorer.maintenance.runMigration("fresh-start")}
        >
          {i18n.t("btn-fresh-start")}
        </Button>
        <Button
          variant="secondary"
          size="sm"
          disabled={!explorer.maintenance.migrationConfirmed}
          onclick={() => explorer.maintenance.runMigration("re-embed")}
        >
          {i18n.t("btn-reembed")}
        </Button>
      </div>
    </AlertDescription>
  </Alert>
{/if}

<MemoryList
  memories={explorer.memories}
  selectedIds={explorer.selectedIds}
  currentPage={explorer.currentPage}
  totalPages={explorer.totalPages}
  totalItems={explorer.totalItems}
  isSearching={explorer.isSearching}
  loading={explorer.loadingMemories}
  error={explorer.memoriesError}
  onSelect={explorer.onSelect}
  onSelectAllPage={explorer.selectAllCurrentPage}
  onDeselectAll={explorer.deselectAll}
  onBulkDelete={explorer.bulkDelete}
  onPageChange={(delta) => {
    const next = explorer.currentPage + delta;
    explorer.currentPage = next;
    void explorer.loadMemories({ page: next });
  }}
  onPin={explorer.pinMemory}
  onUnpin={explorer.unpinMemory}
  onEdit={explorer.editor.openEdit}
  onDeleteMemory={explorer.deleteMemory}
  onDeletePrompt={explorer.deletePrompt}
  onTagsChange={explorer.updateMemoryTags}
  knownTags={explorer.editor.knownTags}
/>
