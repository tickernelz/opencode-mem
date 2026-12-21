export const OPENCODE_TIMEOUT_MS_MIN = 10_000;
export const OPENCODE_TIMEOUT_MS_MAX = 600_000;
export const OPENCODE_TIMEOUT_MS_DEFAULT = 90_000;

/**
 * Structured-output prompt timeout: non-number/non-finite values fall back to
 * the default (numeric strings are coerced first), otherwise the value is
 * clamped to [OPENCODE_TIMEOUT_MS_MIN, OPENCODE_TIMEOUT_MS_MAX].
 */
export function normalizeOpencodeTimeoutMs(value: unknown): number {
  return normalizeClampedTimeoutMs(value, {
    min: OPENCODE_TIMEOUT_MS_MIN,
    max: OPENCODE_TIMEOUT_MS_MAX,
    fallback: OPENCODE_TIMEOUT_MS_DEFAULT,
  });
}

export const USER_PROFILE_CLEANUP_TIMEOUT_MS_MIN = 10_000;
export const USER_PROFILE_CLEANUP_TIMEOUT_MS_MAX = 600_000;
export const USER_PROFILE_CLEANUP_TIMEOUT_MS_DEFAULT = 60_000;

/**
 * External profile-cleanup abort deadline: non-number/non-finite values fall
 * back to the default (numeric strings are coerced first), otherwise clamped
 * to [USER_PROFILE_CLEANUP_TIMEOUT_MS_MIN, USER_PROFILE_CLEANUP_TIMEOUT_MS_MAX].
 */
export function normalizeUserProfileCleanupTimeoutMs(value: unknown): number {
  return normalizeClampedTimeoutMs(value, {
    min: USER_PROFILE_CLEANUP_TIMEOUT_MS_MIN,
    max: USER_PROFILE_CLEANUP_TIMEOUT_MS_MAX,
    fallback: USER_PROFILE_CLEANUP_TIMEOUT_MS_DEFAULT,
  });
}

export const AUTO_CAPTURE_IDLE_DELAY_MS_MIN = 0;
export const AUTO_CAPTURE_IDLE_DELAY_MS_MAX = 3_600_000;
export const AUTO_CAPTURE_IDLE_DELAY_MS_DEFAULT = 10_000;

/**
 * Idle debounce before a session's auto-capture summary runs: non-number/
 * non-finite values fall back to the historical 10000 default (numeric strings
 * are coerced first), otherwise the value is clamped to
 * [AUTO_CAPTURE_IDLE_DELAY_MS_MIN, AUTO_CAPTURE_IDLE_DELAY_MS_MAX]. `0`
 * schedules the capture immediately after the execution-terminal event.
 */
export function normalizeAutoCaptureIdleDelayMs(value: unknown): number {
  return normalizeClampedTimeoutMs(value, {
    min: AUTO_CAPTURE_IDLE_DELAY_MS_MIN,
    max: AUTO_CAPTURE_IDLE_DELAY_MS_MAX,
    fallback: AUTO_CAPTURE_IDLE_DELAY_MS_DEFAULT,
  });
}

function normalizeClampedTimeoutMs(
  value: unknown,
  opts: { min: number; max: number; fallback: number }
): number {
  let numeric = value;
  if (typeof value === "string") {
    const trimmed = value.trim();
    if (trimmed.length === 0) return opts.fallback;
    numeric = Number(trimmed);
  }
  if (typeof numeric !== "number" || !Number.isFinite(numeric)) {
    return opts.fallback;
  }
  return Math.min(opts.max, Math.max(opts.min, numeric));
}

/**
 * Margin added to the configured structured-output timeout for the outer
 * safety-net races around generateStructuredOutput calls: the inner, more
 * informative provider timeout always fires first.
 */
export const OPENCODE_TIMEOUT_OUTER_MARGIN_MS = 30_000;

/**
 * Outer safety-net timeout wrapping one structured-output call, derived from
 * the configured timeout plus a fixed margin.
 */
export function outerStructuredOutputTimeoutMs(configured: number | undefined): number {
  return (configured ?? OPENCODE_TIMEOUT_MS_DEFAULT) + OPENCODE_TIMEOUT_OUTER_MARGIN_MS;
}
