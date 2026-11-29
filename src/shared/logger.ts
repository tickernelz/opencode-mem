import { sanitizeMemoryContent, sanitizeMemoryField } from "../memory/privacy.js";
import {
  appendFileSync,
  writeFileSync,
  existsSync,
  mkdirSync,
  statSync,
  renameSync,
  unlinkSync,
  readdirSync,
} from "fs";
import { homedir } from "os";
import { join } from "path";

function getLogFilePath(): string {
  return process.env.OPENCODE_MEM_LOG_FILE || join(homedir(), ".opencode-mem", "opencode-mem.log");
}

function getLogDirPath(): string {
  const logFile = getLogFilePath();
  const lastSlash = Math.max(logFile.lastIndexOf("/"), logFile.lastIndexOf("\\"));
  return lastSlash === -1 ? "." : logFile.slice(0, lastSlash);
}

const MAX_LOG_SIZE = 5 * 1024 * 1024;
const MAX_LOG_DAYS = 30;

const GLOBAL_LOGGER_KEY = Symbol.for("opencode-mem.logger.initialized");
const LAST_ROTATE_DATE_KEY = Symbol.for("opencode-mem.logger.lastRotateDate");

function formatTimestamp(d: Date): string {
  const pad = (n: number, w = 2) => String(n).padStart(w, "0");
  const offset = -d.getTimezoneOffset();
  const sign = offset >= 0 ? "+" : "-";
  const oh = pad(Math.floor(Math.abs(offset) / 60));
  const om = pad(Math.abs(offset) % 60);
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}.${pad(d.getMilliseconds(), 3)}${sign}${oh}:${om}`;
}

function formatDate(d: Date): string {
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}

function getDateStamp(): string {
  return formatDate(new Date());
}

function rotateLog() {
  const logFile = getLogFilePath();
  try {
    if (!existsSync(logFile)) return;

    const stats = statSync(logFile);
    const dateStamp = getDateStamp();
    const logDir = getLogDirPath();

    const needRotate = (() => {
      if (stats.size >= MAX_LOG_SIZE) return true;
      const lastModified = formatDate(stats.mtime);
      return dateStamp !== lastModified;
    })();

    if (!needRotate) return;

    const archiveName = join(logDir, `opencode-mem-${getArchiveDate(stats)}.log`);
    if (!existsSync(archiveName)) {
      renameSync(logFile, archiveName);
    } else {
      const oldLog = logFile + ".old";
      if (existsSync(oldLog)) unlinkSync(oldLog);
      renameSync(logFile, oldLog);
    }

    cleanupOldLogs();
  } catch {
    // ignore log rotation failures
  }
}

function getArchiveDate(stats: { mtime: Date }): string {
  return formatDate(stats.mtime);
}

function cleanupOldLogs() {
  const logDir = getLogDirPath();
  const cutoff = Date.now() - MAX_LOG_DAYS * 24 * 60 * 60 * 1000;
  try {
    if (!existsSync(logDir)) return;
    const files = readdirSync(logDir);
    for (const file of files) {
      const match = file.match(/^opencode-mem-(\d{4}-\d{2}-\d{2})\.log$/);
      if (!match) continue;
      const dateStr = match[1]!;
      const [y, m, d] = dateStr.split("-").map(Number) as [number, number, number];
      const fileDate = new Date(y, m - 1, d);
      if (fileDate.getTime() < cutoff) {
        unlinkSync(join(logDir, file));
      }
    }
  } catch {
    // ignore stale-log cleanup failures
  }
}

function ensureLoggerInitialized() {
  const logDir = getLogDirPath();
  // Re-init when the log directory changes (tests sandbox HOME / USERPROFILE).
  if ((globalThis as any)[GLOBAL_LOGGER_KEY] === logDir && existsSync(logDir)) return;
  if (!existsSync(logDir)) {
    mkdirSync(logDir, { recursive: true });
  }
  rotateLog();
  const logFile = getLogFilePath();
  writeFileSync(logFile, `\n--- Session started: ${formatTimestamp(new Date())} ---\n`, {
    flag: "a",
  });
  (globalThis as any)[GLOBAL_LOGGER_KEY] = logDir;
}

/** Read only diagnostic fields; never dump arbitrary error payloads. */
function errorDescription(error: unknown): string {
  if (error && typeof error === "object") {
    const value = error as { message?: unknown; name?: unknown; _tag?: unknown };
    const name = value.name === "Error" ? value._tag : value.name;
    for (const field of [value.message, name, value._tag, value.name]) {
      if (typeof field === "string" && field.trim()) return field;
    }
  }
  return error instanceof Error ? "Error" : String(error);
}

/** Structured fields for log payloads so callers keep `error` + stack/cause. */
export function serializeError(error: unknown): {
  error: string;
  name?: string;
  stack?: string;
  cause?: string;
} {
  if (error instanceof Error) {
    const cause = error.cause !== undefined ? errorDescription(error.cause) : undefined;
    return {
      error: sanitizeMemoryContent(errorDescription(error)),
      name: sanitizeMemoryContent(error.name),
      ...(error.stack ? { stack: sanitizeMemoryContent(error.stack) } : {}),
      ...(cause !== undefined ? { cause: sanitizeMemoryContent(cause) } : {}),
    };
  }
  return { error: sanitizeMemoryContent(errorDescription(error)) };
}

/**
 * Log without letting a logger failure escape. `log()` initialises the log
 * directory lazily and can throw on ENOSPC/EACCES; callers on a teardown path
 * must never let a diagnostic write skip the work that follows it.
 */
export function safeLog(message: string, data?: unknown): void {
  try {
    log(message, data);
  } catch {
    // swallow — the caller's cleanup matters more than this line
  }
}

export function log(message: string, data?: unknown) {
  ensureLoggerInitialized();

  const today = formatDate(new Date());
  if ((globalThis as any)[LAST_ROTATE_DATE_KEY] !== today) {
    (globalThis as any)[LAST_ROTATE_DATE_KEY] = today;
    rotateLog();
  }

  const logFile = getLogFilePath();
  const timestamp = formatTimestamp(new Date());
  // Sanitize strings before JSON escaping (notably multiline PEM blocks).
  // The replacer does not modify caller-owned diagnostic objects.
  message = sanitizeMemoryContent(message);
  // Also cover recognizable credentials used as diagnostic object keys.
  const line = sanitizeMemoryContent(
    data
      ? `[${timestamp}] ${message}: ${JSON.stringify(data, sanitizeMemoryField)}\n`
      : `[${timestamp}] ${message}\n`
  );
  try {
    appendFileSync(logFile, line);
  } catch (error) {
    const code = (error as NodeJS.ErrnoException)?.code;
    if (code !== "ENOENT") throw error;
    // Directory may have been removed after init (parallel test sandboxes).
    (globalThis as any)[GLOBAL_LOGGER_KEY] = undefined;
    ensureLoggerInitialized();
    appendFileSync(logFile, line);
  }
}
