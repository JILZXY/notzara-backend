import { NextResponse } from "next/server";
import type { z } from "zod";
import { parseOutputDto } from "@/lib/http/dto-primitives";

export * from "@/lib/http/dto-primitives";

export function jsonDtoResponse<T>(
  schema: z.ZodType<T>,
  data: unknown,
  init?: ResponseInit,
): NextResponse {
  const validated = parseOutputDto(schema, data);
  return NextResponse.json(validated, init);
}
