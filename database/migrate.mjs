import { createHash } from "node:crypto";
import { readdir, readFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import pg from "pg";
import "dotenv/config";

const migrationDirectory = fileURLToPath(new URL("./migrations/", import.meta.url));
const pool = new pg.Pool({
  connectionString: process.env["DATABASE_URL"],
  ssl: process.env["DATABASE_SSL"] === "false" ? false : { rejectUnauthorized: true },
});

if (!process.env["DATABASE_URL"]) {
  throw new Error("DATABASE_URL doit être défini avant d’appliquer les migrations.");
}

const client = await pool.connect();
try {
  await client.query("SELECT pg_advisory_lock(24581017)");
  await client.query(`
    CREATE TABLE IF NOT EXISTS schema_migration (
      name text PRIMARY KEY,
      checksum text NOT NULL,
      applied_at timestamptz NOT NULL DEFAULT now()
    )
  `);

  const names = (await readdir(migrationDirectory))
    .filter((name) => /^\d{3}_[a-z0-9_-]+\.sql$/.test(name))
    .sort();
  for (const name of names) {
    const sql = await readFile(new URL(`./migrations/${name}`, import.meta.url), "utf8");
    const checksum = createHash("sha256").update(sql).digest("hex");
    const applied = await client.query("SELECT checksum FROM schema_migration WHERE name = $1", [
      name,
    ]);
    if (applied.rows[0]) {
      if (applied.rows[0].checksum !== checksum) {
        throw new Error(`La migration déjà appliquée ${name} a été modifiée.`);
      }
      continue;
    }

    await client.query("BEGIN");
    try {
      await client.query(sql);
      await client.query("INSERT INTO schema_migration (name, checksum) VALUES ($1, $2)", [
        name,
        checksum,
      ]);
      await client.query("COMMIT");
      console.log(`Migration appliquée : ${name}`);
    } catch (error) {
      await client.query("ROLLBACK");
      throw error;
    }
  }
} finally {
  await client.query("SELECT pg_advisory_unlock(24581017)");
  client.release();
  await pool.end();
}
