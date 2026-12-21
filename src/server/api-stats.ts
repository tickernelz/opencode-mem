import { countActiveMemories } from "./timeline-store.js";
import { log } from "../shared/logger.js";
import {
  collectDailyStats,
  collectProfileStats,
  collectShardStats,
  type CollectDailyStatsOptions,
} from "../memory/stats-service.js";
import { type ApiResponse, getAllMemoryShards } from "./api-common.js";

type StatsOptions = Pick<CollectDailyStatsOptions, "logDir" | "now"> & {
  probe?: boolean;
  summaryOnly?: boolean;
};
type FullStats = {
  total: number;
  byScope: { user: number; project: number };
  byType: Record<string, number>;
  generatedAt: string;
  shards: Awaited<ReturnType<typeof collectShardStats>>["shards"];
  profile: Awaited<ReturnType<typeof collectProfileStats>>;
  daily: ReturnType<typeof collectDailyStats>;
  dailyError?: string;
};
export function handleStats(
  options?: StatsOptions & { summaryOnly?: false }
): Promise<ApiResponse<FullStats>>;
export function handleStats(options: StatsOptions): Promise<ApiResponse<{ total: number }>>;
export async function handleStats(
  options: StatsOptions = {}
): Promise<ApiResponse<FullStats | { total: number }>> {
  try {
    // Ownership/liveness probes must stay cheap: auth already ran, do not open
    // shards or scan logs under the 2s checkServerAvailable timeout.
    if (options.probe) {
      return { success: true };
    }

    // Stats only counts Turso/libSQL rows; no embedding needed.
    // See handleListTags comment - keep embedding init out of read paths.
    // Shard listing failures stay hard errors so /api/v2/stats consumers (explorer
    // header total) never treat an empty total as a successful empty store.
    const memoryShards = await getAllMemoryShards();
    if (options.summaryOnly)
      return { success: true, data: { total: await countActiveMemories(memoryShards) } };
    const [shardStats, profile] = await Promise.all([
      collectShardStats(memoryShards),
      collectProfileStats(),
    ]);

    let daily: ReturnType<typeof collectDailyStats> = [];
    let dailyError: string | undefined;
    try {
      daily = collectDailyStats(options);
    } catch (error) {
      dailyError = error instanceof Error ? error.message : String(error);
    }

    return {
      success: true,
      data: {
        total: shardStats.total,
        byScope: shardStats.byScope,
        byType: shardStats.byType,
        generatedAt: new Date().toISOString(),
        shards: shardStats.shards,
        profile,
        daily,
        ...(dailyError ? { dailyError } : {}),
      },
    };
  } catch (error) {
    log("handleStats: error", { error: String(error) });
    return { success: false, error: String(error) };
  }
}
