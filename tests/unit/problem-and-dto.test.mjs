import { test } from "node:test";
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { ZodError, z } from "zod";

const require = createRequire(import.meta.url);
const {
  AppError,
  NotFoundError,
  OutputContractError,
  ValidationError,
  classifyErrorToProblem,
  sanitizeProblemDetail,
} = require("../../dist/lib/http/problem-core.js");
const {
  centavosPositiveSchema,
  healthResponseDtoSchema,
  parseOutputDto,
  problemDetailsDtoSchema,
} = require("../../dist/lib/http/dto-primitives.js");
const { PeyApiError, PeyTimeoutError } = require("../../dist/lib/pey/types.js");

test("sanitizeProblemDetail strips SQL, Prisma, secrets, and Pey raw internals", () => {
  assert.equal(
    sanitizeProblemDetail("PostgresError { code: \"42501\", SELECT * FROM app.purchase }", "Fallback"),
    "Fallback",
  );
  assert.equal(
    sanitizeProblemDetail("Invalid PrismaClient invocation on INSERT INTO app.payment_tx", "Fallback"),
    "Fallback",
  );
  assert.equal(
    sanitizeProblemDetail("Bad token Bearer super-secret-jwt", "Fallback"),
    "Fallback",
  );
  assert.equal(
    sanitizeProblemDetail("Webhook secret whsec_dGVzdHNlY3JldA== invalid", "Fallback"),
    "Fallback",
  );
  assert.equal(
    sanitizeProblemDetail("Header X-Merchant-Id is required", "Fallback"),
    "Header X-Merchant-Id is required",
  );
});

test("classifyErrorToProblem maps AppError, Pey, SQLSTATE, Zod, and OutputContractError without leaks", () => {
  const peyErr = new PeyApiError("raw Pey body {\"apiKey\":\"secret\"}", 502, "pey_req_123");
  const peyProblem = classifyErrorToProblem(peyErr);
  assert.equal(peyProblem.status, 503);
  assert.equal(peyProblem.code, "UPSTREAM_UNAVAILABLE");
  assert.doesNotMatch(peyProblem.detail, /pey|apiKey|502/i);

  const timeoutProblem = classifyErrorToProblem(new PeyTimeoutError("Timeout calling Pey", "req_9"));
  assert.equal(timeoutProblem.status, 503);
  assert.equal(timeoutProblem.code, "UPSTREAM_UNAVAILABLE");

  const rlsProblem = classifyErrorToProblem({ code: "42501", message: "permission denied for table app.purchase" });
  assert.equal(rlsProblem.status, 403);
  assert.equal(rlsProblem.code, "FORBIDDEN");
  assert.doesNotMatch(rlsProblem.detail, /table app\.purchase/i);

  const uniqueProblem = classifyErrorToProblem({ meta: { code: "23505" }, message: "duplicate key on pey_transaction_id" });
  assert.equal(uniqueProblem.status, 409);
  assert.equal(uniqueProblem.code, "CONFLICT");

  const fkProblem = classifyErrorToProblem({ code: "23503", message: "violates foreign key constraint" });
  assert.equal(fkProblem.status, 422);
  assert.equal(fkProblem.code, "VALIDATION_ERROR");

  const domainDbProblem = classifyErrorToProblem({
    code: "23514",
    message: "PostgresError: ACCOUNT_NOT_ACTIVE on merchant",
  });
  assert.equal(domainDbProblem.status, 422);
  assert.equal(domainDbProblem.code, "ACCOUNT_NOT_ACTIVE");

  const zodRes = z.object({ price_centavos: centavosPositiveSchema }).safeParse({ price_centavos: 1.5 });
  assert.equal(zodRes.success, false);
  const zodProblem = classifyErrorToProblem(zodRes.error);
  assert.equal(zodProblem.status, 422);
  assert.equal(zodProblem.code, "VALIDATION_ERROR");

  const contractErr = new OutputContractError("Secret schema detail: extra column");
  const contractProblem = classifyErrorToProblem(contractErr);
  assert.equal(contractProblem.status, 500);
  assert.equal(contractProblem.code, "INTERNAL_ERROR");
  assert.equal(contractProblem.detail, "Unexpected internal error");

  assert.equal(classifyErrorToProblem(new NotFoundError("Purchase not found")).status, 404);
  assert.equal(classifyErrorToProblem(new ValidationError("Bad input")).status, 422);
  assert.equal(
    classifyErrorToProblem(new AppError({ status: 400, code: "X", title: "Bad", detail: "SELECT * FROM app.merchant" })).detail,
    "Bad",
  );
  assert.ok(new ZodError([]) instanceof Error);
});

test("parseOutputDto enforces strict DTO contracts and integer centavos", () => {
  const validHealth = parseOutputDto(healthResponseDtoSchema, {
    status: "ok",
    service: "notzara-app",
    timestamp: "2026-12-08T12:00:00.000Z",
  });
  assert.equal(validHealth.status, "ok");

  assert.throws(
    () =>
      parseOutputDto(healthResponseDtoSchema, {
        status: "ok",
        service: "notzara-app",
        timestamp: "2026-12-08T12:00:00.000Z",
        extra_field: true,
      }),
    OutputContractError,
  );

  assert.throws(() => parseOutputDto(centavosPositiveSchema, 10.5), OutputContractError);
  assert.throws(() => parseOutputDto(centavosPositiveSchema, 0), OutputContractError);

  const validProblem = parseOutputDto(problemDetailsDtoSchema, {
    type: "https://notzara.mx/problems/not_found",
    title: "Not Found",
    status: 404,
    detail: "Resource not found",
    instance: "/api/v1/purchases/123",
    code: "NOT_FOUND",
    trace_id: "abc-123",
  });
  assert.equal(validProblem.code, "NOT_FOUND");
});
