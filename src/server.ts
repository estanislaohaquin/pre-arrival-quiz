import { buildApp } from "./app.js";
import { loadConfig } from "./config.js";

const config = loadConfig();
const { app } = buildApp(config);
if (!config.llm) app.log.warn("No LLM configured. Every question will be built by code.");
try {
  await app.listen({ port: config.port, host: config.host });
} catch (err) {
  await app.close();
  if ((err as NodeJS.ErrnoException).code !== "EADDRINUSE") throw err;
  console.error(`\nPort ${config.port} is used by another program. Choose another one, for example: PORT=${config.port + 1} npm start\n`);
  process.exit(1);
}

// Closes the database cleanly on Ctrl+C or when the host stops the app.
for (const signal of ["SIGINT", "SIGTERM"] as const) {
  process.once(signal, () => void app.close().then(() => process.exit(0)));
}
