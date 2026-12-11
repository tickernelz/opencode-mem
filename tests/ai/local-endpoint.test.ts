import { describe, expect, it } from "bun:test";
import {
  bearerAuthHeader,
  isLoopbackApiUrl,
  isMemoryApiKeyOptional,
} from "../../src/ai/local-endpoint.js";

describe("local endpoint helpers", () => {
  it.each([
    "http://127.0.0.1:8000/v1",
    "http://127.1.2.3:8000/v1",
    "http://localhost:1234/v1",
    "http://LOCALHOST:1234/v1",
    "http://[::1]:8000/v1",
    "https://localhost:8000/v1",
  ])("treats %s as loopback", (url) => {
    expect(isLoopbackApiUrl(url)).toBe(true);
  });

  it.each([
    undefined,
    "",
    "not a url",
    "ftp://localhost/v1",
    "file://127.0.0.1/v1",
    "http://user:pass@localhost/v1",
    "http://127.0.0.1@example.com/v1",
    "https://api.openai.com/v1",
    "http://192.168.1.20:8000/v1",
    "http://0.0.0.0:8000/v1",
    "http://localhost.example.com/v1",
    "http://api.localhost/v1",
    "http://127.0.0.1.example.com/v1",
  ])("does not treat %s as loopback", (url) => {
    expect(isLoopbackApiUrl(url)).toBe(false);
  });

  it("makes the key optional only for openai-chat (the default provider)", () => {
    expect(isMemoryApiKeyOptional("openai-chat", "http://127.0.0.1:8000/v1")).toBe(true);
    expect(isMemoryApiKeyOptional(undefined, "http://127.0.0.1:8000/v1")).toBe(true);
    expect(isMemoryApiKeyOptional("openai-responses", "http://127.0.0.1:8000/v1")).toBe(false);
    expect(isMemoryApiKeyOptional("requesty", "http://127.0.0.1:8000/v1")).toBe(false);
    expect(isMemoryApiKeyOptional("openai-chat", "https://api.openai.com/v1")).toBe(false);
  });

  it("omits the Authorization header without a key", () => {
    expect(bearerAuthHeader(undefined)).toEqual({});
    expect(bearerAuthHeader("  ")).toEqual({});
    expect(bearerAuthHeader("  sk-test  ")).toEqual({ Authorization: "Bearer sk-test" });
  });
});
