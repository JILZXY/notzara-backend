import { createClient } from "redis";
import { getAuthEnv } from "@/lib/env";

type AuthRedisClient = ReturnType<typeof createClient>;

const globalForAuthRedis = globalThis as typeof globalThis & {
  notzaraAuthRedis?: AuthRedisClient;
  notzaraAuthRedisConnect?: Promise<void>;
};

function getClient(): AuthRedisClient {
  if (!globalForAuthRedis.notzaraAuthRedis) {
    globalForAuthRedis.notzaraAuthRedis = createClient({ url: getAuthEnv().REDIS_URL });
    globalForAuthRedis.notzaraAuthRedis.on("error", (error: Error) => {
      // Error messages may contain connection details; only log the error type.
      console.error("auth.redis.error", { errorName: error.name });
    });
  }
  return globalForAuthRedis.notzaraAuthRedis;
}

export async function getAuthRedis(): Promise<AuthRedisClient> {
  const client = getClient();
  if (!client.isOpen) {
    if (!globalForAuthRedis.notzaraAuthRedisConnect) {
      globalForAuthRedis.notzaraAuthRedisConnect = client.connect().then(() => undefined).finally(() => {
        globalForAuthRedis.notzaraAuthRedisConnect = undefined;
      });
    }
    await globalForAuthRedis.notzaraAuthRedisConnect;
  }
  return client;
}

export async function disconnectAuthRedis(): Promise<void> {
  const client = globalForAuthRedis.notzaraAuthRedis;
  if (client?.isOpen) await client.quit();
  globalForAuthRedis.notzaraAuthRedis = undefined;
  globalForAuthRedis.notzaraAuthRedisConnect = undefined;
}
