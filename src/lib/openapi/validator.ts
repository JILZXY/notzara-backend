import fs from "node:fs";
import path from "node:path";
import { load as loadYaml } from "js-yaml";

export interface OpenApiSpec {
  openapi: string;
  info?: {
    title?: string;
    version?: string;
  };
  paths?: Record<string, Record<string, Record<string, unknown>>>;
  webhooks?: Record<string, Record<string, Record<string, unknown>>>;
  components?: {
    schemas?: Record<string, Record<string, unknown>>;
    parameters?: Record<string, Record<string, unknown>>;
    responses?: Record<string, Record<string, unknown>>;
    headers?: Record<string, Record<string, unknown>>;
    securitySchemes?: Record<string, Record<string, unknown>>;
  };
}

const HTTP_METHODS = new Set(["get", "post", "put", "patch", "delete"]);

const UUID_REGEX = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const DATE_REGEX = /^[0-9]{4}-(0[1-9]|1[0-2])-(0[1-9]|[12][0-9]|3[01])$/;
const DATE_TIME_REGEX =
  /^[0-9]{4}-(0[1-9]|1[0-2])-(0[1-9]|[12][0-9]|3[01])T[0-9]{2}:[0-9]{2}:[0-9]{2}(\.[0-9]+)?(Z|[+-][0-9]{2}:[0-9]{2})$/;
const EMAIL_REGEX = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

export function loadOpenApiSpec(filePath: string): OpenApiSpec {
  const raw = fs.readFileSync(filePath, "utf8");
  const parsed = loadYaml(raw);
  if (!parsed || typeof parsed !== "object") {
    throw new Error(`Invalid OpenAPI document at ${filePath}`);
  }
  return parsed as OpenApiSpec;
}

export function resolveJsonPointer(root: unknown, ref: string): unknown {
  if (!ref.startsWith("#/")) {
    return undefined;
  }
  const segments = ref
    .slice(2)
    .split("/")
    .map((s) => s.replace(/~1/g, "/").replace(/~0/g, "~"));
  let current: unknown = root;
  for (const seg of segments) {
    if (!current || typeof current !== "object") {
      return undefined;
    }
    current = (current as Record<string, unknown>)[seg];
  }
  return current;
}

function collectRefs(node: unknown, out: string[]): void {
  if (!node || typeof node !== "object") {
    return;
  }
  if (Array.isArray(node)) {
    for (const item of node) {
      collectRefs(item, out);
    }
    return;
  }
  const obj = node as Record<string, unknown>;
  if (typeof obj.$ref === "string") {
    out.push(obj.$ref);
  }
  for (const value of Object.values(obj)) {
    collectRefs(value, out);
  }
}

function collectRouteOperations(appDir: string): Set<string> {
  const ops = new Set<string>();
  if (!fs.existsSync(appDir)) {
    return ops;
  }

  function walk(dir: string): void {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      const fullPath = path.join(dir, entry.name);
      if (entry.isDirectory()) {
        walk(fullPath);
        continue;
      }
      if (entry.name !== "route.ts") {
        continue;
      }
      const relDir = path.relative(appDir, path.dirname(fullPath));
      const segments = relDir
        .split(path.sep)
        .filter(Boolean)
        .map((seg) => (seg.startsWith("[") && seg.endsWith("]") ? `{${seg.slice(1, -1)}}` : seg));
      const routePath = `/${segments.join("/")}`;
      const src = fs.readFileSync(fullPath, "utf8");
      const methodRegex = /export\s+async\s+function\s+(GET|POST|PUT|PATCH|DELETE)\b/g;
      let match: RegExpExecArray | null;
      while ((match = methodRegex.exec(src)) !== null) {
        if (match[1]) {
          ops.add(`${match[1]} ${routePath}`);
        }
      }
    }
  }

  walk(appDir);
  return ops;
}

function hasParameterName(
  spec: OpenApiSpec,
  op: Record<string, unknown>,
  pathItem: Record<string, unknown>,
  targetName: string,
): boolean {
  const rawParams = [
    ...(Array.isArray(pathItem.parameters) ? pathItem.parameters : []),
    ...(Array.isArray(op.parameters) ? op.parameters : []),
  ];
  for (const param of rawParams) {
    if (!param || typeof param !== "object") {
      continue;
    }
    const obj = param as Record<string, unknown>;
    const resolved =
      typeof obj.$ref === "string"
        ? (resolveJsonPointer(spec, obj.$ref) as Record<string, unknown> | undefined)
        : obj;
    if (resolved && resolved.name === targetName) {
      return true;
    }
  }
  return false;
}

export function lintOpenApiSpec(
  spec: OpenApiSpec,
  appDir: string,
): {
  errors: string[];
  stats: {
    pathCount: number;
    operationCount: number;
    webhookCount: number;
    schemaCount: number;
  };
} {
  const errors: string[] = [];

  if (spec.openapi !== "3.1.0") {
    errors.push(`Expected openapi version 3.1.0, got ${String(spec.openapi)}`);
  }
  if (!spec.info?.title || !spec.info?.version) {
    errors.push("Missing info.title or info.version");
  }

  const securitySchemes = spec.components?.securitySchemes ?? {};
  for (const requiredScheme of ["merchantSession", "payerLinkToken", "peyWebhookSignature"]) {
    if (!securitySchemes[requiredScheme]) {
      errors.push(`Missing securityScheme ${requiredScheme}`);
    }
  }

  // Validate all $ref pointers
  const refs: string[] = [];
  collectRefs(spec, refs);
  for (const ref of refs) {
    if (resolveJsonPointer(spec, ref) === undefined) {
      errors.push(`Unresolved $ref: ${ref}`);
    }
  }

  // Invariants: no COVERED, no pey_* schema fields or whsec_ secrets
  const serialized = JSON.stringify(spec);
  if (/\bCOVERED\b/i.test(serialized)) {
    errors.push("Forbidden state COVERED found in OpenAPI contract");
  }
  if (/whsec_/i.test(serialized)) {
    errors.push("Forbidden webhook secret pattern whsec_ found in OpenAPI contract");
  }

  const schemas = spec.components?.schemas ?? {};
  for (const [schemaName, schemaObj] of Object.entries(schemas)) {
    const props = (schemaObj.properties ?? {}) as Record<string, Record<string, unknown>>;
    for (const [propName, propDef] of Object.entries(props)) {
      if (propName.startsWith("pey_")) {
        errors.push(`Forbidden pey_* property ${schemaName}.${propName} in OpenAPI schema`);
      }
      if (propName.endsWith("_centavos")) {
        const propType = propDef.type;
        const validInt =
          propType === "integer" ||
          (Array.isArray(propType) && propType.includes("integer"));
        if (!validInt) {
          errors.push(`Money property ${schemaName}.${propName} must have type integer`);
        }
      }
    }
  }

  const problemSchema = schemas.ProblemDetails;
  if (!problemSchema) {
    errors.push("Missing components.schemas.ProblemDetails");
  } else {
    const req = Array.isArray(problemSchema.required) ? problemSchema.required : [];
    for (const field of ["type", "title", "status", "detail", "instance", "code", "trace_id"]) {
      if (!req.includes(field)) {
        errors.push(`ProblemDetails missing required field ${field}`);
      }
    }
  }

  const seenOperationIds = new Set<string>();
  const specOps = new Set<string>();
  let pathCount = 0;
  let operationCount = 0;
  let webhookCount = 0;

  const inspectContainer = (
    container: Record<string, Record<string, Record<string, unknown>>> | undefined,
    isWebhook: boolean,
  ): void => {
    if (!container) {
      return;
    }
    for (const [key, item] of Object.entries(container)) {
      if (!item || typeof item !== "object") {
        continue;
      }
      if (!isWebhook) {
        pathCount += 1;
      }
      const routePath = isWebhook
        ? (item["x-webhook-path"] as unknown as string | undefined)
        : key;

      for (const [methodKey, rawOp] of Object.entries(item)) {
        const methodLower = methodKey.toLowerCase();
        if (!HTTP_METHODS.has(methodLower)) {
          continue;
        }
        const op = rawOp as Record<string, unknown>;
        if (isWebhook) {
          webhookCount += 1;
        } else {
          operationCount += 1;
        }

        const opId = op.operationId;
        if (typeof opId !== "string" || !opId) {
          errors.push(`Missing operationId for ${methodLower.toUpperCase()} ${key}`);
        } else {
          if (seenOperationIds.has(opId)) {
            errors.push(`Duplicate operationId ${opId}`);
          }
          seenOperationIds.add(opId);

          if (
            ["createPurchase", "generateSubscriptionInstallment", "generateDueInstallments"].includes(
              opId,
            ) &&
            !hasParameterName(spec, op, item, "Idempotency-Key")
          ) {
            errors.push(`Operation ${opId} missing required Idempotency-Key header parameter`);
          }

          if (
            ["updateProduct", "updatePlan", "updatePerson"].includes(opId) &&
            !hasParameterName(spec, op, item, "If-Match")
          ) {
            errors.push(`Operation ${opId} missing required If-Match header parameter`);
          }
        }

        const responses = op.responses as Record<string, unknown> | undefined;
        if (!responses || Object.keys(responses).length === 0) {
          errors.push(`Operation ${methodLower.toUpperCase()} ${key} has no responses`);
        }

        if (typeof routePath === "string" && routePath.startsWith("/")) {
          specOps.add(`${methodLower.toUpperCase()} ${routePath}`);
        }
      }
    }
  };

  inspectContainer(spec.paths, false);
  inspectContainer(spec.webhooks, true);

  if (webhookCount === 0) {
    errors.push("Expected at least one incoming webhook declared in top-level webhooks:");
  }

  const routeOps = collectRouteOperations(appDir);
  for (const op of routeOps) {
    if (!specOps.has(op)) {
      errors.push(`Implemented route ${op} is missing from openapi.yaml`);
    }
  }
  for (const op of specOps) {
    if (!routeOps.has(op)) {
      errors.push(`OpenAPI operation ${op} has no matching route handler in src/app`);
    }
  }

  return {
    errors,
    stats: {
      pathCount,
      operationCount,
      webhookCount,
      schemaCount: Object.keys(schemas).length,
    },
  };
}

function checkFormat(value: string, format: string): boolean {
  switch (format) {
    case "uuid":
      return UUID_REGEX.test(value);
    case "date":
      return DATE_REGEX.test(value);
    case "date-time":
      return DATE_TIME_REGEX.test(value) && !Number.isNaN(Date.parse(value));
    case "email":
      return EMAIL_REGEX.test(value);
    case "uri":
      try {
        new URL(value);
        return true;
      } catch {
        return false;
      }
    case "uri-reference":
      return value.length > 0;
    default:
      return true;
  }
}

function matchesJsonType(value: unknown, expectedType: string): boolean {
  switch (expectedType) {
    case "null":
      return value === null;
    case "boolean":
      return typeof value === "boolean";
    case "string":
      return typeof value === "string";
    case "integer":
      return typeof value === "number" && Number.isInteger(value);
    case "number":
      return typeof value === "number" && Number.isFinite(value);
    case "array":
      return Array.isArray(value);
    case "object":
      return typeof value === "object" && value !== null && !Array.isArray(value);
    default:
      return true;
  }
}

export function validateAgainstOpenApiSchema(
  spec: OpenApiSpec,
  schemaOrRef: unknown,
  value: unknown,
  pathLabel = "$",
  depth = 0,
): string[] {
  if (depth > 32) {
    return [`${pathLabel}: Max schema recursion depth exceeded`];
  }
  if (!schemaOrRef || typeof schemaOrRef !== "object") {
    return [];
  }

  const rawSchema = schemaOrRef as Record<string, unknown>;
  if (typeof rawSchema.$ref === "string") {
    const resolved = resolveJsonPointer(spec, rawSchema.$ref);
    if (!resolved) {
      return [`${pathLabel}: Unresolved $ref ${rawSchema.$ref}`];
    }
    return validateAgainstOpenApiSchema(spec, resolved, value, pathLabel, depth + 1);
  }

  const errors: string[] = [];

  if (Array.isArray(rawSchema.allOf)) {
    for (const sub of rawSchema.allOf) {
      errors.push(...validateAgainstOpenApiSchema(spec, sub, value, pathLabel, depth + 1));
    }
  }

  if (Array.isArray(rawSchema.oneOf)) {
    const matches = rawSchema.oneOf.filter(
      (sub) => validateAgainstOpenApiSchema(spec, sub, value, pathLabel, depth + 1).length === 0,
    );
    if (matches.length !== 1) {
      errors.push(
        `${pathLabel}: Expected value to match exactly one schema in oneOf (matched ${matches.length})`,
      );
      return errors;
    }
  }

  if (Array.isArray(rawSchema.anyOf)) {
    const matched = rawSchema.anyOf.some(
      (sub) => validateAgainstOpenApiSchema(spec, sub, value, pathLabel, depth + 1).length === 0,
    );
    if (!matched) {
      errors.push(`${pathLabel}: Expected value to match at least one schema in anyOf`);
      return errors;
    }
  }

  if (rawSchema.type !== undefined) {
    const allowedTypes = Array.isArray(rawSchema.type) ? rawSchema.type : [rawSchema.type];
    const typeOk = allowedTypes.some((t) => typeof t === "string" && matchesJsonType(value, t));
    if (!typeOk) {
      errors.push(
        `${pathLabel}: Expected type ${allowedTypes.join("|")}, got ${value === null ? "null" : Array.isArray(value) ? "array" : typeof value}`,
      );
      return errors;
    }
  }

  if (value === null) {
    return errors;
  }

  if (Array.isArray(rawSchema.enum) && !rawSchema.enum.includes(value)) {
    errors.push(`${pathLabel}: Value ${JSON.stringify(value)} not in enum`);
  }

  if (typeof value === "string") {
    if (typeof rawSchema.minLength === "number" && value.length < rawSchema.minLength) {
      errors.push(`${pathLabel}: String length < minLength ${rawSchema.minLength}`);
    }
    if (typeof rawSchema.maxLength === "number" && value.length > rawSchema.maxLength) {
      errors.push(`${pathLabel}: String length > maxLength ${rawSchema.maxLength}`);
    }
    if (typeof rawSchema.pattern === "string") {
      const re = new RegExp(rawSchema.pattern);
      if (!re.test(value)) {
        errors.push(`${pathLabel}: String does not match pattern ${rawSchema.pattern}`);
      }
    }
    if (typeof rawSchema.format === "string" && !checkFormat(value, rawSchema.format)) {
      errors.push(`${pathLabel}: String "${value}" failed format ${rawSchema.format}`);
    }
  }

  if (typeof value === "number") {
    if (typeof rawSchema.minimum === "number" && value < rawSchema.minimum) {
      errors.push(`${pathLabel}: Number ${value} < minimum ${rawSchema.minimum}`);
    }
    if (typeof rawSchema.maximum === "number" && value > rawSchema.maximum) {
      errors.push(`${pathLabel}: Number ${value} > maximum ${rawSchema.maximum}`);
    }
  }

  if (Array.isArray(value)) {
    if (typeof rawSchema.minItems === "number" && value.length < rawSchema.minItems) {
      errors.push(`${pathLabel}: Array length < minItems ${rawSchema.minItems}`);
    }
    if (typeof rawSchema.maxItems === "number" && value.length > rawSchema.maxItems) {
      errors.push(`${pathLabel}: Array length > maxItems ${rawSchema.maxItems}`);
    }
    if (rawSchema.items) {
      value.forEach((item, index) => {
        errors.push(
          ...validateAgainstOpenApiSchema(
            spec,
            rawSchema.items,
            item,
            `${pathLabel}[${index}]`,
            depth + 1,
          ),
        );
      });
    }
  }

  if (typeof value === "object" && !Array.isArray(value)) {
    const obj = value as Record<string, unknown>;
    const requiredFields = Array.isArray(rawSchema.required) ? rawSchema.required : [];
    for (const reqField of requiredFields) {
      if (typeof reqField === "string" && !(reqField in obj)) {
        errors.push(`${pathLabel}: Missing required property "${reqField}"`);
      }
    }

    const props = (rawSchema.properties ?? {}) as Record<string, unknown>;
    for (const [key, propVal] of Object.entries(obj)) {
      if (Object.prototype.hasOwnProperty.call(props, key)) {
        errors.push(
          ...validateAgainstOpenApiSchema(spec, props[key], propVal, `${pathLabel}.${key}`, depth + 1),
        );
      } else if (rawSchema.additionalProperties === false) {
        errors.push(`${pathLabel}: Unexpected additional property "${key}"`);
      } else if (
        rawSchema.additionalProperties &&
        typeof rawSchema.additionalProperties === "object"
      ) {
        errors.push(
          ...validateAgainstOpenApiSchema(
            spec,
            rawSchema.additionalProperties,
            propVal,
            `${pathLabel}.${key}`,
            depth + 1,
          ),
        );
      }
    }
  }

  return errors;
}

export function validateOperationResponse(
  spec: OpenApiSpec,
  options: {
    method: string;
    pathTemplate: string;
    status: number;
    body: unknown;
    isWebhook?: boolean;
  },
): string[] {
  const container = options.isWebhook ? spec.webhooks : spec.paths;
  const pathItem = container?.[options.pathTemplate];
  if (!pathItem) {
    return [`OpenAPI entry not found: ${options.pathTemplate}`];
  }
  const op = pathItem[options.method.toLowerCase()];
  if (!op) {
    return [`OpenAPI operation not found: ${options.method.toUpperCase()} ${options.pathTemplate}`];
  }

  const responses = op.responses as Record<string, Record<string, unknown>> | undefined;
  const rawResp = responses?.[String(options.status)];
  if (!rawResp) {
    return [
      `Response status ${options.status} not documented on ${options.method.toUpperCase()} ${options.pathTemplate}`,
    ];
  }

  const resolvedResp =
    typeof rawResp.$ref === "string"
      ? (resolveJsonPointer(spec, rawResp.$ref) as Record<string, unknown> | undefined)
      : rawResp;
  if (!resolvedResp) {
    return [`Unresolved response $ref for status ${options.status}`];
  }

  const content = resolvedResp.content as Record<string, Record<string, unknown>> | undefined;
  const media = content?.["application/json"] ?? content?.["application/problem+json"];
  if (!media?.schema) {
    return [`No JSON schema defined for ${options.status} on ${options.pathTemplate}`];
  }

  return validateAgainstOpenApiSchema(
    spec,
    media.schema,
    options.body,
    `${options.method.toUpperCase()} ${options.pathTemplate} [${options.status}]`,
  );
}
