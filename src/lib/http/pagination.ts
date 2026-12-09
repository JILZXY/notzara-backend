import { z } from "zod";
import { BadRequestError } from "@/lib/http/problem";

export interface DecodedCursor {
  createdAt: Date;
  id: string;
}

export interface PaginationParams {
  limit: number;
  cursor: DecodedCursor | null;
}

const cursorPayloadSchema = z.object({
  created_at: z.string().datetime({ offset: true }),
  id: z.string().uuid(),
});

export function encodeCursor(createdAt: Date, id: string): string {
  const payload = JSON.stringify({
    created_at: createdAt.toISOString(),
    id,
  });
  return Buffer.from(payload, "utf8").toString("base64url");
}

export function parseCursorPagination(url: URL): PaginationParams {
  const rawLimit = url.searchParams.get("limit");
  let limit = 20;
  if (rawLimit !== null) {
    const parsedLimit = Number(rawLimit);
    if (!Number.isInteger(parsedLimit) || parsedLimit < 1 || parsedLimit > 100) {
      throw new BadRequestError("limit must be an integer between 1 and 100", "INVALID_PAGINATION");
    }
    limit = parsedLimit;
  }

  const rawCursor = url.searchParams.get("cursor");
  if (!rawCursor) {
    return { limit, cursor: null };
  }

  let decoded: unknown;
  try {
    const text = Buffer.from(rawCursor, "base64url").toString("utf8");
    decoded = JSON.parse(text);
  } catch {
    throw new BadRequestError("Invalid pagination cursor", "INVALID_CURSOR");
  }

  const validated = cursorPayloadSchema.safeParse(decoded);
  if (!validated.success) {
    throw new BadRequestError("Invalid pagination cursor", "INVALID_CURSOR");
  }

  return {
    limit,
    cursor: {
      createdAt: new Date(validated.data.created_at),
      id: validated.data.id,
    },
  };
}

export function buildCursorWhere(cursor: DecodedCursor | null) {
  if (!cursor) {
    return {};
  }
  return {
    OR: [
      { createdAt: { gt: cursor.createdAt } },
      { createdAt: cursor.createdAt, id: { gt: cursor.id } },
    ],
  };
}

export function toCursorPage<T, R extends { createdAt: Date; id: string }>(
  rows: R[],
  limit: number,
  mapItem: (row: R) => T,
): { items: T[]; next_cursor: string | null } {
  const hasMore = rows.length > limit;
  const pageRows = hasMore ? rows.slice(0, limit) : rows;
  const lastRow = pageRows.at(-1);

  return {
    items: pageRows.map(mapItem),
    next_cursor: hasMore && lastRow ? encodeCursor(lastRow.createdAt, lastRow.id) : null,
  };
}
