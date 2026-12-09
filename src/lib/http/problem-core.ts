import { ZodError } from "zod";
import { PeyApiError, PeyTimeoutError } from "../pey/types";

export class AppError extends Error {
  readonly status: number;
  readonly code: string;
  readonly title: string;

  constructor(options: { status: number; code: string; title: string; detail: string }) {
    super(options.detail);
    this.name = new.target.name;
    this.status = options.status;
    this.code = options.code;
    this.title = options.title;
  }
}

export class BadRequestError extends AppError {
  constructor(detail: string, code = "BAD_REQUEST") {
    super({ status: 400, code, title: "Bad Request", detail });
  }
}

export class UnauthorizedError extends AppError {
  constructor(detail = "Authentication is required", code = "UNAUTHORIZED") {
    super({ status: 401, code, title: "Unauthorized", detail });
  }
}

export class ForbiddenError extends AppError {
  constructor(detail = "Forbidden", code = "FORBIDDEN") {
    super({ status: 403, code, title: "Forbidden", detail });
  }
}

export class NotFoundError extends AppError {
  constructor(detail = "Resource not found", code = "NOT_FOUND") {
    super({ status: 404, code, title: "Not Found", detail });
  }
}

export class ConflictError extends AppError {
  constructor(detail = "Resource conflict", code = "CONFLICT") {
    super({ status: 409, code, title: "Conflict", detail });
  }
}

export class GoneError extends AppError {
  constructor(detail = "Resource is no longer available", code = "GONE") {
    super({ status: 410, code, title: "Gone", detail });
  }
}

export class PreconditionFailedError extends AppError {
  constructor(detail = "ETag precondition failed", code = "PRECONDITION_FAILED") {
    super({ status: 412, code, title: "Precondition Failed", detail });
  }
}

export class ValidationError extends AppError {
  constructor(detail = "Validation failed", code = "VALIDATION_ERROR") {
    super({ status: 422, code, title: "Unprocessable Entity", detail });
  }
}

export class TooManyRequestsError extends AppError {
  constructor(detail = "Too many requests", code = "TOO_MANY_REQUESTS") {
    super({ status: 429, code, title: "Too Many Requests", detail });
  }
}

export class ServiceUnavailableError extends AppError {
  constructor(detail = "Upstream service unavailable", code = "SERVICE_UNAVAILABLE") {
    super({ status: 503, code, title: "Service Unavailable", detail });
  }
}

export class OutputContractError extends Error {
  constructor(detail: string) {
    super(detail);
    this.name = "OutputContractError";
  }
}

const SENSITIVE_DETAIL_PATTERN =
  /PostgresError|PrismaClient|\bSELECT\b[\s\S]*\bFROM\b|\bINSERT\s+INTO\b|\bUPDATE\s+app\.|\bDELETE\s+FROM\b|whsec_|Bearer\s+|pey_api|authorization:|pg_catalog|sqlstate|ERRCODE|DATABASE_URL/i;

export function sanitizeProblemDetail(detail: string, fallback: string): string {
  const trimmed = detail.trim();
  if (!trimmed || SENSITIVE_DETAIL_PATTERN.test(trimmed)) {
    return fallback;
  }
  return trimmed;
}

export function extractDbErrorCode(error: unknown): string | null {
  if (!error || typeof error !== "object") {
    return null;
  }
  const err = error as { code?: unknown; meta?: { code?: unknown }; message?: unknown };
  if (typeof err.meta?.code === "string") {
    return err.meta.code;
  }
  if (typeof err.code === "string") {
    return err.code;
  }
  if (typeof err.message === "string") {
    const pgCodeMatch = /PostgresError\s*\{\s*code:\s*"([A-Z0-9]{5})"/i.exec(err.message);
    if (pgCodeMatch?.[1]) {
      return pgCodeMatch[1];
    }
  }
  return null;
}

function extractRawErrorMessage(error: unknown): string {
  const parts: string[] = [];
  if (error instanceof Error && error.message) {
    parts.push(error.message);
  }
  if (error && typeof error === "object") {
    const err = error as {
      message?: unknown;
      meta?: { message?: unknown };
      cause?: unknown;
    };
    if (typeof err.message === "string") {
      parts.push(err.message);
    }
    if (typeof err.meta?.message === "string") {
      parts.push(err.meta.message);
    }
    if (err.cause && typeof err.cause === "object") {
      const causeMsg = (err.cause as { message?: unknown }).message;
      if (typeof causeMsg === "string") {
        parts.push(causeMsg);
      }
    }
  }
  return parts.join(" ");
}

const DOMAIN_DB_ERRORS: ReadonlyArray<{
  token: string;
  status: number;
  title: string;
  code: string;
  detail: string;
}> = [
  {
    token: "PAYER_LINK_REVOKED",
    status: 410,
    title: "Gone",
    code: "PAYER_LINK_REVOKED",
    detail: "Payer link has been revoked",
  },
  {
    token: "PAYER_LINK_EXPIRED",
    status: 410,
    title: "Gone",
    code: "PAYER_LINK_EXPIRED",
    detail: "Payer link has expired",
  },
  {
    token: "LIVE_REQUEST_EXISTS",
    status: 409,
    title: "Conflict",
    code: "LIVE_REQUEST_EXISTS",
    detail: "A live payment request already exists for this contribution",
  },
  {
    token: "ACCOUNT_NOT_ACTIVE",
    status: 422,
    title: "Unprocessable Entity",
    code: "ACCOUNT_NOT_ACTIVE",
    detail: "Merchant must have an active receiving bank account",
  },
  {
    token: "CONSENT_REQUIRED",
    status: 422,
    title: "Unprocessable Entity",
    code: "CONSENT_REQUIRED",
    detail: "Required payer consent has not been granted",
  },
  {
    token: "PHONE_REQUIRED",
    status: 422,
    title: "Unprocessable Entity",
    code: "PHONE_REQUIRED",
    detail: "Payer phone_e164 is required for push payment request",
  },
  {
    token: "CONTRIBUTION_NOT_PENDING",
    status: 422,
    title: "Unprocessable Entity",
    code: "CONTRIBUTION_NOT_PENDING",
    detail: "Contribution must be pending",
  },
  {
    token: "PURCHASE_CLOSED",
    status: 422,
    title: "Unprocessable Entity",
    code: "PURCHASE_CLOSED",
    detail: "Purchase must be open or partial",
  },
  {
    token: "INVALID_EXPIRATION",
    status: 422,
    title: "Unprocessable Entity",
    code: "INVALID_EXPIRATION",
    detail: "Expiration seconds must be 0 or at least 360",
  },
  {
    token: "REMINDER_LIMIT_REACHED",
    status: 429,
    title: "Too Many Requests",
    code: "REMINDER_LIMIT_REACHED",
    detail: "Maximum of 3 reminders reached for this contribution",
  },
  {
    token: "RF-23:",
    status: 422,
    title: "Unprocessable Entity",
    code: "PURCHASE_NOT_PAID",
    detail: "Purchase must be paid before registering delivery",
  },
  {
    token: "RN-14: solidary unit",
    status: 409,
    title: "Conflict",
    code: "SOLIDARY_UNIT_NOT_AVAILABLE",
    detail: "Solidary unit is not available for redemption or voiding",
  },
  {
    token: "SOLIDARY_UNIT_NOT_AVAILABLE",
    status: 409,
    title: "Conflict",
    code: "SOLIDARY_UNIT_NOT_AVAILABLE",
    detail: "Solidary unit is not available for redemption or voiding",
  },
  {
    token: "SUBSCRIPTION_NOT_ACTIVE",
    status: 422,
    title: "Unprocessable Entity",
    code: "SUBSCRIPTION_NOT_ACTIVE",
    detail: "Subscription must be active to generate an installment",
  },
  {
    token: "PLAN_INACTIVE",
    status: 422,
    title: "Unprocessable Entity",
    code: "PLAN_INACTIVE",
    detail: "Plan must be active to generate an installment",
  },
  {
    token: "INVALID_PERIOD_KEY",
    status: 422,
    title: "Unprocessable Entity",
    code: "INVALID_PERIOD_KEY",
    detail: "Period key must match YYYY-MM format",
  },
  {
    token: "Review case is already resolved",
    status: 409,
    title: "Conflict",
    code: "REVIEW_ALREADY_RESOLVED",
    detail: "Review case is already resolved",
  },
];

function matchDomainDbError(message: string) {
  return DOMAIN_DB_ERRORS.find((entry) => message.includes(entry.token)) ?? null;
}

export interface ClassifiedProblem {
  status: number;
  title: string;
  detail: string;
  code: string;
  logContext?: Record<string, unknown>;
}

function isZodError(error: unknown): error is ZodError {
  return (
    error instanceof ZodError ||
    (error instanceof Error &&
      error.name === "ZodError" &&
      Array.isArray((error as { issues?: unknown }).issues))
  );
}

export function classifyErrorToProblem(error: unknown): ClassifiedProblem {
  if (error instanceof OutputContractError) {
    return {
      status: 500,
      title: "Internal Server Error",
      detail: "Unexpected internal error",
      code: "INTERNAL_ERROR",
      logContext: {
        errorName: "OutputContractError",
        contractIssue: sanitizeProblemDetail(error.message, "DTO validation failed"),
      },
    };
  }

  if (error instanceof AppError) {
    return {
      status: error.status,
      title: error.title,
      detail: sanitizeProblemDetail(error.message, error.title),
      code: error.code,
    };
  }

  if (error instanceof PeyTimeoutError || error instanceof PeyApiError) {
    return {
      status: 503,
      title: "Service Unavailable",
      detail: "Payment provider is temporarily unavailable",
      code: "UPSTREAM_UNAVAILABLE",
      logContext: {
        errorName: error.name,
        peyRequestId: error.requestId ?? null,
      },
    };
  }

  if (isZodError(error)) {
    const firstIssue = error.issues[0];
    const path = firstIssue?.path?.join(".") || "body";
    const msg = firstIssue?.message || "Invalid input";
    return {
      status: 422,
      title: "Unprocessable Entity",
      detail: sanitizeProblemDetail(`${path}: ${msg}`, "Request validation failed"),
      code: "VALIDATION_ERROR",
    };
  }

  if (error instanceof SyntaxError) {
    return {
      status: 400,
      title: "Bad Request",
      detail: "Malformed JSON request body",
      code: "INVALID_JSON",
    };
  }

  const rawMessage = extractRawErrorMessage(error);
  const domainError = rawMessage ? matchDomainDbError(rawMessage) : null;
  if (domainError) {
    return {
      status: domainError.status,
      title: domainError.title,
      detail: domainError.detail,
      code: domainError.code,
    };
  }

  const dbCode = extractDbErrorCode(error);
  if (dbCode === "42501") {
    return {
      status: 403,
      title: "Forbidden",
      detail: "Insufficient permissions for this merchant or resource",
      code: "FORBIDDEN",
    };
  }
  if (dbCode === "P0002" || dbCode === "P2025") {
    return {
      status: 404,
      title: "Not Found",
      detail: "Resource not found",
      code: "NOT_FOUND",
    };
  }
  if (dbCode === "23505" || dbCode === "P2002" || dbCode === "40001" || dbCode === "40P01") {
    return {
      status: 409,
      title: "Conflict",
      detail:
        dbCode === "40001" || dbCode === "40P01"
          ? "Concurrent modification conflict; please retry"
          : "A conflicting record already exists",
      code: "CONFLICT",
    };
  }
  if (dbCode === "23503") {
    return {
      status: 422,
      title: "Unprocessable Entity",
      detail: "Referenced resource does not exist or violates constraints",
      code: "VALIDATION_ERROR",
    };
  }
  if (dbCode === "23514" || dbCode === "22023" || dbCode === "22P02") {
    return {
      status: 422,
      title: "Unprocessable Entity",
      detail: "Request violates domain constraints",
      code: "VALIDATION_ERROR",
    };
  }

  return {
    status: 500,
    title: "Internal Server Error",
    detail: "Unexpected internal error",
    code: "INTERNAL_ERROR",
    logContext: {
      errorName: error instanceof Error ? error.name : typeof error,
      dbCode: dbCode ?? null,
    },
  };
}
