import { describe, expect, it } from "bun:test";
import { normalizePath, useConfigFiles } from "./config-fixture.js";
import {
  initConfig,
  CONFIG,
  normalizeOpencodeTimeoutMs,
  normalizeAutoCaptureIdleDelayMs,
  AUTO_CAPTURE_IDLE_DELAY_MS_DEFAULT,
  outerStructuredOutputTimeoutMs,
  OPENCODE_TIMEOUT_MS_DEFAULT,
} from "../../src/config.js";

describe("capture and model settings", () => {
  const files = useConfigFiles();

  it("parses opencodeVariant when set and treats blank values as unset", () => {
    files
      .exists()
      .mockImplementation((p: unknown) =>
        normalizePath(p).includes(".config/opencode/opencode-mem")
      );
    const readSpy = files.read();

    readSpy.mockReturnValue(
      JSON.stringify({
        opencodeProvider: "newapi",
        opencodeModel: "grok-4.7",
        opencodeVariant: "xhigh",
      }) as any
    );
    initConfig("/some/project");
    expect(CONFIG.opencodeVariant).toBe("xhigh");

    readSpy.mockReturnValue(
      JSON.stringify({
        opencodeProvider: "newapi",
        opencodeModel: "grok-4.7",
        opencodeVariant: "   ",
      }) as any
    );
    initConfig("/some/project");
    expect(CONFIG.opencodeVariant).toBeUndefined();

    readSpy.mockReturnValue(
      JSON.stringify({
        opencodeProvider: "newapi",
        opencodeModel: "grok-4.7",
      }) as any
    );
    initConfig("/some/project");
    expect(CONFIG.opencodeVariant).toBeUndefined();
  });

  it("parses opencodeTimeoutMs with clamping and default fallback", () => {
    files
      .exists()
      .mockImplementation((p: unknown) =>
        normalizePath(p).includes(".config/opencode/opencode-mem")
      );
    const readSpy = files.read();

    readSpy.mockReturnValue(JSON.stringify({ opencodeTimeoutMs: 180000 }) as any);
    initConfig("/some/project");
    expect(CONFIG.opencodeTimeoutMs).toBe(180000);

    // Below the floor.
    readSpy.mockReturnValue(JSON.stringify({ opencodeTimeoutMs: 500 }) as any);
    initConfig("/some/project");
    expect(CONFIG.opencodeTimeoutMs).toBe(10000);

    // Above the ceiling.
    readSpy.mockReturnValue(JSON.stringify({ opencodeTimeoutMs: 9_999_999 }) as any);
    initConfig("/some/project");
    expect(CONFIG.opencodeTimeoutMs).toBe(600000);

    // Non-finite values fall back to the default.
    readSpy.mockReturnValue(JSON.stringify({ opencodeTimeoutMs: Number.POSITIVE_INFINITY }) as any);
    initConfig("/some/project");
    expect(CONFIG.opencodeTimeoutMs).toBe(90000);

    // Numeric strings are coerced (common in hand-edited JSONC).
    readSpy.mockReturnValue(JSON.stringify({ opencodeTimeoutMs: "180000" }) as any);
    initConfig("/some/project");
    expect(CONFIG.opencodeTimeoutMs).toBe(180000);

    // Unset keeps the default.
    readSpy.mockReturnValue(JSON.stringify({}) as any);
    initConfig("/some/project");
    expect(CONFIG.opencodeTimeoutMs).toBe(90000);
  });

  it("parses userProfileCleanupTimeoutMs with clamping and default fallback", () => {
    files
      .exists()
      .mockImplementation((p: unknown) =>
        normalizePath(p).includes(".config/opencode/opencode-mem")
      );
    const readSpy = files.read();

    readSpy.mockReturnValue(JSON.stringify({ userProfileCleanupTimeoutMs: 180000 }) as any);
    initConfig("/some/project");
    expect(CONFIG.userProfileCleanupTimeoutMs).toBe(180000);

    readSpy.mockReturnValue(JSON.stringify({ userProfileCleanupTimeoutMs: 500 }) as any);
    initConfig("/some/project");
    expect(CONFIG.userProfileCleanupTimeoutMs).toBe(10000);

    readSpy.mockReturnValue(JSON.stringify({ userProfileCleanupTimeoutMs: 9_999_999 }) as any);
    initConfig("/some/project");
    expect(CONFIG.userProfileCleanupTimeoutMs).toBe(600000);

    readSpy.mockReturnValue(
      JSON.stringify({ userProfileCleanupTimeoutMs: Number.POSITIVE_INFINITY }) as any
    );
    initConfig("/some/project");
    expect(CONFIG.userProfileCleanupTimeoutMs).toBe(60000);

    readSpy.mockReturnValue(JSON.stringify({ userProfileCleanupTimeoutMs: "180000" }) as any);
    initConfig("/some/project");
    expect(CONFIG.userProfileCleanupTimeoutMs).toBe(180000);

    readSpy.mockReturnValue(JSON.stringify({}) as any);
    initConfig("/some/project");
    expect(CONFIG.userProfileCleanupTimeoutMs).toBe(60000);
  });

  it("parses autoCaptureProviderOrder with default fallback", () => {
    files
      .exists()
      .mockImplementation((p: unknown) =>
        normalizePath(p).includes(".config/opencode/opencode-mem")
      );
    const readSpy = files.read();

    readSpy.mockReturnValue(JSON.stringify({ autoCaptureProviderOrder: "external-first" }) as any);
    initConfig("/some/project");
    expect(CONFIG.autoCaptureProviderOrder).toBe("external-first");

    readSpy.mockReturnValue(JSON.stringify({ autoCaptureProviderOrder: "opencode-first" }) as any);
    initConfig("/some/project");
    expect(CONFIG.autoCaptureProviderOrder).toBe("opencode-first");

    // Invalid / unset fall back to the historical default.
    readSpy.mockReturnValue(JSON.stringify({ autoCaptureProviderOrder: "bogus" }) as any);
    initConfig("/some/project");
    expect(CONFIG.autoCaptureProviderOrder).toBe("opencode-first");

    readSpy.mockReturnValue(JSON.stringify({}) as any);
    initConfig("/some/project");
    expect(CONFIG.autoCaptureProviderOrder).toBe("opencode-first");
  });

  it("parses chatMessage.captureChildSessions and cacheStableRecall from the global config", () => {
    files
      .exists()
      .mockImplementation((p: unknown) =>
        normalizePath(p).includes(".config/opencode/opencode-mem")
      );
    const readSpy = files.read();

    readSpy.mockReturnValue(
      JSON.stringify({
        chatMessage: { captureChildSessions: true, cacheStableRecall: true },
      }) as any
    );
    initConfig("/some/project");
    expect(CONFIG.chatMessage.captureChildSessions).toBe(true);
    expect(CONFIG.chatMessage.cacheStableRecall).toBe(true);

    readSpy.mockReturnValue(JSON.stringify({ chatMessage: {} }) as any);
    initConfig("/some/project");
    expect(CONFIG.chatMessage.captureChildSessions).toBe(false);
    expect(CONFIG.chatMessage.cacheStableRecall).toBe(false);
  });
});

describe("structured-output timeout derivation", () => {
  it("outer race = configured + 30000 so the inner timeout always fires first", () => {
    expect(outerStructuredOutputTimeoutMs(90_000)).toBe(120_000);
    expect(outerStructuredOutputTimeoutMs(180_000)).toBe(210_000);
    // Undefined falls back to the default (e.g. a partial CONFIG shape).
    expect(outerStructuredOutputTimeoutMs(undefined)).toBe(OPENCODE_TIMEOUT_MS_DEFAULT + 30_000);
  });

  it("normalizeOpencodeTimeoutMs clamps and falls back to the default", () => {
    expect(normalizeOpencodeTimeoutMs(90_000)).toBe(90_000);
    expect(normalizeOpencodeTimeoutMs(5_000)).toBe(10_000);
    expect(normalizeOpencodeTimeoutMs(1_000_000)).toBe(600_000);
    expect(normalizeOpencodeTimeoutMs(undefined)).toBe(OPENCODE_TIMEOUT_MS_DEFAULT);
    expect(normalizeOpencodeTimeoutMs(Number.NaN)).toBe(OPENCODE_TIMEOUT_MS_DEFAULT);
    expect(normalizeOpencodeTimeoutMs(Number.POSITIVE_INFINITY)).toBe(OPENCODE_TIMEOUT_MS_DEFAULT);
    expect(normalizeOpencodeTimeoutMs("180000")).toBe(180_000);
    expect(normalizeOpencodeTimeoutMs(" 240000 ")).toBe(240_000);
    expect(normalizeOpencodeTimeoutMs("abc")).toBe(OPENCODE_TIMEOUT_MS_DEFAULT);
    expect(normalizeOpencodeTimeoutMs("")).toBe(OPENCODE_TIMEOUT_MS_DEFAULT);
  });
});

describe("auto-capture idle delay config", () => {
  it("normalizeAutoCaptureIdleDelayMs clamps and falls back to 10000", () => {
    expect(normalizeAutoCaptureIdleDelayMs(1_200_000)).toBe(1_200_000);
    expect(normalizeAutoCaptureIdleDelayMs(0)).toBe(0);
    // Below the floor: negative delays would fire the timer in the past.
    expect(normalizeAutoCaptureIdleDelayMs(-5_000)).toBe(0);
    expect(normalizeAutoCaptureIdleDelayMs(7_200_000)).toBe(3_600_000);
    expect(normalizeAutoCaptureIdleDelayMs(undefined)).toBe(AUTO_CAPTURE_IDLE_DELAY_MS_DEFAULT);
    expect(normalizeAutoCaptureIdleDelayMs(Number.NaN)).toBe(AUTO_CAPTURE_IDLE_DELAY_MS_DEFAULT);
    expect(normalizeAutoCaptureIdleDelayMs("1200000")).toBe(1_200_000);
    expect(normalizeAutoCaptureIdleDelayMs("soon")).toBe(AUTO_CAPTURE_IDLE_DELAY_MS_DEFAULT);
  });

  it("defaults keep the historical 10 s debounce and no prompt opt-out", () => {
    expect(AUTO_CAPTURE_IDLE_DELAY_MS_DEFAULT).toBe(10_000);
    expect(CONFIG.autoCaptureIdleDelayMs).toBe(AUTO_CAPTURE_IDLE_DELAY_MS_DEFAULT);
    expect(CONFIG.autoCaptureIdleResetOnPrompt).toBe(false);
  });
});
