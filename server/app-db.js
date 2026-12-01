import { Pool } from "pg";
const IDLE_TIMEOUT_MS = 24e4;
let pool;
function getDatabaseUrl() {
  return process.env.SUPABASE_DB_URL || process.env.DATABASE_URL || "";
}
function getAppPool() {
  const databaseUrl = getDatabaseUrl();
  if (!databaseUrl) throw new Error("SUPABASE_DB_URL or DATABASE_URL is not configured.");
  if (!pool) {
    pool = new Pool({
      connectionString: databaseUrl,
      max: 10,
      idleTimeoutMillis: IDLE_TIMEOUT_MS,
      connectionTimeoutMillis: 1e4,
      maxUses: 7500
    });
    pool.on("error", (error) => console.error("[Database] Idle client error:", error));
  }
  return pool;
}
function toPostgresSql(sql) {
  let index = 0;
  return sql.replace(/\?/g, () => `$${++index}`);
}
async function queryRows(sql, values = []) {
  const result = await getAppPool().query(toPostgresSql(sql), values);
  return result.rows;
}
async function execute(sql, values = []) {
  return getAppPool().query(toPostgresSql(sql), values);
}
async function withConnection(work) {
  const client = await getAppPool().connect();
  const connection = client;
  connection.execute = (sql, values = []) => client.query(toPostgresSql(sql), values);
  try {
    return await work(connection);
  } finally {
    client.release();
  }
}
export {
  execute,
  getAppPool,
  getDatabaseUrl,
  queryRows,
  withConnection
};
