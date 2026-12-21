import { CONFIG, onBackupConfigChange } from "../config.js";
import { log } from "../shared/logger.js";

type Scheduler = { startBackupScheduler(): () => void };

// Locations share CONFIG and the underlying store. Only ready locations hold a lease.
export function createBackupLifecycle(load: () => Promise<Scheduler>) {
  let owners = 0;
  let unsubscribe: (() => void) | undefined;
  let stop: (() => void) | undefined;
  let generation = 0;

  function reconcile() {
    const current = ++generation;
    try {
      stop?.();
    } catch (error) {
      log("Backup scheduler stop failed", { error: String(error) });
    }
    stop = undefined;
    if (!owners || !CONFIG.backup.enabled) return;
    void load()
      .then(({ startBackupScheduler }) => {
        // A reload or final disposal can win the race with the lazy import.
        if (current === generation) stop = startBackupScheduler();
      })
      .catch((error) => log("Backup scheduler start failed", { error: String(error) }));
  }

  return (storageReady?: Promise<boolean>) => {
    let disposed = false;
    let acquired = false;
    void (storageReady ?? Promise.resolve(true))
      .then((ready) => {
        if (disposed || !ready) return;
        acquired = true;
        if (++owners === 1) {
          unsubscribe = onBackupConfigChange(reconcile);
          reconcile();
        }
      })
      .catch((error) => log("Backup storage unavailable", { error: String(error) }));
    return () => {
      if (disposed) return;
      disposed = true;
      if (acquired && --owners === 0) {
        unsubscribe?.();
        unsubscribe = undefined;
        reconcile();
      }
    };
  };
}

export const attachBackupScheduler = createBackupLifecycle(() => import("../backup/scheduler.js"));
