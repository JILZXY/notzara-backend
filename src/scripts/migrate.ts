import { execFileSync } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { Pool, type PoolClient } from "pg";
import { getMigrateEnv } from "../lib/env";

const PG_ROLE_NAME_PATTERN = /^[a-z_][a-z0-9_]{0,62}$/;

interface RoleCredentials {
  username: string;
  password: string;
}

function parseRoleCredentials(connectionString: string, label: string): RoleCredentials {
  const parsed = new URL(connectionString);
  const username = decodeURIComponent(parsed.username);
  const password = decodeURIComponent(parsed.password);

  if (!PG_ROLE_NAME_PATTERN.test(username)) {
    throw new Error(`Invalid PostgreSQL role name in ${label}`);
  }
  if (!password) {
    throw new Error(`Missing PostgreSQL role password in ${label}`);
  }

  return { username, password };
}

async function ensureRole(client: PoolClient, creds: RoleCredentials): Promise<void> {
  await client.query("BEGIN");
  try {
    await client.query(
      "SELECT set_config('notzara.target_role', $1, true), set_config('notzara.target_pass', $2, true)",
      [creds.username, creds.password],
    );

    await client.query(`
      DO $$
      DECLARE
        v_role text := current_setting('notzara.target_role');
        v_pass text := current_setting('notzara.target_pass');
        v_db   text := current_database();
      BEGIN
        IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = v_role) THEN
          EXECUTE format(
            'CREATE ROLE %I WITH LOGIN PASSWORD %L NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION NOBYPASSRLS',
            v_role,
            v_pass
          );
        ELSE
          EXECUTE format(
            'ALTER ROLE %I WITH LOGIN PASSWORD %L NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION NOBYPASSRLS',
            v_role,
            v_pass
          );
        END IF;

        EXECUTE format('GRANT CONNECT ON DATABASE %I TO %I', v_db, v_role);
      END
      $$;
    `);

    await client.query("COMMIT");
  } catch (error) {
    await client.query("ROLLBACK");
    throw error;
  }
}

async function ensureMigrationTrackingTable(client: PoolClient): Promise<void> {
  await client.query(`
    CREATE SCHEMA IF NOT EXISTS app;
    CREATE TABLE IF NOT EXISTS app._sql_migrations (
      filename text PRIMARY KEY,
      checksum text NOT NULL,
      applied_at timestamptz NOT NULL DEFAULT now()
    );
    REVOKE ALL ON TABLE app._sql_migrations FROM PUBLIC;
  `);
}

async function applyManualSqlMigrations(client: PoolClient): Promise<void> {
  const sqlDir = path.resolve(process.cwd(), "prisma", "sql");
  if (!fs.existsSync(sqlDir)) {
    console.log("No prisma/sql directory found; skipping manual SQL migrations.");
    return;
  }

  const files = fs
    .readdirSync(sqlDir, { withFileTypes: true })
    .filter((entry) => entry.isFile() && entry.name.endsWith(".sql"))
    .map((entry) => entry.name)
    .sort((a, b) => a.localeCompare(b));

  await ensureMigrationTrackingTable(client);

  for (const filename of files) {
    const rawSql = fs.readFileSync(path.join(sqlDir, filename), "utf8").replace(/\r\n/g, "\n");
    const checksum = crypto.createHash("sha256").update(rawSql, "utf8").digest("hex");

    const existing = await client.query<{ checksum: string }>(
      "SELECT checksum FROM app._sql_migrations WHERE filename = $1",
      [filename],
    );

    const appliedRow = existing.rows[0];
    if (appliedRow) {
      if (appliedRow.checksum !== checksum) {
        throw new Error(`Checksum mismatch for already-applied SQL migration: ${filename}`);
      }
      console.log(`SQL migration already applied: ${filename}`);
      continue;
    }

    await client.query("BEGIN");
    try {
      await client.query(rawSql);
      await client.query(
        "INSERT INTO app._sql_migrations (filename, checksum) VALUES ($1, $2)",
        [filename, checksum],
      );
      await client.query("COMMIT");
      console.log(`Applied SQL migration: ${filename}`);
    } catch (error) {
      await client.query("ROLLBACK");
      throw error;
    }
  }
}

function hasPendingPrismaMigrations(): boolean {
  const migrationsDir = path.resolve(process.cwd(), "prisma", "migrations");
  if (!fs.existsSync(migrationsDir)) {
    return false;
  }
  const entries = fs.readdirSync(migrationsDir, { withFileTypes: true });
  return entries.some((entry) => entry.isDirectory());
}

async function main(): Promise<void> {
  const env = getMigrateEnv();
  const appRole = parseRoleCredentials(env.DATABASE_URL, "DATABASE_URL");
  const systemRole = parseRoleCredentials(env.DATABASE_URL_SYSTEM, "DATABASE_URL_SYSTEM");

  const pool = new Pool({
    connectionString: env.DATABASE_URL_OWNER,
    max: 2,
    connectionTimeoutMillis: 10_000,
  });

  try {
    const client = await pool.connect();
    try {
      await client.query("SELECT 1");
      await ensureRole(client, appRole);
      console.log(`Ensured least-privilege role: ${appRole.username}`);
      await ensureRole(client, systemRole);
      console.log(`Ensured least-privilege role: ${systemRole.username}`);
      await applyManualSqlMigrations(client);
    } finally {
      client.release();
    }
  } finally {
    await pool.end();
  }

  if (hasPendingPrismaMigrations()) {
    console.log("Applying Prisma migrations...");
    execFileSync("npx", ["--no-install", "prisma", "migrate", "deploy"], {
      stdio: "inherit",
      env: process.env,
    });
  } else {
    console.log("No Prisma migrations found; skipping prisma migrate deploy.");
  }

  console.log("Database bootstrap and migration completed.");
}

main().catch((error: unknown) => {
  const message = error instanceof Error ? error.message : "Unknown migration error";
  console.error(`Migration failed: ${message}`);
  process.exit(1);
});
