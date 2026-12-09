import { NextResponse } from "next/server";
import { checkDatabaseHealth } from "@/lib/db";
import { jsonDtoResponse, readinessResponseDtoSchema } from "@/lib/http/dto";

export const dynamic = "force-dynamic";

export async function GET(): Promise<NextResponse> {
  const dbHealthy = await checkDatabaseHealth();
  const status = dbHealthy ? 200 : 503;

  return jsonDtoResponse(
    readinessResponseDtoSchema,
    {
      status: dbHealthy ? "ok" : "error",
      checks: {
        database: dbHealthy ? "ok" : "unavailable",
      },
      timestamp: new Date().toISOString(),
    },
    {
      status,
      headers: {
        "Cache-Control": "no-store",
      },
    },
  );
}
