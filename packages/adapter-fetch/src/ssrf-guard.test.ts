import { describe, it, expect } from "vitest";
import {
  isSsrfBlocked,
  isPrivateIp,
  resolvePublicAddresses,
} from "./ssrf-guard.js";

describe("isSsrfBlocked", () => {
  it("blocks 127.0.0.1", () => {
    expect(isSsrfBlocked("http://127.0.0.1/path")).toBe(true);
  });

  it("blocks 192.168.1.1", () => {
    expect(isSsrfBlocked("http://192.168.1.1/")).toBe(true);
  });

  it("blocks 10.0.0.1", () => {
    expect(isSsrfBlocked("http://10.0.0.1/")).toBe(true);
  });

  it("blocks 169.254.169.254 (AWS metadata)", () => {
    expect(isSsrfBlocked("http://169.254.169.254/latest/meta-data/")).toBe(
      true,
    );
  });

  it("blocks metadata.google.internal", () => {
    expect(isSsrfBlocked("http://metadata.google.internal/")).toBe(true);
  });

  it("blocks IPv6-mapped loopback (Node-normalized form)", () => {
    expect(isSsrfBlocked("http://[::ffff:127.0.0.1]/")).toBe(true);
    expect(isSsrfBlocked("http://[::ffff:7f00:1]/")).toBe(true);
  });

  it.each([
    "fe90::1",
    "febf::1",
    "fec0::1",
    "ff02::1",
    "64:ff9b::7f00:1",
    "2002:7f00:1::",
    "::7f00:1",
  ])("blocks the non-global IPv6 address %s", (address) => {
    expect(isPrivateIp(address)).toBe(true);
    expect(isSsrfBlocked(`http://[${address}]/`)).toBe(true);
  });

  it.each([
    "2606:4700::1111",
    "2001:4860:4860::8888",
    "64:ff9b::808:808",
    "::ffff:808:808",
  ])("allows the public IPv6 address %s", (address) => {
    expect(isPrivateIp(address)).toBe(false);
  });

  it.each(["10.example.com", "127.0.0.1.nip.example", "224.example.org"])(
    "does not treat the hostname %s as a private IP",
    (hostname) => {
      expect(isPrivateIp(hostname)).toBe(false);
      expect(isSsrfBlocked(`https://${hostname}/`)).toBe(false);
    },
  );

  it("blocks localhost", () => {
    expect(isSsrfBlocked("http://localhost:3000/")).toBe(true);
  });

  it("allows https://example.com", () => {
    expect(isSsrfBlocked("https://example.com")).toBe(false);
  });

  it("allows https://api.example.com", () => {
    expect(isSsrfBlocked("https://api.example.com/v1/data")).toBe(false);
  });

  it("blocks file:// scheme", () => {
    expect(isSsrfBlocked("file:///etc/passwd")).toBe(true);
  });

  it("blocks *.local hostnames", () => {
    expect(isSsrfBlocked("http://myservice.local/api")).toBe(true);
  });

  it("blocks 172.16.x.x (private class B)", () => {
    expect(isSsrfBlocked("http://172.16.0.1/")).toBe(true);
  });

  it("blocks 172.31.x.x (private class B upper bound)", () => {
    expect(isSsrfBlocked("http://172.31.255.255/")).toBe(true);
  });

  it("allows 172.32.x.x (not private)", () => {
    expect(isSsrfBlocked("http://172.32.0.1/")).toBe(false);
  });

  it("returns true for malformed URLs", () => {
    expect(isSsrfBlocked("not a url")).toBe(true);
  });
});

describe("resolvePublicAddresses", () => {
  it("pins a public IP literal", async () => {
    const r = await resolvePublicAddresses("https://1.1.1.1/");
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.value.pinnedIp).toBe("1.1.1.1");
  });

  it("rejects DNS answers that include a private IP (rebinding risk)", async () => {
    const r = await resolvePublicAddresses("https://evil.example/", {
      lookup: async () => [
        { address: "8.8.8.8", family: 4 },
        { address: "127.0.0.1", family: 4 },
      ],
    });
    expect(r.ok).toBe(false);
    if (r.ok) return;
    expect(r.error.code).toBe("NETWORK_SSRF_BLOCKED");
    expect(r.error.message).toContain("127.0.0.1");
  });

  it("prefers IPv4 for the pinned connect address", async () => {
    const r = await resolvePublicAddresses("https://dual.example/", {
      lookup: async () => [
        { address: "2001:4860:4860::8888", family: 6 },
        { address: "8.8.8.8", family: 4 },
      ],
    });
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.value.pinnedIp).toBe("8.8.8.8");
  });

  it("isPrivateIp covers CGNAT and link-local", () => {
    expect(isPrivateIp("100.64.0.1")).toBe(true);
    expect(isPrivateIp("169.254.1.1")).toBe(true);
    expect(isPrivateIp("8.8.8.8")).toBe(false);
  });

  it("rejects non-public reserved IPv4 ranges", () => {
    expect(isPrivateIp("0.0.0.1")).toBe(true);
    expect(isPrivateIp("198.18.0.1")).toBe(true);
    expect(isPrivateIp("224.0.0.1")).toBe(true);
  });

  it("allowlist rejects hosts outside suffixes", async () => {
    const r = await resolvePublicAddresses("https://evil.example/", {
      lookup: async () => [{ address: "8.8.8.8", family: 4 }],
      allowedHostSuffixes: ["allowed.org"],
    });
    expect(r.ok).toBe(false);
    if (r.ok) return;
    expect(r.error.message).toContain("allowedHostSuffixes");
  });

  it("allowlist accepts matching suffix", async () => {
    const r = await resolvePublicAddresses("https://docs.allowed.org/page", {
      lookup: async () => [{ address: "8.8.8.8", family: 4 }],
      allowedHostSuffixes: ["allowed.org"],
    });
    expect(r.ok).toBe(true);
  });
});
