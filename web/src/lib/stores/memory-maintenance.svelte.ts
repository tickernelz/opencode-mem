import { toast } from "$lib/toast/toast.svelte";
import { fetchAPI, toastApiResult } from "$lib/api";
import { t } from "$lib/i18n";
import { askConfirm } from "$lib/confirm.svelte";

export function createMemoryMaintenance(reloadAll: () => Promise<void>) {
  let migrationNeeded = $state(false);
  let migrationMessage = $state("");
  let migrationConfirmed = $state(false);
  let trashOpen = $state(false);
  let trashError = $state<string | null>(null);
  let trashLoading = $state(false);
  let trashItems = $state<
    Array<{
      id: string;
      content: string;
      deletedAt: number;
      mergedInto?: string;
      supersededBy?: string;
      projectName?: string;
      containerTag: string;
    }>
  >([]);
  let dreamingBusy = $state(false);

  async function checkMigrationStatus() {
    const result = await fetchAPI<{
      needsMigration: boolean;
      configDimensions: number;
      configModel: string;
      shardMismatches: Array<{ reason?: string }>;
    }>("/api/v2/migration/detect");
    if (result.success && result.data?.needsMigration) {
      const mismatches = result.data.shardMismatches ?? [];
      const hasDimensionMismatch = mismatches.some((m) => m.reason === "dimensions");
      const shardInfo =
        mismatches.length > 0
          ? t(
              hasDimensionMismatch
                ? "migration-shards-mismatch"
                : "migration-shards-config-mismatch",
              { count: mismatches.length }
            )
          : t(hasDimensionMismatch ? "migration-dimension-mismatch" : "migration-config-mismatch");
      migrationMessage = t(
        hasDimensionMismatch ? "migration-mismatch-details" : "migration-config-mismatch-details",
        {
          configDimensions: result.data.configDimensions,
          configModel: result.data.configModel,
          shardInfo,
        }
      );
      migrationNeeded = true;
    }
  }

  async function confirmThenPost(
    path: string,
    confirmKey: "confirm-cleanup" | "confirm-dedup",
    titleKey: "confirm-cleanup-title" | "confirm-dedup-title",
    confirmLabelKey: "btn-cleanup" | "btn-deduplicate",
    statusKey: "status-cleanup" | "status-dedup",
    successKey: "toast-cleanup-success" | "toast-dedup-success",
    failKey: "toast-cleanup-failed" | "toast-dedup-failed"
  ) {
    const ok = await askConfirm({
      title: t(titleKey),
      detail: t(confirmKey),
      confirmLabel: t(confirmLabelKey),
      tone: "danger",
    });
    if (!ok) return;
    toast.info(t(statusKey));
    const result = await fetchAPI(path, { method: "POST" });
    await toastApiResult(result, {
      successKey,
      failKey,
      onSuccess: () => reloadAll(),
    });
  }

  async function runCleanup() {
    await confirmThenPost(
      "/api/v2/cleanup",
      "confirm-cleanup",
      "confirm-cleanup-title",
      "btn-cleanup",
      "status-cleanup",
      "toast-cleanup-success",
      "toast-cleanup-failed"
    );
  }

  async function runDeduplication() {
    await confirmThenPost(
      "/api/v2/deduplicate",
      "confirm-dedup",
      "confirm-dedup-title",
      "btn-deduplicate",
      "status-dedup",
      "toast-dedup-success",
      "toast-dedup-failed"
    );
  }

  async function openTrash() {
    trashOpen = true;
    trashError = null;
    trashLoading = true;
    const result = await fetchAPI<typeof trashItems>("/api/v2/memories/trash");
    trashLoading = false;
    if (result.success && result.data) {
      trashItems = result.data;
    } else {
      trashItems = [];
      trashError = result.error || t("toast-trash-load-failed");
    }
  }

  async function restoreTrashItem(id: string) {
    const result = await fetchAPI(`/api/v2/memories/${id}/restore`, { method: "POST" });
    await toastApiResult(result, {
      successKey: "toast-restore-success",
      failKey: "toast-restore-failed",
      onSuccess: async () => {
        trashItems = trashItems.filter((item) => item.id !== id);
        await reloadAll();
      },
    });
  }

  async function runDreaming() {
    if (dreamingBusy) return;
    const ok = await askConfirm({
      title: t("confirm-dreaming-title"),
      detail: t("confirm-dreaming"),
      confirmLabel: t("btn-dreaming"),
      tone: "danger",
    });
    if (!ok) return;
    dreamingBusy = true;
    toast.info(t("status-dreaming"));
    try {
      const result = await fetchAPI<{
        groupsFailed?: number;
        groupsConsidered?: number;
        groupsMerged?: number;
      }>("/api/v2/dreaming/run", { method: "POST" });
      if (!result.success && result.error === "already_running") {
        toast.info(t("toast-dreaming-already-running"));
        return;
      }
      if (!result.success && result.error === "dreaming_provider_unavailable") {
        toast.error(t("toast-dreaming-failed"));
        return;
      }
      if (result.success && (result.data?.groupsFailed ?? 0) > 0) {
        const failed = result.data?.groupsFailed ?? 0;
        const considered = result.data?.groupsConsidered ?? 0;
        const merged = result.data?.groupsMerged ?? 0;
        const partialMsg = t("toast-dreaming-partial", { failed, considered });
        // Nothing merged + any failures: treat as error (includes provider abort).
        // Mixed merge+fail stays a warning.
        if (merged === 0) {
          toast.error(partialMsg);
        } else {
          toast.warning(partialMsg);
        }
        await reloadAll();
        return;
      }
      await toastApiResult(result, {
        successKey: "toast-dreaming-success",
        failKey: "toast-dreaming-failed",
        onSuccess: () => reloadAll(),
      });
    } finally {
      dreamingBusy = false;
    }
  }

  async function runMigration(strategy: "fresh-start" | "re-embed") {
    if (!migrationConfirmed) {
      toast.error(t("toast-migration-failed"));
      return;
    }
    const strategyLabel = strategy === "fresh-start" ? t("btn-fresh-start") : t("btn-reembed");
    const ok = await askConfirm({
      title: t("confirm-migration-title"),
      detail: t("confirm-migration", { strategy: strategyLabel }),
      confirmLabel: t("btn-start-migration"),
      tone: "danger",
    });
    if (!ok) return;
    toast.info(t("status-migration-init"));
    const result = await fetchAPI("/api/v2/migration/run", {
      method: "POST",
      body: JSON.stringify({ strategy }),
    });
    await toastApiResult(result, {
      successKey: "toast-migration-success",
      failKey: "toast-migration-failed",
      onSuccess: async () => {
        migrationNeeded = false;
        migrationConfirmed = false;
        await reloadAll();
      },
    });
  }

  return {
    get migrationNeeded() {
      return migrationNeeded;
    },
    get migrationMessage() {
      return migrationMessage;
    },
    get migrationConfirmed() {
      return migrationConfirmed;
    },
    set migrationConfirmed(v: boolean) {
      migrationConfirmed = v;
    },
    get trashOpen() {
      return trashOpen;
    },
    set trashOpen(v: boolean) {
      trashOpen = v;
    },
    get trashError() {
      return trashError;
    },
    get trashLoading() {
      return trashLoading;
    },
    get trashItems() {
      return trashItems;
    },
    get dreamingBusy() {
      return dreamingBusy;
    },
    checkMigrationStatus,
    runCleanup,
    runDeduplication,
    openTrash,
    restoreTrashItem,
    runDreaming,
    runMigration,
  };
}
