import path from "node:path";
import { lintOpenApiSpec, loadOpenApiSpec } from "../lib/openapi/validator";

function main(): void {
  const rootDir = process.cwd();
  const specPath = path.join(rootDir, "openapi.yaml");
  const appDir = path.join(rootDir, "src", "app");

  const spec = loadOpenApiSpec(specPath);
  const { errors, stats } = lintOpenApiSpec(spec, appDir);

  if (errors.length > 0) {
    console.error("OpenAPI validation failed:");
    for (const err of errors) {
      console.error(` - ${err}`);
    }
    process.exit(1);
  }

  console.log(
    `OpenAPI ${spec.openapi} v${spec.info?.version ?? "?"} valid: ${stats.pathCount} paths, ${stats.operationCount} path operations, ${stats.webhookCount} webhooks, ${stats.schemaCount} schemas`,
  );
}

main();
