<script lang="ts">
  import DialogActions from "$lib/components/ui/dialog-actions.svelte";
  import {
    loadDraftHistory,
    type ManagedSkillDraft,
    type SkillsStore,
  } from "$lib/stores/skills.svelte";
  import AppDialog from "$lib/components/ui/app-dialog.svelte";
  import Button from "$lib/components/ui/button.svelte";
  import FormField from "$lib/components/ui/form-field.svelte";
  import Textarea from "$lib/components/ui/textarea.svelte";
  import { useI18n } from "$lib/i18n/context.svelte";
  import { GAP, STACK, STACK_FORM } from "$lib/ui/styles";
  import { cn } from "$lib/utils";

  let {
    draft,
    onUpdate,
    onClose,
  }: {
    draft: ManagedSkillDraft;
    onUpdate: SkillsStore["updateDraft"];
    onClose: () => void;
  } = $props();
  const i18n = useI18n();
  let edit = $state<{ description: string; content: string } | null>(null);
  let history = $state<Promise<ManagedSkillDraft[]> | null>(null);
  let busy = $state(false);
  let pending = $state<"publish" | "delete" | null>(null);
  const publishLabel = $derived(i18n.t(draft.deleted ? "draft-publish-delete" : "draft-publish"));

  async function apply(change: Parameters<SkillsStore["updateDraft"]>[1]) {
    if (busy) return;
    busy = true;
    try {
      if (await onUpdate(draft.id, change)) onClose();
    } finally {
      busy = false;
    }
  }
</script>

{#snippet preview(item: ManagedSkillDraft)}
  <div class={STACK}>
    <p class="text-sm text-muted-foreground">
      #{item.revision} · {item.source}
      {#if item.deleted}<strong class="text-destructive">{i18n.t("draft-deleted")}</strong>{/if}
    </p>
    <p class="whitespace-pre-wrap wrap-anywhere">{item.description}</p>
    <pre class="rounded-xl bg-muted p-3 whitespace-pre-wrap wrap-anywhere">{item.content}</pre>
  </div>
{/snippet}

<AppDialog
  open
  title={draft.id}
  class="sm:max-w-2xl"
  onOpenChange={(open) => {
    if (!open) onClose();
  }}
>
  {#if pending}
    <p>
      {i18n.t(
        pending === "delete"
          ? "draft-confirm-delete"
          : draft.deleted
            ? "draft-confirm-remove"
            : "draft-confirm-publish",
        { id: draft.id, revision: draft.revision }
      )}
    </p>
  {:else if edit}
    <div class={STACK_FORM}>
      <FormField
        id="draft-description"
        label={i18n.t("label-skill-description")}
        value={edit.description}
      >
        <Textarea id="draft-description" bind:value={edit.description} disabled={busy} />
      </FormField>
      <FormField id="draft-content" label={i18n.t("label-skill-content")} value={edit.content}>
        <Textarea id="draft-content" rows={10} bind:value={edit.content} disabled={busy} />
      </FormField>
    </div>
  {:else}
    <div class={STACK}>
      {@render preview(draft)}
      <details
        ontoggle={(event) => {
          if (event.currentTarget.open) history ??= loadDraftHistory(draft.id);
        }}
      >
        <summary class="cursor-pointer font-medium">{i18n.t("btn-history")}</summary>
        {#if history}
          {#await history}
            <p>{i18n.t("loading-init")}</p>
          {:then items}
            {#each items as item (item.revision)}
              <div class={cn(STACK, "border-t py-3")}>
                {@render preview(item)}
                {#if item.revision < draft.revision}
                  <Button
                    size="sm"
                    variant="outline"
                    disabled={busy}
                    onclick={() => apply({ action: "restore", revision: item.revision })}
                  >
                    {i18n.t("btn-restore")}
                  </Button>
                {/if}
              </div>
            {/each}
          {/await}
        {/if}
      </details>
    </div>
  {/if}
  {#snippet footer()}
    <div class={cn("flex flex-wrap justify-end", GAP)}>
      {#if pending}
        <DialogActions
          onCancel={() => {
            if (!busy) pending = null;
          }}
          cancelLabel={i18n.t("btn-cancel")}
          primaryLabel={pending === "delete" ? i18n.t("btn-delete") : publishLabel}
          primaryVariant={pending === "delete" || draft.deleted ? "destructive" : "default"}
          onPrimary={() => {
            if (pending) void apply({ action: pending, revision: draft.revision });
          }}
        />
      {:else if edit}
        <Button variant="outline" disabled={busy} onclick={() => (edit = null)}>
          {i18n.t("btn-cancel")}
        </Button>
        <Button
          disabled={busy || !edit.description.trim() || !edit.content.trim()}
          onclick={() => edit && apply({ action: "edit", revision: draft.revision, ...edit })}
        >
          {i18n.t("btn-save")}
        </Button>
      {:else}
        {#if !draft.deleted}
          <Button
            variant="outline"
            disabled={busy}
            onclick={() => (edit = { description: draft.description, content: draft.content })}
          >
            {i18n.t("skill-edit")}
          </Button>
          <Button variant="destructive" disabled={busy} onclick={() => (pending = "delete")}>
            {i18n.t("btn-delete")}
          </Button>
        {/if}
        {#if draft.revision !== draft.publishedRevision}
          <Button
            variant={draft.deleted ? "destructive" : "default"}
            disabled={busy}
            onclick={() => (pending = "publish")}
          >
            {publishLabel}
          </Button>
        {/if}
      {/if}
    </div>
  {/snippet}
</AppDialog>
