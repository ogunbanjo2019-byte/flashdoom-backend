import "dotenv/config";
import fs from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import pg from "pg";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const schemaPath = path.resolve(__dirname, "../database/schema.sql");
const schema = await fs.readFile(schemaPath, "utf8");
const databaseUrl = process.env.SUPABASE_DB_URL || process.env.DATABASE_URL;
if (!databaseUrl) throw new Error("SUPABASE_DB_URL or DATABASE_URL is required.");

const pool = new pg.Pool({ connectionString: databaseUrl });
try {
  await pool.query(schema);
  console.log("PostgreSQL schema is ready.");
} finally {
  await pool.end();
}
