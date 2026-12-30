import { afterEach, describe, expect, it, vi } from "vitest";
import { fetchRules, parseRules, rawUrl } from "../src/rules.js";
import { docOf } from "./helpers.js";

describe("parseRules", () => {
  it("reads a page made of bullets and a page made of paragraphs", () => {
    const harbor = docOf("harbor-lofts");
    const pine = docOf("pine-court");
    expect([harbor.sections.size, harbor.rules.length]).toEqual([9, 36]);
    expect([pine.sections.size, pine.rules.length]).toEqual([11, 41]);
    expect(pine.rules.map((r) => r.text)).toContain("A missing key costs $60 and forces a lock change.");
  });

  it("keeps the previous sentence when a sentence makes no sense alone", () => {
    const texts = [...docOf("harbor-lofts").rules, ...docOf("pine-court").rules].map((r) => r.text);
    expect(texts).toContain("Your door code arrives by SMS two hours before check-in. It stops working at check-out time.");
    expect(texts.filter((t) => /^(It|They|The second|Instead)\b/.test(t))).toEqual([]);
  });

  it("skips the welcome note and joins lines cut in the middle of a sentence", () => {
    const doc = parseRules("# T\n\nWelcome!\n\n## Pool\n\n- Open until\n  **8:00 PM**.\n");
    expect(doc.rules.map((r) => r.text)).toEqual(["Open until 8:00 PM."]);
  });

  it("keeps a rule's key when another rule on the page changes", () => {
    const a = parseRules("## Pool\n\nNo glass. Open daily.");
    const b = parseRules("## Pool\n\nNo glass. Closed on Mondays.");
    expect(a.rules[0]!.key).toBe(b.rules[0]!.key);
    expect(a.hash).not.toBe(b.hash);
  });
});

describe("house rules URL", () => {
  afterEach(() => vi.unstubAllGlobals());
  const answer = (body: string, type = "text/plain", status = 200) =>
    vi.stubGlobal("fetch", vi.fn(async () => new Response(body, { status, headers: { "content-type": type } })));

  it("accepts a raw file, a raw Gist and a normal Gist link", () => {
    const file = "https://raw.githubusercontent.com/o/r/main/rules.md";
    const rawGist = "https://gist.githubusercontent.com/o/abc123/raw/rules.md";
    expect(rawUrl(file)).toBe(file);
    expect(rawUrl(rawGist)).toBe(rawGist);
    expect(rawUrl("https://gist.github.com/o/abc123")).toBe("https://gist.github.com/o/abc123/raw");
    expect(() => rawUrl("https://gist.github.com/o/abc123#file-b-md")).toThrow(/Raw/);
  });

  it("refuses a web page, an error and a page with no rules", async () => {
    answer("<html>", "text/html; charset=utf-8");
    await expect(fetchRules("https://x.test/a")).rejects.toThrow(/web page/);
    answer("nope", "text/plain", 404);
    await expect(fetchRules("https://x.test/a")).rejects.toThrow(/404/);
    answer("just some text");
    await expect(fetchRules("https://x.test/a")).rejects.toThrow(/no rules/);
  });
});
