/** Start the game server. Needs no configuration; see .env.example for what can be set. */
import { createApp } from "./app.ts";
import { loadConfig } from "./config.ts";

const config = loadConfig();
const app = await createApp({ config });
app.server.listen(config.port, config.host, () => {
  console.log(`MoleculeForge game server: ${config.publicUrl}`);
  console.log(`  database: ${config.databaseUrl ? "PostgreSQL" : `SQLite, ${config.sqlitePath}`}`);
  console.log(`  ranking: ${config.redisUrl ? "Redis" : "in process"}; mail: ${app.mailer ? (app.mailer.kind === "outbox" ? "development outbox at /api/dev/outbox" : app.mailer.kind) : "not configured, so sign-up by email is off"}`);
});
for (const signal of ["SIGINT", "SIGTERM"] as const) {
  process.once(signal, () => void app.close().then(() => process.exit(0)));
}
