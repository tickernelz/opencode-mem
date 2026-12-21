import { afterEach, spyOn } from "bun:test";
import * as fs from "node:fs";
import { initConfig } from "../../src/config.js";

export const normalizePath = (p: unknown) => String(p).replaceAll("\\", "/");

export function useConfigFiles() {
  let readSpy: ReturnType<typeof spyOn>;
  let existsSpy: ReturnType<typeof spyOn>;

  afterEach(() => {
    readSpy?.mockRestore();
    existsSpy?.mockRestore();
    // Reset to global-only config
    initConfig("/nonexistent-project");
  });

  return {
    exists() {
      return (existsSpy = spyOn(fs, "existsSync"));
    },
    read() {
      return (readSpy = spyOn(fs, "readFileSync"));
    },
  };
}
