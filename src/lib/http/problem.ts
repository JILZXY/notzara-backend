import crypto from "node:crypto";
import { NextResponse } from "next/server";
import {
  BadRequestError,
  classifyErrorToProblem,
  sanitizeProblemDetail,
} from "@/lib/http/problem-core";

export * from "@/lib/http/problem-core";

export function createTraceId(): string {
  return crypto.randomUUID();
}

function problemResponse(options: {
  status: number;
  title: string;
  detail: string;
  code: string;
  instance: string;
  traceId: string;
}): NextResponse {
  const safeDetail = sanitizeProblemDetail(options.detail, options.title);
  return NextResponse.json(
    {
      type: `https://notzara.mx/problems/${options.code.toLowerCase()}`,
      title: options.title,
      status: options.status,
      detail: safeDetail,
      instance: options.instance,
      code: options.code,
      trace_id: options.traceId,
    },
    {
      status: options.status,
      headers: {
        "Content-Type": "application/problem+json",
        "Cache-Control": "no-store",
        "X-Trace-Id": options.traceId,
      },
    },
  );
}

export function mapErrorToProblemResponse(
  error: unknown,
  request: Request,
  traceId = createTraceId(),
): NextResponse {
  let instance = "/";
  try {
    instance = new URL(request.url).pathname;
  } catch {
    instance = "/";
  }

  const classified = classifyErrorToProblem(error);
  if (classified.logContext) {
    console.error("http.problem", {
      traceId,
      instance,
      status: classified.status,
      code: classified.code,
      ...classified.logContext,
    });
  }

  return problemResponse({
    status: classified.status,
    title: classified.title,
    detail: classified.detail,
    code: classified.code,
    instance,
    traceId,
  });
}

export async function parseJsonBody(request: Request): Promise<unknown> {
  try {
    return await request.json();
  } catch {
    throw new BadRequestError("Malformed JSON request body", "INVALID_JSON");
  }
}
