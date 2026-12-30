import { createServer, type RequestListener, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { afterEach, expect, it } from "vitest";
import { createLlm, type LlmCall } from "../src/llm.js";

let server: Server | undefined;
afterEach(() => { server?.closeAllConnections(); server?.close(); });

async function setup(handler: RequestListener, timeoutMs = 1000) {
  server = createServer(handler);
  await new Promise<void>((r) => server!.listen(0, "127.0.0.1", r));
  const calls: LlmCall[] = [];
  const baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  const llm = createLlm(
    { baseUrl, apiKey: "k", model: "writer", verifierModel: "checker", jsonMode: "json_schema", reasoningEffort: "", timeoutMs, budgetMs: 5000 },
    (c) => calls.push(c),
  );
  const ask = (deadline = AbortSignal.timeout(5000)) =>
    llm({ purpose: "verify", system: "s", user: "u", schemaName: "x", schema: {}, deadline });
  return { ask, calls };
}
const reply = (content: string): RequestListener => (_req, res) =>
  void res.end(JSON.stringify({ choices: [{ message: { content } }], usage: { total_tokens: 7 } }));

it("returns the parsed JSON and records the call", async () => {
  const { ask, calls } = await setup(reply('```json\n{"a":1}\n```'));
  expect(await ask()).toEqual({ a: 1 });
  expect(calls[0]).toMatchObject({ model: "checker", ok: true, tokens: 7 });
});

it("gives up on a server that never answers", async () => {
  const { ask, calls } = await setup(() => {}, 100);
  await expect(ask()).rejects.toThrow("timeout");
  expect(calls[0]).toMatchObject({ ok: false, error: "timeout" });
});

it("stops when the time for the whole quiz is over", async () => {
  const { ask } = await setup(() => {}, 5000);
  await expect(ask(AbortSignal.timeout(100))).rejects.toThrow("timeout");
});

it("fails cleanly on an HTTP error, bad JSON or an empty reply", async () => {
  await expect((await setup((_q, r) => void r.writeHead(429).end("slow down"))).ask()).rejects.toThrow(/429/);
  server!.close();
  await expect((await setup(reply("not json"))).ask()).rejects.toThrow();
  server!.close();
  await expect((await setup(reply(""))).ask()).rejects.toThrow(/no content/);
});
