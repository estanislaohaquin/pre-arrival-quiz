// Serves ./rules over HTTP, so the app can be tried before the files are published.
import { readFile } from "node:fs/promises";
import { createServer } from "node:http";
import { basename } from "node:path";

const port = Number(process.env.RULES_PORT ?? 8081);
createServer(async (req, res) => {
  try {
    const body = await readFile(new URL(`../rules/${basename(req.url ?? "")}`, import.meta.url));
    res.writeHead(200, { "content-type": "text/markdown; charset=utf-8" }).end(body);
  } catch {
    res.writeHead(404).end("not found");
  }
}).listen(port, "127.0.0.1", () => console.log(`House rules on http://localhost:${port}/`));
