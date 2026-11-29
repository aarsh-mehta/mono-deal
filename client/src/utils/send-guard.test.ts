import { describe, expect, it } from "bun:test";
import { createSendGuard } from "./send-guard.ts";

describe("send guard", () => {
  it("lets the first request through and holds back the same one right after", () => {
    const guard = createSendGuard({ now: () => 0 });
    expect(guard.allow("bank:c1")).toBe(true);
    expect(guard.allow("bank:c1")).toBe(false);
  });

  it("does not mix up different requests", () => {
    const guard = createSendGuard({ now: () => 0 });
    expect(guard.allow("bank:c1")).toBe(true);
    expect(guard.allow("bank:c2")).toBe(true);
    expect(guard.allow("end")).toBe(true);
  });

  it("lets the same request go again once the window has passed", () => {
    let t = 0;
    const guard = createSendGuard({ ttlMs: 1000, now: () => t });
    expect(guard.allow("end")).toBe(true);
    t = 999;
    expect(guard.allow("end")).toBe(false);
    t = 1000;
    expect(guard.allow("end")).toBe(true);
  });

  it("lets a request be tried again after it was released or the guard was reset", () => {
    const guard = createSendGuard({ now: () => 0 });
    guard.allow("pay:a1:0");
    guard.allow("bank:c1");
    guard.release("pay:a1:0");
    expect(guard.allow("pay:a1:0")).toBe(true);
    guard.reset();
    expect(guard.allow("bank:c1")).toBe(true);
  });
});
