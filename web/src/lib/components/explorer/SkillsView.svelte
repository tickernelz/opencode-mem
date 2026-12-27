<script lang="ts">
  import ScrollText from "@lucide/svelte/icons/scroll-text";
  import type { ManagedSkillDraft, SkillsStore } from "$lib/stores/skills.svelte";
  import Button from "$lib/components/ui/button.svelte";
  import SkillReviewDialog from "./SkillReviewDialog.svelte";
  import Badge from "$lib/components/ui/badge.svelte";
  import EmptyState from "$lib/components/ui/empty-state.svelte";
  import MemoryActions from "$lib/components/explorer/MemoryActions.svelte";
  import { useI18n } from "$lib/i18n/context.svelte";
  import { formatDate } from "$lib/format";
  import { CARD_TITLE } from "$lib/memory-display";
  import { CARD_PAD, GAP, GAP_TIGHT, STACK, STACK_TIGHT, SURFACE_CARD } from "$lib/ui/styles";
  import { cn } from "$lib/utils";

  let { store }: { store: SkillsStore } = $props();
  let review = $state<ManagedSkillDraft | null>(null);
  const { skills, filteredSkills: filtered, loading, drafts, draftsFailed } = $derived(store);
  const byId = $derived(new Map(drafts.map((draft) => [draft.id, draft])));
  const query = $derived(store.searchInput.trim().toLowerCase());
  const visible = $derived(
    drafts.filter((draft) => `${draft.id} ${draft.description}`.toLowerCase().includes(query))
  );

  const i18n = useI18n();
</script>

{#snippet reviewButton(draft: ManagedSkillDraft)}
  <Button size="sm" variant="outline" disabled={loading} onclick={() => (review = draft)}>
    {i18n.t("draft-review")}
  </Button>
{/snippet}

<div class={cn(STACK, "min-h-32")}>
  <section class={STACK_TIGHT}>
    <h2 class="font-semibold">{i18n.t("draft-section")}</h2>
    {#if draftsFailed}
      <Button variant="outline" disabled={loading} onclick={store.loadSkills}>
        {i18n.t("draft-retry")}
      </Button>
    {:else if !visible.length}
      <EmptyState>{i18n.t(loading ? "loading-init" : "draft-empty")}</EmptyState>
    {/if}
    {#each visible as draft (draft.id)}
      <div class={cn(SURFACE_CARD, CARD_PAD, STACK_TIGHT)}>
        <div class={cn("flex flex-wrap items-center", GAP)}>
          <h3 class={cn(CARD_TITLE, "wrap-anywhere")}>{draft.id}</h3>
          <Badge variant="outline">#{draft.revision} · {draft.source}</Badge>
          {#if draft.deleted}<Badge variant="secondary">{i18n.t("draft-deleted")}</Badge>{/if}
          {#if draft.publishedRevision !== null}
            <Badge variant="secondary">
              {i18n.t("draft-published", { revision: draft.publishedRevision })}
            </Badge>
          {/if}
          {@render reviewButton(draft)}
        </div>
        <p class="text-sm wrap-anywhere">{draft.description}</p>
      </div>
    {/each}
  </section>
  <h2 class="font-semibold">{i18n.t("tab-skills")}</h2>
  {#if loading && skills.length === 0}
    <EmptyState>{i18n.t("loading-init")}</EmptyState>
  {:else if skills.length === 0}
    <div class={cn("flex flex-col items-center py-10 text-muted-foreground", GAP)}>
      <ScrollText class="size-8" aria-hidden="true" />
      <p class="text-sm">{i18n.t("skill-empty")}</p>
    </div>
  {:else if filtered.length === 0}
    <EmptyState>{i18n.t("skill-empty")}</EmptyState>
  {:else}
    <div class={STACK_TIGHT}>
      {#each filtered as skill (skill.id)}
        <div class={cn(SURFACE_CARD, CARD_PAD, STACK_TIGHT)}>
          <div class={cn("flex items-center", GAP)}>
            <div class={cn("flex min-w-0 flex-1 items-center", GAP)}>
              <h3 class={cn(CARD_TITLE, "min-w-0")}>
                <span class="truncate">{skill.name}</span>
              </h3>
              {#if !skill.enabled}
                <Badge variant="secondary" class="shrink-0">{i18n.t("skill-disabled")}</Badge>
              {/if}
              {#if skill.autoinvoke}
                <Badge variant="outline" class="shrink-0 text-[10px]">auto</Badge>
              {/if}
            </div>
            {#if byId.has(skill.id)}
              {@render reviewButton(byId.get(skill.id)!)}
            {:else if !(skill.id.startsWith("agent-") && (loading || draftsFailed))}
              <MemoryActions
                id={skill.id}
                showPin={false}
                onEdit={() => store.openEdit(skill)}
                onDelete={store.deleteSkill}
              />
            {/if}
          </div>
          {#if skill.description}
            <p class="text-sm">{skill.description}</p>
          {/if}
          <div class={cn("flex items-center text-xs text-muted-foreground", GAP_TIGHT)}>
            <span>{formatDate(skill.updatedAt, i18n.language)}</span>
          </div>
        </div>
      {/each}
    </div>
  {/if}
</div>

{#if review}
  <SkillReviewDialog draft={review} onUpdate={store.updateDraft} onClose={() => (review = null)} />
{/if}
