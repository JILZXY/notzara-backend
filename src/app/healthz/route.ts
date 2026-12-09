import { NextResponse } from "next/server";
import { healthResponseDtoSchema, jsonDtoResponse } from "@/lib/http/dto";

export const dynamic = "force-dynamic";

export async function GET(): Promise<NextResponse> {
  return jsonDtoResponse(
    healthResponseDtoSchema,
    {
      status: "ok",
      service: "notzara-app",
      timestamp: new Date().toISOString(),
    },
    {
      status: 200,
      headers: {
        "Cache-Control": "no-store",
      },
    },
  );
}
