import { describe, expect, it, mock } from "bun:test";
import { withTimeout } from "../../src/host/plugin.js";

describe("plugin setup timeout", () => {
  it("disposes a runtime that finishes after the host gave up", async () => {
    let finish!: (value: string) => void;
    const startup = new Promise<string>((resolve) => {
      finish = resolve;
    });
    const dispose = mock(async (_value: string) => {});
    await expect(withTimeout(startup, 1, "startup", dispose)).rejects.toThrow("startup timed out");
    expect(dispose).not.toHaveBeenCalled();
    finish("runtime");
    await startup;
    expect(dispose).toHaveBeenCalledTimes(1);
    expect(dispose).toHaveBeenCalledWith("runtime");
  });

  it("leaves successful setup under host ownership", async () => {
    const dispose = mock(async () => {});
    expect(await withTimeout(Promise.resolve("runtime"), 1, "startup", dispose)).toBe("runtime");
    await Bun.sleep(5);
    expect(dispose).not.toHaveBeenCalled();
  });
});
