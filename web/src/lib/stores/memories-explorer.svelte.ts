import { createMemoryEditor } from "./memory-editor.svelte";
import { createMemoryMaintenance } from "./memory-maintenance.svelte";
import { toast } from "$lib/toast/toast.svelte";
import { fetchAPI, toastApiResult } from "$lib/api";
import { deleteSelectedMemories } from "$lib/bulk-delete";
import { askConfirm } from "$lib/confirm.svelte";
import { groupMemories } from "$lib/group-memories";
import { t } from "$lib/i18n";
import { removeFromSet, toggleInSet } from "$lib/set-utils";
import type { MemoryItem, TagInfo } from "$lib/types";

export function createMemoriesExplorer(isProject: () => boolean = () => true) {
  let tags = $state<TagInfo[]>([]);
  let memories = $state<MemoryItem[]>([]);
  let selectedIds = $state<Set<string>>(new Set());
  let selectedTags = $state<string[]>([]);
  let searchQuery = $state("");
  let searchInput = $state("");
  let isSearching = $state(false);
  let currentPage = $state(1);
  let totalPages = $state(1);
  let totalItems = $state(0);
  let statsTotal = $state(0);
  let loadingMemories = $state(true);
  let memoriesError = $state<string | null>(null);
  let latestRequest = 0;
  let refreshing = $state(false);
  let showAuthWarning = $state(false);
  function snapshot() {
    return { currentPage, isSearching, searchQuery, selectedTags };
  }

  function setSelected(next: Set<string>) {
    selectedIds = new Set(next);
  }

  async function reloadAll() {
    if (isProject()) await loadMemories();
  }

  async function loadTags() {
    const result = await fetchAPI<{ project: TagInfo[]; user?: TagInfo[] }>("/api/v2/tags");
    if (result.success && result.data) {
      tags = [...(result.data.project || []), ...(result.data.user || [])];
    }
  }

  async function loadMemories(overrides?: {
    page?: number;
    isSearching?: boolean;
    searchQuery?: string;
    selectedTags?: string[];
  }): Promise<void> {
    const {
      currentPage: page,
      isSearching: searching,
      searchQuery: query,
      selectedTags: tags,
    } = {
      ...snapshot(),
      ...overrides,
      currentPage: overrides?.page ?? snapshot().currentPage,
    };

    const request = ++latestRequest;
    refreshing = true;
    memoriesError = null;
    let endpoint = `/api/v2/memories?page=${page}&pageSize=20&includePrompts=true`;
    if (searching) {
      endpoint = `/api/v2/search?q=${encodeURIComponent(query)}&page=${page}&pageSize=20`;
    }
    for (const tag of tags) {
      endpoint += `&tag=${encodeURIComponent(tag)}`;
    }

    const result = await fetchAPI<{
      items: MemoryItem[];
      totalPages: number;
      total: number;
      memoryTotal?: number;
      page: number;
    }>(endpoint);
    // A previous search or periodic refresh may finish after a newer query.
    if (request !== latestRequest) return;
    // Deleting the last item on a page can leave the requested offset empty.
    if (result.success && result.data && page > Math.max(1, result.data.totalPages)) {
      return loadMemories({ ...overrides, page: Math.max(1, result.data.totalPages) });
    }
    refreshing = false;
    loadingMemories = false;

    if (result.success && result.data) {
      if (!searching && tags.length === 0 && result.data.memoryTotal !== undefined) {
        statsTotal = result.data.memoryTotal;
      }
      memories = result.data.items;
      totalPages = Math.max(1, result.data.totalPages);
      totalItems = result.data.total;
      currentPage = result.data.page;
    } else {
      memoriesError = result.error || t("toast-update-failed");
    }
  }

  async function checkAuthWarning() {
    try {
      const response = await fetch("/api/v2/health", { credentials: "same-origin" });
      if (!response.ok) return;
      const data = await response.json();
      const authEnabled = data?.authEnabled === true;
      if (authEnabled) {
        showAuthWarning = false;
        return;
      }
      const host = window.location.hostname.toLowerCase();
      const loopback =
        host === "localhost" ||
        host === "127.0.0.1" ||
        host === "[::1]" ||
        host === "::1" ||
        (host.startsWith("::ffff:") && host.endsWith("127.0.0.1"));
      showAuthWarning = !loopback;
    } catch {
      /* ignore */
    }
  }

  function performSearch() {
    const query = searchInput.trim();
    if (!query) {
      clearSearch();
      return;
    }
    if (query !== searchQuery) deselectAll();
    searchQuery = query;
    isSearching = true;
    currentPage = 1;
    void loadMemories({
      page: 1,
      isSearching: true,
      searchQuery: query,
    });
  }

  function clearSearch() {
    const wasSearching = isSearching;
    if (wasSearching) deselectAll();
    searchQuery = "";
    searchInput = "";
    isSearching = false;
    currentPage = 1;
    void loadMemories({
      page: 1,
      isSearching: false,
      searchQuery: "",
    });
  }

  function onTagFilterChange(value: string[]) {
    deselectAll();
    selectedTags = value;
    currentPage = 1;
    isSearching = false;
    searchQuery = "";
    searchInput = "";
    void loadMemories({
      page: 1,
      isSearching: false,
      searchQuery: "",
      selectedTags: value,
    });
  }

  async function renameTag(containerTag: string, label: string) {
    const result = await fetchAPI("/api/v2/tags", {
      method: "PUT",
      body: JSON.stringify({ containerTag, displayName: label }),
    });
    await toastApiResult(result, {
      successKey: "toast-update-success",
      failKey: "toast-update-failed",
      onSuccess: async () => {
        await loadTags();
      },
    });
  }

  function onSelect(id: string, selected: boolean) {
    setSelected(toggleInSet(selectedIds, id, selected));
  }

  function selectAllCurrentPage() {
    const next = new Set(selectedIds);
    for (const group of groupMemories(memories)) {
      next.add(group.isPair ? group.memory.id : group.item.id);
    }
    setSelected(next);
  }

  function deselectAll() {
    setSelected(new Set());
  }

  async function updateMemoryTags(id: string, nextTags: string[]) {
    const memory = memories.find((m) => m.id === id && m.type === "memory");
    if (!memory) return;
    memories = memories.map((item) => (item.id === id ? { ...item, tags: nextTags } : item));
    const result = await fetchAPI(`/api/v2/memories/${id}`, {
      method: "PUT",
      body: JSON.stringify({ tags: nextTags }),
    });
    if (!result.success) {
      await loadMemories();
      await toastApiResult(result, {
        failKey: "toast-update-failed",
      });
      return;
    }
    await toastApiResult(result, {
      successKey: "toast-update-success",
      failKey: "toast-update-failed",
    });
  }

  async function deleteByEndpoint(
    id: string,
    endpoint: string,
    confirmKey: "confirm-delete" | "confirm-delete-pair" | "confirm-delete-prompt"
  ) {
    const ok = await askConfirm({
      title: t("confirm-delete-title"),
      detail: t(confirmKey),
      confirmLabel: t("btn-delete"),
      tone: "danger",
    });
    if (!ok) return false;
    const result = await fetchAPI(endpoint, { method: "DELETE" });
    return toastApiResult(result, {
      successKey: "toast-delete-success",
      failKey: "toast-delete-failed",
      onSuccess: async () => {
        setSelected(removeFromSet(selectedIds, id));
        await reloadAll();
      },
    });
  }

  async function deleteMemory(id: string, isLinked: boolean) {
    return deleteByEndpoint(
      id,
      `/api/v2/memories/${id}?cascade=true`,
      isLinked ? "confirm-delete-pair" : "confirm-delete"
    );
  }

  async function deletePrompt(id: string, isLinked: boolean) {
    return deleteByEndpoint(
      id,
      `/api/v2/prompts/${id}?cascade=true`,
      isLinked ? "confirm-delete-prompt" : "confirm-delete"
    );
  }

  async function bulkDelete() {
    if (selectedIds.size === 0) return;
    const ok = await askConfirm({
      title: t("confirm-bulk-delete-title"),
      detail: t("confirm-bulk-delete", { count: selectedIds.size }),
      confirmLabel: t("btn-delete-selected"),
      tone: "danger",
    });
    if (!ok) return;

    const result = await deleteSelectedMemories(
      Array.from(selectedIds),
      fetchAPI,
      memories.map((m) => ({
        id: m.id,
        linkedMemoryId: m.linkedMemoryId,
        linkedPromptId: m.linkedPromptId,
      }))
    );
    if (!result.success) {
      if (result.deletedIds.length > 0) {
        let next = selectedIds;
        for (const id of result.deletedIds) next = removeFromSet(next, id);
        setSelected(next);
        await reloadAll();
      }
      toast.error(result.error || t("toast-bulk-delete-failed"));
      return;
    }

    toast.success(t("toast-bulk-delete-success"));
    setSelected(new Set());
    await reloadAll();
  }

  async function setPin(id: string, pinned: boolean) {
    const result = await fetchAPI(`/api/v2/memories/${id}/${pinned ? "pin" : "unpin"}`, {
      method: "POST",
    });
    await toastApiResult(result, {
      successKey: "toast-update-success",
      failKey: "toast-update-failed",
      onSuccess: () => loadMemories(),
    });
  }

  async function pinMemory(id: string) {
    await setPin(id, true);
  }

  async function unpinMemory(id: string) {
    await setPin(id, false);
  }

  return {
    editor: createMemoryEditor(
      () => tags,
      () => memories,
      reloadAll,
      async () => {
        if (isProject()) await loadMemories();
      }
    ),
    maintenance: createMemoryMaintenance(reloadAll),
    get tags() {
      return tags;
    },
    get memories() {
      return memories;
    },
    get selectedIds() {
      return selectedIds;
    },
    get selectedTags() {
      return selectedTags;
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
    get currentPage() {
      return currentPage;
    },
    set currentPage(v: number) {
      currentPage = v;
    },
    get totalPages() {
      return totalPages;
    },
    get totalItems() {
      return totalItems;
    },
    get statsTotal() {
      return statsTotal;
    },
    get loadingMemories() {
      return loadingMemories;
    },
    get memoriesError() {
      return memoriesError;
    },
    get refreshing() {
      return refreshing;
    },
    get showAuthWarning() {
      return showAuthWarning;
    },
    loadTags,
    refreshProject(entering = false) {
      if ((!entering && isSearching) || refreshing) return;
      return reloadAll();
    },
    loadMemories,
    checkAuthWarning,
    performSearch,
    clearSearch,
    onTagFilterChange,
    renameTag,
    onSelect,
    selectAllCurrentPage,
    deselectAll,
    updateMemoryTags,
    deleteMemory,
    deletePrompt,
    bulkDelete,
    pinMemory,
    unpinMemory,
  };
}

export type MemoriesExplorer = ReturnType<typeof createMemoriesExplorer>;
