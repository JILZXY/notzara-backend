import { z } from "zod";
import { OutputContractError } from "./problem-core";

export const uuidSchema = z.string().uuid();
export const nullableUuidSchema = uuidSchema.nullable();
export const isoDateTimeSchema = z.string().datetime({ offset: true });
export const nullableIsoDateTimeSchema = isoDateTimeSchema.nullable();
export const centavosPositiveSchema = z.number().int().positive().max(Number.MAX_SAFE_INTEGER);
export const centavosNonNegativeSchema = z.number().int().min(0).max(Number.MAX_SAFE_INTEGER);

export function cursorPageSchema<T extends z.ZodTypeAny>(itemSchema: T) {
  return z
    .object({
      items: z.array(itemSchema),
      next_cursor: z.string().nullable(),
    })
    .strict();
}

export function itemsEnvelopeSchema<T extends z.ZodTypeAny>(itemSchema: T) {
  return z
    .object({
      items: z.array(itemSchema),
    })
    .strict();
}

export const problemDetailsDtoSchema = z
  .object({
    type: z.string().min(1),
    title: z.string().min(1),
    status: z.number().int().min(400).max(599),
    detail: z.string().min(1),
    instance: z.string().min(1),
    code: z.string().min(1),
    trace_id: z.string().min(1),
  })
  .strict();

export const healthResponseDtoSchema = z
  .object({
    status: z.literal("ok"),
    service: z.string().min(1),
    timestamp: isoDateTimeSchema,
  })
  .strict();

export const readinessResponseDtoSchema = z
  .object({
    status: z.enum(["ok", "error"]),
    checks: z
      .object({
        database: z.enum(["ok", "unavailable"]),
      })
      .strict(),
    timestamp: isoDateTimeSchema,
  })
  .strict();

export function parseOutputDto<T>(schema: z.ZodType<T>, data: unknown): T {
  const result = schema.safeParse(data);
  if (!result.success) {
    const issue = result.error.issues[0];
    const path = issue?.path?.join(".") || "root";
    const msg = issue?.message || "Invalid DTO";
    throw new OutputContractError(`Output DTO violation at ${path}: ${msg}`);
  }
  return result.data;
}
