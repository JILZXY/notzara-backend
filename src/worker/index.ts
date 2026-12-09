import crypto from "node:crypto";
import http from "node:http";
import { Pool } from "pg";
import { getWorkerEnv } from "../lib/env";
import { getPeyClient } from "../lib/pey";
import { runReconciliationCycle, type ReconciliationCycleStats } from "./reconciliation";

async function main(): Promise<void> {
  const env = getWorkerEnv();

  const pool = new Pool({
    connectionString: env.DATABASE_URL_SYSTEM,
    max: 5,
    idleTimeoutMillis: 30_000,
    connectionTimeoutMillis: 5_000,
  });

  let dbHealthy = false;
  let shuttingDown = false;
  const workerId = `worker-${process.pid}-${crypto.randomUUID().slice(0, 8)}`;
  let lastCycle: ReconciliationCycleStats | null = null;

  const checkDb = async (): Promise<boolean> => {
    try {
      await pool.query("SELECT 1");
      dbHealthy = true;
      return true;
    } catch {
      dbHealthy = false;
      return false;
    }
  };

  await checkDb();

  const healthServer = http.createServer((req, res) => {
    if (req.method === "GET" && req.url === "/healthz") {
      const statusCode = !shuttingDown && dbHealthy ? 200 : 503;
      res.writeHead(statusCode, {
        "Content-Type": "application/json",
        "Cache-Control": "no-store",
      });
      res.end(
        JSON.stringify({
          status: statusCode === 200 ? "ok" : "error",
          service: "notzara-worker",
          worker_id: workerId,
          checks: {
            database: dbHealthy ? "ok" : "unavailable",
          },
          last_cycle: lastCycle,
          timestamp: new Date().toISOString(),
        }),
      );
      return;
    }

    res.writeHead(404, { "Content-Type": "application/json" });
    res.end(JSON.stringify({ error: "Not found" }));
  });

  await new Promise<void>((resolve, reject) => {
    healthServer.once("error", reject);
    healthServer.listen(env.WORKER_HEALTH_PORT, "127.0.0.1", () => {
      resolve();
    });
  });

  console.log(
    `Notzara worker started (health endpoint on 127.0.0.1:${env.WORKER_HEALTH_PORT}/healthz, poll ${env.WORKER_POLL_INTERVAL_MS}ms)`,
  );

  const peyClient = getPeyClient();
  let cycleInFlight = false;

  const runTick = async (): Promise<void> => {
    const ok = await checkDb();
    if (!ok) {
      console.warn("Worker heartbeat: database unavailable");
      return;
    }
    if (cycleInFlight || shuttingDown) {
      return;
    }
    cycleInFlight = true;
    try {
      lastCycle = await runReconciliationCycle(pool, peyClient, {
        workerId,
        retentionDays: env.WEBHOOK_PAYLOAD_RETENTION_DAYS,
      });
    } catch (error) {
      console.warn("Worker reconciliation cycle failed", {
        error: error instanceof Error ? error.message : "unknown_error",
      });
    } finally {
      cycleInFlight = false;
    }
  };

  const pollTimer = setInterval(() => {
    if (shuttingDown) {
      return;
    }
    void runTick();
  }, env.WORKER_POLL_INTERVAL_MS);

  const shutdown = async (signal: string): Promise<void> => {
    if (shuttingDown) {
      return;
    }
    shuttingDown = true;
    console.log(`Worker received ${signal}, shutting down cleanly...`);
    clearInterval(pollTimer);

    await new Promise<void>((resolve) => {
      healthServer.close(() => resolve());
    });
    await pool.end();
    process.exit(0);
  };

  process.on("SIGTERM", () => {
    void shutdown("SIGTERM");
  });
  process.on("SIGINT", () => {
    void shutdown("SIGINT");
  });
}

main().catch((error: unknown) => {
  const message = error instanceof Error ? error.message : "Unknown worker error";
  console.error(`Worker failed to start: ${message}`);
  process.exit(1);
});
