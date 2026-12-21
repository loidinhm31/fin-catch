import { describe, expect, it } from "vitest";
import {
  FC_MI_BRIDGE_NS,
  miFlowIgnoreDecisionId,
  miFlowRowId,
  uuidV5,
} from "./uuid-v5";

const DNS_NAMESPACE = "6ba7b810-9dad-11d1-80b4-00c04fd430c8";

describe("uuidV5", () => {
  it("matches the RFC 4122 / Python test vector for DNS www.example.com", async () => {
    const id = await uuidV5(DNS_NAMESPACE, "www.example.com");
    expect(id).toBe("2ed6657d-e927-568b-95e1-2665a8aea6a2");
  });

  it("is deterministic and sets version 5 and RFC 4122 variant bits", async () => {
    const first = await uuidV5(FC_MI_BRIDGE_NS, "mi:leg-123");
    const second = await uuidV5(FC_MI_BRIDGE_NS, "mi:leg-123");
    expect(first).toBe(second);
    expect(first).toMatch(
      /^[0-9a-f]{8}-[0-9a-f]{4}-5[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/,
    );
  });

  it("produces distinct IDs for different names and prefixes", async () => {
    const rowId = await miFlowRowId("leg-abc");
    const ignoreId = await miFlowIgnoreDecisionId("leg-abc");
    const otherRowId = await miFlowRowId("leg-def");

    expect(rowId).not.toBe(ignoreId);
    expect(rowId).not.toBe(otherRowId);
  });

  it("handles UTF-8 names deterministically", async () => {
    const first = await uuidV5(FC_MI_BRIDGE_NS, "mi:tài-khoản-đầu-tư");
    const second = await uuidV5(FC_MI_BRIDGE_NS, "mi:tài-khoản-đầu-tư");
    expect(first).toBe(second);
  });

  it("rejects invalid namespace UUIDs", async () => {
    await expect(uuidV5("not-a-uuid", "example")).rejects.toThrow(
      "Invalid UUID namespace",
    );
  });
});
