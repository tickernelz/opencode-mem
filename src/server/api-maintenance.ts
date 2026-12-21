import { log } from "../shared/logger.js";
import { type ApiResponse } from "./api-common.js";

export async function handleRunCleanup(): Promise<
  ApiResponse<{
    deletedCount: number;
    userCount: number;
    projectCount: number;
    aiSessionsDeleted?: number;
  }>
> {
  try {
    const { cleanupService } = await import("../memory/cleanup-service.js");
    const result = await cleanupService.runCleanup();
    return { success: true, data: result };
  } catch (error) {
    log("handleRunCleanup: error", { error: String(error) });
    return { success: false, error: String(error) };
  }
}

export async function handleRunDeduplication(): Promise<
  ApiResponse<{ exactDuplicatesDeleted: number; nearDuplicateGroups: any[] }>
> {
  try {
    const { deduplicationService } = await import("../memory/deduplication-service.js");
    const result = await deduplicationService.detectAndRemoveDuplicates();
    return { success: true, data: result };
  } catch (error) {
    log("handleRunDeduplication: error", { error: String(error) });
    return { success: false, error: String(error) };
  }
}

export async function handleDreamingStatus(): Promise<
  ApiResponse<
    ReturnType<(typeof import("../memory/dreaming-service.js"))["dreamingService"]["getStatus"]>
  >
> {
  try {
    const { dreamingService } = await import("../memory/dreaming-service.js");
    return { success: true, data: dreamingService.getStatus() };
  } catch (error) {
    log("handleDreamingStatus: error", { error: String(error) });
    return { success: false, error: String(error) };
  }
}

export async function handleRunDreaming(
  directory?: string
): Promise<
  ApiResponse<
    Awaited<ReturnType<(typeof import("../memory/dreaming-service.js"))["dreamingService"]["run"]>>
  >
> {
  try {
    // Manual runs are always allowed. `dreaming.enabled` only gates the
    // background scheduler (see DreamingService.shouldRun / maybeRun).
    const { dreamingService } = await import("../memory/dreaming-service.js");
    const result = await dreamingService.run(directory);
    return { success: true, data: result };
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    if (message.includes("already running")) {
      return { success: false, error: "already_running" };
    }
    if (message === "dreaming_provider_unavailable") {
      return { success: false, error: "dreaming_provider_unavailable" };
    }
    log("handleRunDreaming: error", { error: String(error) });
    return { success: false, error: String(error) };
  }
}

export async function handleDetectMigration(): Promise<
  ApiResponse<{
    needsMigration: boolean;
    configDimensions: number;
    configModel: string;
    configFingerprint: string;
    shardMismatches: any[];
  }>
> {
  try {
    const { migrationService } = await import("../memory/migration-service.js");
    const result = await migrationService.detectDimensionMismatch();
    return { success: true, data: result };
  } catch (error) {
    log("handleDetectMigration: error", { error: String(error) });
    return { success: false, error: String(error) };
  }
}

export async function handleRunMigration(
  strategy: "fresh-start" | "re-embed",
  options?: { force?: boolean }
): Promise<
  ApiResponse<{
    success: boolean;
    strategy: string;
    deletedShards: number;
    reEmbeddedMemories: number;
    duration: number;
    error?: string;
  }>
> {
  try {
    const { migrationService } = await import("../memory/migration-service.js");
    const result = await migrationService.migrateToNewModel(strategy, undefined, options);
    return { success: result.success, data: result };
  } catch (error) {
    log("handleRunMigration: error", { error: String(error) });
    return { success: false, error: String(error) };
  }
}
