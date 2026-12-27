import { toast } from "$lib/toast/toast.svelte";
import { fetchAPI, toastApiResult } from "$lib/api";
import { t } from "$lib/i18n";
import { askConfirm } from "$lib/confirm.svelte";
import { allocateSkillId } from "$lib/skill-id";

export type SkillItem = {
  id: string;
  name: string;
  description: string;
  content: string;
  autoinvoke: boolean;
  enabled: boolean;
  containerTag: string | null;
  createdAt: string;
  updatedAt: string;
};

export type ManagedSkillDraft = {
  id: string;
  description: string;
  content: string;
  revision: number;
  deleted: boolean;
  publishedRevision: number | null;
  source: "agent" | "dreaming" | "user";
};

const draftsUrl = "/api/v2/skill-drafts";

export async function loadDraftHistory(id: string) {
  const result = await fetchAPI<{ items: ManagedSkillDraft[] }>(
    `${draftsUrl}/${encodeURIComponent(id)}/history`
  );
  if (!result.success || !result.data) {
    await toastApiResult(result, { failKey: "toast-skill-load-failed" });
    return [];
  }
  return result.data.items;
}

export type SkillDraft = {
  name: string;
  description: string;
  content: string;
  autoinvoke: boolean;
  enabled: boolean;
};

function emptyDraft(): SkillDraft {
  return {
    name: "",
    description: "",
    content: "",
    autoinvoke: true,
    enabled: true,
  };
}

export function createSkillsStore() {
  let skills = $state<SkillItem[]>([]);
  let drafts = $state<ManagedSkillDraft[]>([]);
  let draftsFailed = $state(false);
  let loading = $state(false);
  let dialogOpen = $state(false);
  let editingId = $state<string | null>(null);
  let draft = $state<SkillDraft>(emptyDraft());
  let searchInput = $state("");

  const filteredSkills = $derived.by(() => {
    const query = searchInput.trim().toLowerCase();
    if (!query) return skills;
    return skills.filter((skill) => {
      const haystack = `${skill.id} ${skill.name} ${skill.description}`.toLowerCase();
      return haystack.includes(query);
    });
  });

  const isSearching = $derived(searchInput.trim().length > 0);

  async function loadSkills() {
    loading = true;
    const [result, managed] = await Promise.all([
      fetchAPI<{ items: SkillItem[] }>("/api/v2/skills"),
      fetchAPI<{ items: ManagedSkillDraft[] }>(draftsUrl),
    ]);
    loading = false;
    draftsFailed = !managed.success || !managed.data;
    drafts = managed.success && managed.data ? managed.data.items : [];
    if (!result.success || !result.data) {
      await toastApiResult(result, { failKey: "toast-skill-load-failed" });
      return;
    }
    skills = [...result.data.items].sort(
      (a, b) => a.name.localeCompare(b.name) || a.id.localeCompare(b.id)
    );
  }

  async function updateDraft(
    id: string,
    change:
      | { action: "restore" | "delete" | "publish"; revision: number }
      | { action: "edit"; revision: number; description: string; content: string }
  ) {
    const result = await fetchAPI(`${draftsUrl}/${encodeURIComponent(id)}`, {
      method: "POST",
      body: JSON.stringify(change),
    });
    return toastApiResult(result, {
      successKey: "toast-skill-save-success",
      failKey: "toast-skill-save-failed",
      onSuccess: loadSkills,
    });
  }

  function openCreate() {
    editingId = null;
    draft = emptyDraft();
    dialogOpen = true;
  }

  function openEdit(skill: SkillItem) {
    editingId = skill.id;
    draft = {
      name: skill.name,
      description: skill.description,
      content: skill.content,
      autoinvoke: skill.autoinvoke,
      enabled: skill.enabled,
    };
    dialogOpen = true;
  }

  async function saveSkill() {
    const name = draft.name.trim();
    const description = draft.description.trim();
    const content = draft.content;
    if (!name || !content.trim()) {
      toast.error(t("toast-skill-save-failed"));
      return;
    }

    const body = {
      name,
      description,
      content,
      autoinvoke: draft.autoinvoke,
      enabled: draft.enabled,
    };

    const result = editingId
      ? await fetchAPI<SkillItem>(`/api/v2/skills/${encodeURIComponent(editingId)}`, {
          method: "PUT",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(body),
        })
      : await fetchAPI<SkillItem>("/api/v2/skills", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            ...body,
            id: allocateSkillId(
              name,
              skills.map((s) => s.id)
            ),
          }),
        });

    await toastApiResult(result, {
      successKey: "toast-skill-save-success",
      failKey: "toast-skill-save-failed",
      onSuccess: async () => {
        dialogOpen = false;
        await loadSkills();
      },
    });
  }

  async function deleteSkill(id: string) {
    const skill = skills.find((s) => s.id === id);
    const ok = await askConfirm({
      title: t("confirm-delete-title"),
      detail: t("confirm-delete-skill", { name: skill?.name ?? id }),
      confirmLabel: t("btn-delete-selected"),
      cancelLabel: t("btn-cancel"),
      tone: "danger",
    });
    if (!ok) return;
    const result = await fetchAPI(`/api/v2/skills/${encodeURIComponent(id)}`, {
      method: "DELETE",
    });
    await toastApiResult(result, {
      successKey: "toast-skill-delete-success",
      failKey: "toast-skill-delete-failed",
      onSuccess: () => loadSkills(),
    });
  }

  function clearSearch() {
    searchInput = "";
  }

  return {
    get skills() {
      return skills;
    },
    get drafts() {
      return drafts;
    },
    get draftsFailed() {
      return draftsFailed;
    },
    updateDraft,
    get filteredSkills() {
      return filteredSkills;
    },
    get loading() {
      return loading;
    },
    get dialogOpen() {
      return dialogOpen;
    },
    set dialogOpen(v: boolean) {
      dialogOpen = v;
    },
    get editingId() {
      return editingId;
    },
    get draft() {
      return draft;
    },
    set draft(v: SkillDraft) {
      draft = v;
    },
    get searchInput() {
      return searchInput;
    },
    set searchInput(v: string) {
      searchInput = v;
    },
    get isSearching() {
      return isSearching;
    },
    loadSkills,
    openCreate,
    openEdit,
    saveSkill,
    deleteSkill,
    clearSearch,
  };
}

export type SkillsStore = ReturnType<typeof createSkillsStore>;
