import { toast } from "$lib/toast/toast.svelte";
import { fetchAPI, toastApiResult } from "$lib/api";
import { t } from "$lib/i18n";
import type { MemoryItem, TagInfo } from "$lib/types";

export function createMemoryEditor(
  getTags: () => TagInfo[],
  getMemories: () => MemoryItem[],
  reloadAll: () => Promise<void>,
  loadMemories: () => Promise<void>
) {
  let addOpen = $state(false);
  let addTag = $state("");
  let addType = $state("");
  let addTags = $state<string[]>([]);
  let addContent = $state("");
  let editOpen = $state(false);
  let editId = $state("");
  let editContent = $state("");
  let editType = $state("");
  let editTags = $state<string[]>([]);
  async function addMemory(event?: Event) {
    event?.preventDefault();
    const content = addContent.trim();
    if (!content || !addTag) {
      toast.error(t("toast-add-error"));
      return false;
    }
    const target = getTags().find((entry) => entry.tag === addTag);
    const tagsList = addTags.map((x) => x.trim()).filter(Boolean);
    const result = await fetchAPI("/api/v2/memories", {
      method: "POST",
      body: JSON.stringify({
        content,
        containerTag: addTag,
        displayName: target?.displayName,
        projectName: target?.projectName,
        projectPath: target?.projectPath,
        userName: target?.userName,
        userEmail: target?.userEmail,
        type: addType || undefined,
        tags: tagsList,
      }),
    });
    return toastApiResult(result, {
      successKey: "toast-add-success",
      failKey: "toast-add-failed",
      onSuccess: async () => {
        addContent = "";
        addTags = [];
        addType = "";
        addOpen = false;
        await reloadAll();
      },
    });
  }

  function openEdit(id: string) {
    const memory = getMemories().find((m) => m.id === id && m.type === "memory");
    if (!memory) return;
    editId = id;
    editContent = memory.content;
    editType = memory.memoryType || "";
    editTags = [...(memory.tags || [])];
    editOpen = true;
  }

  function openEditWithData(data: { id: string; content: string; type?: string; tags?: string[] }) {
    editId = data.id;
    editContent = data.content;
    editType = data.type || "";
    editTags = [...(data.tags || [])];
    editOpen = true;
  }

  async function saveEdit(content: string, nextTags?: string[], nextType?: string) {
    const tags = nextTags ?? editTags;
    const type = nextType ?? editType;
    const result = await fetchAPI(`/api/v2/memories/${editId}`, {
      method: "PUT",
      body: JSON.stringify({ content, tags, type: type || (editType ? "other" : undefined) }),
    });
    return toastApiResult(result, {
      successKey: "toast-update-success",
      failKey: "toast-update-failed",
      onSuccess: async () => {
        editOpen = false;
        await loadMemories();
      },
    });
  }

  return {
    get editOpen() {
      return editOpen;
    },
    set editOpen(v: boolean) {
      editOpen = v;
    },
    get editContent() {
      return editContent;
    },
    get editType() {
      return editType;
    },
    get addOpen() {
      return addOpen;
    },
    set addOpen(v: boolean) {
      addOpen = v;
    },
    get addTag() {
      return addTag;
    },
    set addTag(v: string) {
      addTag = v;
    },
    get addType() {
      return addType;
    },
    set addType(v: string) {
      addType = v;
    },
    get addTags() {
      return addTags;
    },
    set addTags(v: string[]) {
      addTags = v;
    },
    get editTags() {
      return editTags;
    },
    set editTags(v: string[]) {
      editTags = v;
    },
    get addContent() {
      return addContent;
    },
    set addContent(v: string) {
      addContent = v;
    },
    get knownTags() {
      const set = new Set<string>();
      for (const memory of getMemories()) {
        for (const tag of memory.tags || []) {
          const trimmed = tag.trim();
          if (trimmed) set.add(trimmed);
        }
      }
      for (const tag of addTags) {
        const trimmed = tag.trim();
        if (trimmed) set.add(trimmed);
      }
      return [...set].sort((a, b) => a.localeCompare(b));
    },
    addMemory,
    openEdit,
    openEditWithData,
    saveEdit,
  };
}
