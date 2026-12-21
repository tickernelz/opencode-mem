import { CONFIG } from "../config.js";
import { log } from "../shared/logger.js";
import { backupAction } from "./service.js";

export function startBackupScheduler() {
  const config = CONFIG.backup;
  const git = config.provider === "git";
  let stopped = false,
    failures = 0;
  let timer: ReturnType<typeof setTimeout>;
  const interval = config.intervalMinutes * 60000;
  const cadence = git ? Math.min(interval, config.git.commitDebounceSeconds * 1000) : interval;
  let next = git && !config.git.syncOnStartup ? Date.now() + interval : 0;
  function schedule(delay: number) {
    if (stopped) return;
    timer = setTimeout(() => void tick(), delay);
    timer.unref();
  }
  async function tick() {
    try {
      const status = (await backupAction({ action: "status" })) as {
        approved: boolean;
        lastSync: number | null;
      };
      if ((status.approved || (git && config.git.autoApprove)) && !stopped) {
        if (git && status.approved) await backupAction({ action: "checkpoint" });
        if (
          !stopped &&
          Date.now() >= next &&
          (!status.lastSync || status.lastSync + interval <= Date.now() || (git && next === 0))
        ) {
          await backupAction({ action: "sync", scheduled: true });
          next = Date.now() + interval;
          failures = 0;
        }
      }
    } catch {
      next = Date.now() + Math.min(interval, 30000 * 2 ** Math.min(failures++, 6));
      log("Automatic backup failed; will retry");
    }
    schedule(next > Date.now() ? Math.min(cadence, next - Date.now()) : cadence);
  }
  if (config.enabled) schedule(0);
  return () => {
    stopped = true;
    clearTimeout(timer);
  };
}
