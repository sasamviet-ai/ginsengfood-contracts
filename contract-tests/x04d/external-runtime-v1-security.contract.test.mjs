import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";

const root = path.resolve(import.meta.dirname, "../..");
const ownerDecision = "X04D-SEC-01";

const operations = [
  { file: "availability-sellable.v1.yaml", operationId: "checkAvailabilityV1", authClass: "SERVICE_BEARER", audience: "ginsengfood-ops-core-external-availability-v1", tokenUse: "service", permission: "SELLABLE_CHECK", scope: "SERVICE", rate: "ExternalAvailabilityCheck", retry: "ExternalAvailabilityCheckRetry", idempotency: "NOT_APPLICABLE_SAFE_EVALUATION", runtime: "CURRENT_SOURCE_AUTH_AND_RATE_PARITY; FLEET_ENV_BINDING_REQUIRED", securityScheme: "bearerAuth" },
  { file: "availability-sellable.v1.yaml", operationId: "getSellableStatusV1", authClass: "SERVICE_BEARER", audience: "ginsengfood-ops-core-external-availability-v1", tokenUse: "service", permission: "SELLABLE_STATUS_VIEW", scope: "SERVICE", rate: "ExternalBulkRead", retry: "ExternalBulkReadRetry", idempotency: "NOT_APPLICABLE_READ_ONLY", runtime: "CURRENT_SOURCE_AUTH_AND_RATE_PARITY; FLEET_ENV_BINDING_REQUIRED", securityScheme: "bearerAuth" },
  { file: "ingredient.v1.yaml", operationId: "getIngredientV1", authClass: "SERVICE_BEARER", audience: "ginsengfood-ops-core-external-bulk-read-v1", tokenUse: "service", permission: "RECIPE_PRODUCTION_VIEW", scope: "SERVICE", rate: "ExternalBulkRead", retry: "ExternalBulkReadRetry", idempotency: "NOT_APPLICABLE_READ_ONLY", runtime: "CURRENT_SOURCE_AUTH_AND_RATE_PARITY; FLEET_ENV_BINDING_REQUIRED", securityScheme: "ServiceBearer" },
  { file: "product-activation.v1.yaml", operationId: "getProductActivationV1", authClass: "SERVICE_BEARER", audience: "ginsengfood-ops-core-external-bulk-read-v1", tokenUse: "service", permission: "SKU_ACTIVATION_VIEW", scope: "SERVICE", rate: "ExternalBulkRead", retry: "ExternalBulkReadRetry", idempotency: "NOT_APPLICABLE_READ_ONLY", runtime: "CURRENT_SOURCE_AUTH_AND_RATE_PARITY; FLEET_ENV_BINDING_REQUIRED", securityScheme: "ServiceBearer" },
  { file: "product-activation.v1.yaml", operationId: "getSkuActivationV1", authClass: "SERVICE_BEARER", audience: "ginsengfood-ops-core-external-bulk-read-v1", tokenUse: "service", permission: "SKU_ACTIVATION_VIEW", scope: "SERVICE", rate: "ExternalBulkRead", retry: "ExternalBulkReadRetry", idempotency: "NOT_APPLICABLE_READ_ONLY", runtime: "CURRENT_SOURCE_AUTH_AND_RATE_PARITY; FLEET_ENV_BINDING_REQUIRED", securityScheme: "ServiceBearer" },
  { file: "product-master.v1.yaml", operationId: "listProductsV1", authClass: "SERVICE_BEARER", audience: "ginsengfood-ops-core-external-bulk-read-v1", tokenUse: "service", permission: "PRODUCT_PUBLIC_VIEW", scope: "SERVICE", rate: "ExternalBulkRead", retry: "ExternalBulkReadRetry", idempotency: "NOT_APPLICABLE_READ_ONLY", runtime: "CURRENT_SOURCE_AUTH_AND_RATE_PARITY; FLEET_ENV_BINDING_REQUIRED", securityScheme: "ServiceBearer", ownerDecision: "OD-A6-05" },
  { file: "product-master.v1.yaml", operationId: "getProductV1", authClass: "SERVICE_BEARER", audience: "ginsengfood-ops-core-external-bulk-read-v1", tokenUse: "service", permission: "PRODUCT_PUBLIC_VIEW", scope: "SERVICE", rate: "ExternalBulkRead", retry: "ExternalBulkReadRetry", idempotency: "NOT_APPLICABLE_READ_ONLY", runtime: "CURRENT_SOURCE_AUTH_AND_RATE_PARITY; FLEET_ENV_BINDING_REQUIRED", securityScheme: "ServiceBearer", ownerDecision: "OD-A6-05" },
  { file: "recipe-formula-bom.v1.yaml", operationId: "getRecipeV1", authClass: "SERVICE_BEARER", audience: "ginsengfood-ops-core-external-bulk-read-v1", tokenUse: "service", permission: "RECIPE_PRODUCTION_VIEW", scope: "SERVICE", rate: "ExternalBulkRead", retry: "ExternalBulkReadRetry", idempotency: "NOT_APPLICABLE_READ_ONLY", runtime: "CURRENT_SOURCE_AUTH_AND_RATE_PARITY; FLEET_ENV_BINDING_REQUIRED", securityScheme: "ServiceBearer" },
  { file: "recipe-formula-bom.v1.yaml", operationId: "getFormulaVersionV1", authClass: "SERVICE_BEARER", audience: "ginsengfood-ops-core-external-bulk-read-v1", tokenUse: "service", permission: "RECIPE_PRODUCTION_VIEW", scope: "SERVICE", rate: "ExternalBulkRead", retry: "ExternalBulkReadRetry", idempotency: "NOT_APPLICABLE_READ_ONLY", runtime: "CURRENT_SOURCE_AUTH_AND_RATE_PARITY; FLEET_ENV_BINDING_REQUIRED", securityScheme: "ServiceBearer" },
  { file: "recipe-formula-bom.v1.yaml", operationId: "getBomV1", authClass: "SERVICE_BEARER", audience: "ginsengfood-ops-core-external-bulk-read-v1", tokenUse: "service", permission: "RECIPE_PRODUCTION_VIEW", scope: "SERVICE", rate: "ExternalBulkRead", retry: "ExternalBulkReadRetry", idempotency: "NOT_APPLICABLE_READ_ONLY", runtime: "CURRENT_SOURCE_AUTH_AND_RATE_PARITY; FLEET_ENV_BINDING_REQUIRED", securityScheme: "ServiceBearer" },
  { file: "sku.v1.yaml", operationId: "getSkuV1", authClass: "SERVICE_BEARER", audience: "ginsengfood-ops-core-external-bulk-read-v1", tokenUse: "service", permission: "SKU_CATALOG_VIEW", scope: "SERVICE", rate: "ExternalBulkRead", retry: "ExternalBulkReadRetry", idempotency: "NOT_APPLICABLE_READ_ONLY", runtime: "CURRENT_SOURCE_AUTH_AND_RATE_PARITY; FLEET_ENV_BINDING_REQUIRED", securityScheme: "ServiceBearer" },
  { file: "sku.v1.yaml", operationId: "getPublicSkuV1", authClass: "SERVICE_BEARER", audience: "ginsengfood-ops-core-external-bulk-read-v1", tokenUse: "service", permission: "PRODUCT_PUBLIC_VIEW", scope: "SERVICE", rate: "ExternalBulkRead", retry: "ExternalBulkReadRetry", idempotency: "NOT_APPLICABLE_READ_ONLY", runtime: "CURRENT_SOURCE_AUTH_AND_RATE_PARITY; FLEET_ENV_BINDING_REQUIRED", securityScheme: "ServiceBearer", ownerDecision: "OD-A6-05" },
  { file: "sku.v1.yaml", operationId: "getSkuOperationalStatusV1", authClass: "SERVICE_BEARER", audience: "ginsengfood-ops-core-external-bulk-read-v1", tokenUse: "service", permission: "SELLABLE_STATUS_VIEW", scope: "SERVICE", rate: "ExternalBulkRead", retry: "ExternalBulkReadRetry", idempotency: "NOT_APPLICABLE_READ_ONLY", runtime: "CURRENT_SOURCE_AUTH_AND_RATE_PARITY; FLEET_ENV_BINDING_REQUIRED", securityScheme: "ServiceBearer" },
  // QĐ-6 (D-m12-213): approved production order and availability milestone per SKU, read with the SKU catalog permission.
  { file: "sku.v1.yaml", operationId: "getSkuProductionAvailabilityV1", authClass: "SERVICE_BEARER", audience: "ginsengfood-ops-core-external-bulk-read-v1", tokenUse: "service", permission: "SKU_CATALOG_VIEW", scope: "SERVICE", rate: "ExternalBulkRead", retry: "ExternalBulkReadRetry", idempotency: "NOT_APPLICABLE_READ_ONLY", runtime: "CURRENT_SOURCE_AUTH_AND_RATE_PARITY; FLEET_ENV_BINDING_REQUIRED", securityScheme: "ServiceBearer", ownerDecision: "D-m12-213" },
  { file: "recall-sale-lock.v1.yaml", operationId: "getRecallCaseV1", authClass: "SERVICE_BEARER", audience: "ginsengfood-ops-core-external-bulk-read-v1", tokenUse: "service", permission: "RECALL_CASE_VIEW", scope: "SERVICE", rate: "ExternalBulkRead", retry: "ExternalBulkReadRetry", idempotency: "NOT_APPLICABLE_READ_ONLY", runtime: "CURRENT_SOURCE_AUTH_AND_RATE_PARITY; FLEET_ENV_BINDING_REQUIRED", securityScheme: "ServiceBearer" },
  { file: "recall-sale-lock.v1.yaml", operationId: "getSaleLockV1", authClass: "SERVICE_BEARER", audience: "ginsengfood-ops-core-external-bulk-read-v1", tokenUse: "service", permission: "RECALL_HOLD_VIEW", scope: "SERVICE", rate: "ExternalBulkRead", retry: "ExternalBulkReadRetry", idempotency: "NOT_APPLICABLE_READ_ONLY", runtime: "CURRENT_SOURCE_AUTH_AND_RATE_PARITY; FLEET_ENV_BINDING_REQUIRED", securityScheme: "ServiceBearer" },
  { file: "misa-handoff.v1.yaml", operationId: "listMisaHandoffsV1", authClass: "OPERATOR_BEARER", audience: "ginsengfood-ops-core-external-operator-v1", tokenUse: "ABSENT", permission: "MISA_SYNC_VIEW", scope: "ADMIN_OPERATIONAL", rate: "ExternalOperatorRead", retry: "ExternalOperatorReadRetry", idempotency: "NOT_APPLICABLE_READ_ONLY", runtime: "CONDITIONAL_ROUTE_PRESENT; OWNER_ORDER_AND_RUNTIME_FLAG_REQUIRED; RATE_POLICY_NOT_IMPLEMENTED", securityScheme: "OperatorBearer" },
  { file: "misa-handoff.v1.yaml", operationId: "createMisaHandoffV1", authClass: "OPERATOR_BEARER", audience: "ginsengfood-ops-core-external-operator-v1", tokenUse: "ABSENT", permission: "ACCOUNTING_DOCUMENT_POST", scope: "ADMIN_OPERATIONAL", rate: "ExternalOperatorMutation", retry: "ExternalManualReplayOnly", idempotency: "IDEMPOTENCY_KEY_REQUIRED", runtime: "CONDITIONAL_ROUTE_PRESENT; OWNER_ORDER_AND_RUNTIME_FLAG_REQUIRED; RATE_POLICY_NOT_IMPLEMENTED", securityScheme: "OperatorBearer" },
  { file: "misa-handoff.v1.yaml", operationId: "getMisaHandoffV1", authClass: "OPERATOR_BEARER", audience: "ginsengfood-ops-core-external-operator-v1", tokenUse: "ABSENT", permission: "MISA_SYNC_VIEW", scope: "ADMIN_OPERATIONAL", rate: "ExternalOperatorRead", retry: "ExternalOperatorReadRetry", idempotency: "NOT_APPLICABLE_READ_ONLY", runtime: "CONDITIONAL_ROUTE_PRESENT; OWNER_ORDER_AND_RUNTIME_FLAG_REQUIRED; RATE_POLICY_NOT_IMPLEMENTED", securityScheme: "OperatorBearer" },
  { file: "operational-admin.v1.yaml", operationId: "createPrintJobV1", authClass: "OPERATOR_BEARER", audience: "ginsengfood-ops-core-external-operator-v1", tokenUse: "ABSENT", permission: "PRINT_JOB_CREATE", scope: "ADMIN_OPERATIONAL", rate: "ExternalOperatorMutation", retry: "ExternalManualReplayOnly", idempotency: "IDEMPOTENCY_KEY_REQUIRED", runtime: "CURRENT_SOURCE_AUTH_PARITY; RATE_POLICY_NOT_IMPLEMENTED", securityScheme: "OperatorBearer" },
  { file: "operational-admin.v1.yaml", operationId: "requestPrintJobReprintV1", authClass: "OPERATOR_BEARER", audience: "ginsengfood-ops-core-external-operator-v1", tokenUse: "ABSENT", permission: "QR_REPRINT", scope: "ADMIN_OPERATIONAL", rate: "ExternalOperatorMutation", retry: "ExternalManualReplayOnly", idempotency: "IDEMPOTENCY_KEY_REQUIRED", runtime: "CURRENT_SOURCE_AUTH_PARITY; RATE_POLICY_NOT_IMPLEMENTED", securityScheme: "OperatorBearer" },
  { file: "operational-admin.v1.yaml", operationId: "listMaterialPlanningPoliciesV1", authClass: "OPERATOR_BEARER", audience: "ginsengfood-ops-core-external-operator-v1", tokenUse: "ABSENT", permission: "MRP_VIEW", scope: "ADMIN_OPERATIONAL", rate: "ExternalOperatorRead", retry: "ExternalOperatorReadRetry", idempotency: "NOT_APPLICABLE_READ_ONLY", runtime: "CURRENT_SOURCE_AUTH_PARITY; RATE_POLICY_NOT_IMPLEMENTED", securityScheme: "OperatorBearer" },
  { file: "recall-sale-lock.v1.yaml", operationId: "createRecallCaseV1", authClass: "OPERATOR_BEARER", audience: "ginsengfood-ops-core-external-operator-v1", tokenUse: "ABSENT", permission: "RECALL_CASE_CREATE", scope: "ADMIN_OPERATIONAL", rate: "ExternalOperatorHighRisk", retry: "ExternalManualReplayOnly", idempotency: "IDEMPOTENCY_KEY_REQUIRED", runtime: "CURRENT_SOURCE_AUTH_PARITY; RATE_POLICY_NOT_IMPLEMENTED", securityScheme: "OperatorBearer" },
  { file: "recall-sale-lock.v1.yaml", operationId: "createSaleLockV1", authClass: "OPERATOR_BEARER", audience: "ginsengfood-ops-core-external-operator-v1", tokenUse: "ABSENT", permission: "RECALL_SALE_LOCK_APPLY", scope: "ADMIN_OPERATIONAL", rate: "ExternalOperatorHighRisk", retry: "ExternalManualReplayOnly", idempotency: "IDEMPOTENCY_KEY_REQUIRED", runtime: "CURRENT_SOURCE_AUTH_PARITY; RATE_POLICY_NOT_IMPLEMENTED", securityScheme: "OperatorBearer" },
  // Allocation write surface (inventory.v1.yaml): own audience and bucket, required idempotency key, replay-only retry.
  { file: "inventory.v1.yaml", operationId: "reserveInventoryAllocationV1", authClass: "SERVICE_BEARER", audience: "ginsengfood-ops-core-external-allocation-v1", tokenUse: "service", permission: "INVENTORY_ALLOCATION_CREATE", scope: "SERVICE", rate: "ExternalAllocationWrite", retry: "ExternalIdempotentReplay", idempotency: "IDEMPOTENCY_KEY_REQUIRED", runtime: "CURRENT_SOURCE_AUTH_AND_RATE_PARITY; FLEET_ENV_BINDING_REQUIRED", securityScheme: "ServiceBearer", ownerDecision: "OWNER-DIRECTIVE-2026-09-05-EXT-ALLOC-RESERVE" },
  { file: "inventory.v1.yaml", operationId: "releaseInventoryAllocationV1", authClass: "SERVICE_BEARER", audience: "ginsengfood-ops-core-external-allocation-v1", tokenUse: "service", permission: "INVENTORY_ALLOCATION_CREATE", scope: "SERVICE", rate: "ExternalAllocationWrite", retry: "ExternalIdempotentReplay", idempotency: "IDEMPOTENCY_KEY_REQUIRED", runtime: "CURRENT_SOURCE_AUTH_AND_RATE_PARITY; FLEET_ENV_BINDING_REQUIRED", securityScheme: "ServiceBearer", ownerDecision: "OD-M3-REPLY-01" },
  { file: "service-auth.v1.yaml", operationId: "issueServiceTokenV1", authClass: "ANONYMOUS_BOOTSTRAP", audience: "NONE", tokenUse: "NONE", permission: "NONE", scope: "NONE", rate: "AuthSensitive", retry: "AuthSensitiveNoRetry", idempotency: "NOT_APPLICABLE_CONFIDENTIAL_CLIENT_EXCHANGE", runtime: "CURRENT_SOURCE_ROUTE_REQUIRES_EXACT_PARITY; AUTH_SENSITIVE_RATE_POLICY_MATCHED", securityScheme: null }
];

const ratePolicyTokens = {
  ExternalAvailabilityCheck: ["sustained_rps_per_principal: 10", "burst_per_principal: 20", "fleet_rps: 50", "server_timeout_seconds: 2", "queue_limit: 0", "partition_claims: [token_use, sub]"],
  ExternalBulkRead: ["sustained_rps_per_principal: 2", "burst_per_principal: 4", "fleet_rps: 10", "server_timeout_seconds: 10", "queue_limit: 0", "partition_claims: [token_use, sub]"],
  ExternalAllocationWrite: ["sustained_rps_per_principal: 5", "burst_per_principal: 10", "fleet_rps: 25", "queue_limit: 0", "partition_claims: [token_use, sub]"],
  ExternalOperatorRead: ["sustained_rps_per_principal: 2", "burst_per_principal: 4", "fleet_rps: 10", "server_timeout_seconds: 10", "queue_limit: 0", "partition_claims: [sub]"],
  ExternalOperatorMutation: ["sustained_rps_per_principal: 0.5", "burst_per_principal: 2", "fleet_rps: 5", "server_timeout_seconds: 15", "queue_limit: 0", "partition_claims: [sub]"],
  ExternalOperatorHighRisk: ["sustained_rps_per_principal: 0.1", "burst_per_principal: 1", "fleet_rps: 1", "server_timeout_seconds: 15", "queue_limit: 0", "partition_claims: [sub]"],
  AuthSensitive: ["permit_limit: 10", "window_seconds: 60", "queue_limit: 0", "partition: VERIFIED_REMOTE_IP"]
};

const retryPolicyTokens = {
  ExternalAvailabilityCheckRetry: ["max_retries: 1", "total_budget_seconds: 5", "retryable_statuses: [408, 429, 502, 503, 504]", "honor_retry_after: true", "backoff: FULL_JITTER"],
  ExternalBulkReadRetry: ["max_retries: 2", "total_budget_seconds: 30", "retryable_statuses: [408, 429, 502, 503, 504]", "honor_retry_after: true", "backoff: FULL_JITTER_BASE_500MS_CAP_5S"],
  ExternalOperatorReadRetry: ["max_retries: 1", "total_budget_seconds: 20", "retryable_statuses: [408, 429, 502, 503, 504]", "honor_retry_after: true", "backoff: FULL_JITTER"],
  ExternalManualReplayOnly: ["max_retries: 0", "total_budget_seconds: 0", "replay: MANUAL_SAME_IDEMPOTENCY_KEY_AND_PAYLOAD_ONLY", "honor_retry_after: true"],
  // NM3-32b: reserve and release. Replaying the same key and body is valid and expected; 429 + Retry-After is retried.
  ExternalIdempotentReplay: ["max_retries: 5", "replay: SAME_IDEMPOTENCY_KEY_AND_PAYLOAD_ONLY", "retryable_statuses: [408, 429, 502, 503, 504]", "non_retryable_statuses: [400, 401, 403, 404, 409, 422, 500]", "honor_retry_after: true", "backoff: GROWING_PAUSE_WITH_JITTER", "provider_enforces_cap: false", "after_budget: OUTCOME_UNKNOWN_KEEP_SAME_KEY_AND_BODY"],
  AuthSensitiveNoRetry: ["max_retries: 0", "total_budget_seconds: 0", "honor_retry_after: true"]
};

const normalize = text => text.replace(/\r\n?/g, "\n");
const read = file => normalize(fs.readFileSync(path.join(root, "openapi/ops-core", file), "utf8"));
const escapeRegex = value => value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

function operationBlock(text, operationId) {
  const lines = normalize(text).split("\n");
  const operationLine = lines.findIndex(line => line.trim() === `operationId: ${operationId}`);
  assert.notEqual(operationLine, -1, `missing operationId ${operationId}`);
  let start = operationLine;
  while (start >= 0 && !/^    (get|post|put|patch|delete):$/.test(lines[start])) start -= 1;
  assert.ok(start >= 0, `missing method block for ${operationId}`);
  let end = lines.length;
  for (let index = operationLine + 1; index < lines.length; index += 1) {
    if (/^    (get|post|put|patch|delete):$/.test(lines[index]) || /^  \/|^components:/.test(lines[index])) {
      end = index;
      break;
    }
  }
  return lines.slice(start, end).join("\n");
}

function responseComponentBlock(text, component) {
  const lines = normalize(text).split("\n");
  const responsesStart = lines.findIndex(line => line === "  responses:");
  assert.ok(responsesStart >= 0, "components.responses missing");
  const start = lines.findIndex((line, index) => index > responsesStart && line === `    ${component}:`);
  assert.ok(start > responsesStart, `missing response component ${component}`);
  let end = lines.length;
  for (let index = start + 1; index < lines.length; index += 1) {
    if (/^    [A-Za-z][A-Za-z0-9]*:/.test(lines[index]) || /^  [A-Za-z][A-Za-z0-9]*:/.test(lines[index])) {
      end = index;
      break;
    }
  }
  return lines.slice(start, end).join("\n");
}

function rootCatalogEntryBlock(text, catalog, entry) {
  const lines = normalize(text).split("\n");
  const catalogStart = lines.findIndex(line => line === `${catalog}:`);
  assert.ok(catalogStart >= 0, `missing root catalog ${catalog}`);
  const start = lines.findIndex((line, index) => index > catalogStart && line === `  ${entry}:`);
  assert.ok(start > catalogStart, `missing ${catalog} target ${entry}`);
  let end = lines.length;
  for (let index = start + 1; index < lines.length; index += 1) {
    if (/^  [^ ]+.*:$/.test(lines[index]) || /^[^ ]/.test(lines[index])) {
      end = index;
      break;
    }
  }
  return lines.slice(start, end).join("\n");
}

function assertScalar(block, key, value, operationId) {
  const pattern = new RegExp(`^      ${escapeRegex(key)}: ${escapeRegex(value)}$`, "m");
  assert.match(block, pattern, `${operationId} ${key} drift`);
  assert.equal((block.match(new RegExp(`^      ${escapeRegex(key)}:`, "gm")) ?? []).length, 1, `${operationId} ${key} must be unique`);
}

function assertOperation(operation, textOverride) {
  const text = normalize(textOverride ?? read(operation.file));
  const block = operationBlock(text, operation.operationId);
  const expectedSecurity = operation.securityScheme
    ? new RegExp(`^      security:\n        - ${escapeRegex(operation.securityScheme)}: \\[\\]$`, "m")
    : /^      security: \[\]$/m;
  assert.match(block, expectedSecurity, `${operation.operationId} security drift`);
  if (operation.securityScheme) {
    assert.match(
      text,
      new RegExp(`^  securitySchemes:\n(?:[\\s\\S]*?)^    ${escapeRegex(operation.securityScheme)}:\n      type: http\n      scheme: bearer\n      bearerFormat: JWT$`, "m"),
      `${operation.operationId} security scheme target missing`
    );
  }
  assertScalar(block, "x-auth-class", operation.authClass, operation.operationId);
  assertScalar(block, "x-audience", operation.audience, operation.operationId);
  assertScalar(block, "x-token-use", operation.tokenUse, operation.operationId);
  assertScalar(block, "x-permission", operation.permission, operation.operationId);
  assertScalar(block, "x-permission-scope", operation.scope, operation.operationId);
  assertScalar(block, "x-rate-limit-policy", operation.rate, operation.operationId);
  assertScalar(block, "x-retry-policy", operation.retry, operation.operationId);
  assertScalar(block, "x-idempotency-disposition", operation.idempotency, operation.operationId);
  assertScalar(block, "x-runtime-policy", `"${operation.runtime}"`, operation.operationId);
  assertScalar(block, "x-owner-decision-ref", operation.ownerDecision ?? ownerDecision, operation.operationId);
  assert.doesNotMatch(block, /^      x-auth-alternatives:/m, `${operation.operationId} must not declare conditional auth`);
  if (operation.idempotency === "IDEMPOTENCY_KEY_REQUIRED") {
    assert.match(block, /#\/components\/parameters\/IdempotencyKey/, `${operation.operationId} idempotency header reference missing`);
    assert.match(text, /^    IdempotencyKey:\n      name: X-Idempotency-Key\n      in: header\n      required: true$/m);
  }

  const audienceCatalog = rootCatalogEntryBlock(text, "x-audience-catalog", operation.audience);
  assert.match(audienceCatalog, new RegExp(`auth_class: ${operation.authClass}\\b`));
  assert.match(audienceCatalog, new RegExp(`token_use: ${operation.tokenUse}\\b`));
  assert.match(audienceCatalog, new RegExp(`permission_scope: ${operation.scope}\\b`));
  const rateCatalog = rootCatalogEntryBlock(text, "x-rate-limit-policies", operation.rate);
  for (const token of ratePolicyTokens[operation.rate]) assert.match(rateCatalog, new RegExp(escapeRegex(token)));
  if (operation.rate !== "AuthSensitive") {
    assert.match(rateCatalog, /fleet_authority_id: OPS_CORE_EXTERNAL_FLEET_LIMITER_V1/);
    assert.match(rateCatalog, /fleet_authority_config_key: RateLimiting__External__FleetAuthorityRef/);
    assert.match(rateCatalog, /startup_fail_closed: true/);
  }
  const retryCatalog = rootCatalogEntryBlock(text, "x-retry-policies", operation.retry);
  for (const token of retryPolicyTokens[operation.retry]) assert.match(retryCatalog, new RegExp(escapeRegex(token)));

  const responseMatch =
    block.match(/^        "429": \{ \$ref: "#\/components\/responses\/([A-Za-z0-9]+)" \}$/m) ??
    block.match(/^        "429":\n          \$ref: "#\/components\/responses\/([A-Za-z0-9]+)"$/m);
  assert.ok(responseMatch, `${operation.operationId} external 429 mapping missing`);
  const response = responseComponentBlock(text, responseMatch[1]);
  assert.match(response, /^      x-error-code: RATE_LIMITED$/m);
  assert.match(response, /^      x-http-status: 429$/m);
  assert.match(response, /^      x-retryable: true$/m);
  assert.match(response, /^        Retry-After:/m);
  assert.match(response, /Retry-After:[\s\S]*?type: integer/);
  assert.match(response, /Retry-After:[\s\S]*?minimum: 1/);
  assert.match(response, /#\/components\/schemas\/ErrorEnvelope|schemas\/.*error.*schema\.json/);
}

assert.equal(operations.length, 27, "runtime security operation inventory must remain 27");
assert.equal(new Set(operations.map(operation => operation.operationId)).size, 27, "operationId values must be unique");

for (const operation of operations) assertOperation(operation);

const first = operations[0];
const firstText = read(first.file);
assert.throws(
  () => assertOperation(first, firstText.replace("x-permission: SELLABLE_CHECK", "x-permission: ADMIN_FULL")),
  /x-permission drift/
);
assert.throws(
  () => assertOperation(first, firstText.replace("minimum: 1", "minimum: 0")),
  /minimum: 1/
);

const operator = operations.find(operation => operation.operationId === "createRecallCaseV1");
const operatorText = read(operator.file);
assert.throws(
  () => assertOperation(operator, operatorText.replace("x-token-use: ABSENT", "x-token-use: service")),
  /x-token-use drift/
);
assert.throws(
  () => assertOperation(operator, operatorText.replace("x-idempotency-disposition: IDEMPOTENCY_KEY_REQUIRED", "x-idempotency-disposition: NOT_APPLICABLE_READ_ONLY")),
  /x-idempotency-disposition drift/
);

// The two allocation write operations also pin their own tamper cases: wrong bucket, wrong audience, optional idempotency.
for (const operationId of ["reserveInventoryAllocationV1", "releaseInventoryAllocationV1"]) {
  const write = operations.find(operation => operation.operationId === operationId);
  const writeText = read(write.file);
  const writeBlock = operationBlock(writeText, operationId);
  for (const [needle, replacement, failure] of [
    ["x-rate-limit-policy: ExternalAllocationWrite", "x-rate-limit-policy: ExternalAvailabilityCheck", /x-rate-limit-policy drift/],
    ["x-audience: ginsengfood-ops-core-external-allocation-v1", "x-audience: ginsengfood-ops-core-external-bulk-read-v1", /x-audience drift/],
    ["x-idempotency-disposition: IDEMPOTENCY_KEY_REQUIRED", "x-idempotency-disposition: NOT_APPLICABLE_READ_ONLY", /x-idempotency-disposition drift/],
    ["x-retry-policy: ExternalIdempotentReplay", "x-retry-policy: ExternalBulkReadRetry", /x-retry-policy drift/]
  ]) {
    assert.ok(writeBlock.includes(needle), `${operationId} tamper setup failed for ${needle}`);
    assert.throws(
      () => assertOperation(write, writeText.replace(writeBlock, () => writeBlock.replace(needle, () => replacement))),
      failure
    );
  }
}

// NM3-32b point 6: what the M3 service principal needs, written down next to the metadata that proves it. The token
// request has no audience or scope parameter, so the principal's grants decide the audiences; the notes list the three
// audiences and the ten approved permissions, and every one of them must still exist in the operation metadata above.
const m3Audiences = [
  "ginsengfood-ops-core-external-availability-v1",
  "ginsengfood-ops-core-external-bulk-read-v1",
  "ginsengfood-ops-core-external-allocation-v1"
];
const m3Permissions = [
  "SELLABLE_CHECK", "SELLABLE_STATUS_VIEW", "SKU_CATALOG_VIEW", "RECALL_CASE_VIEW", "RECALL_HOLD_VIEW",
  "INVENTORY_ALLOCATION_CREATE", "INVENTORY_ALLOCATION_VIEW", "INVENTORY_BALANCE_VIEW", "WAREHOUSE_VIEW", "WAREHOUSE_RECEIPT_VIEW"
];
// The 27-row table above is the X04D inventory; the list route of allocations is an X03B operation, so the
// cross-check reads the declared x-audience and x-permission of every OpenAPI file instead.
const declared = { audiences: new Set(), permissions: new Set() };
for (const file of fs.readdirSync(path.join(root, "openapi/ops-core")).filter(name => name.endsWith(".yaml"))) {
  const text = read(file);
  for (const match of text.matchAll(/^ {6}x-audience: (\S+)$/gm)) declared.audiences.add(match[1]);
  for (const match of text.matchAll(/^ {6}x-permission: (\S+)$/gm)) declared.permissions.add(match[1]);
}
const m3Notes = normalize(fs.readFileSync(path.join(root, "docs/m3-allocation-integration-notes.md"), "utf8"));
const principalStart = m3Notes.indexOf("## 6. The service principal of M3: audiences and permissions");
assert.notEqual(principalStart, -1, "notes: missing section 6 on the M3 service principal");
const principalSection = m3Notes.slice(principalStart, m3Notes.indexOf("\n## ", principalStart + 5) === -1 ? undefined : m3Notes.indexOf("\n## ", principalStart + 5));
for (const audience of m3Audiences) {
  assert.ok(principalSection.includes(`\`${audience}\``), `notes list audience ${audience}`);
  assert.ok(declared.audiences.has(audience), `no operation declares audience ${audience}`);
}
for (const permission of m3Permissions) {
  assert.ok(principalSection.includes(`\`${permission}\``), `notes list permission ${permission}`);
  assert.ok(declared.permissions.has(permission), `no operation declares permission ${permission}`);
}
// Operation <-> permission pairs written in the notes must be the ones the OpenAPI files declare (verifier M15/M16).
const declaredPermissionOf = new Map();
const declaredAudienceOf = new Map();
for (const file of fs.readdirSync(path.join(root, "openapi/ops-core")).filter(name => name.endsWith(".yaml"))) {
  let current = null;
  for (const line of read(file).split("\n")) {
    const op = line.match(/^ {6}operationId: (\w+)$/);
    if (op) current = op[1];
    const aud = line.match(/^ {6}x-audience: (\S+)$/);
    if (aud && current) declaredAudienceOf.set(current, aud[1]);
    const perm = line.match(/^ {6}x-permission: (\S+)$/);
    if (perm && current) declaredPermissionOf.set(current, perm[1]);
  }
}
const tableText = principalSection.split("\n").filter(line => line.startsWith("| `ginsengfood-ops-core-external-")).join("\n");
const pairsInNotes = [...tableText.matchAll(/`(\w+V1)` \(`([A-Z_]+)`\)/g)].map(match => [match[1], match[2]]);
const expectedPairs = [
  ["checkAvailabilityV1", "SELLABLE_CHECK"], ["getSellableStatusV1", "SELLABLE_STATUS_VIEW"],
  ["listInventoryAllocationsV1", "INVENTORY_ALLOCATION_VIEW"], ["listStockBalancesV1", "INVENTORY_BALANCE_VIEW"],
  ["listWarehousesV1", "WAREHOUSE_VIEW"], ["listWarehouseLocationsV1", "WAREHOUSE_VIEW"], ["listWarehouseReceiptsV1", "WAREHOUSE_RECEIPT_VIEW"],
  ["getSkuV1", "SKU_CATALOG_VIEW"], ["getSkuProductionAvailabilityV1", "SKU_CATALOG_VIEW"], ["getSkuOperationalStatusV1", "SELLABLE_STATUS_VIEW"],
  ["getRecallCaseV1", "RECALL_CASE_VIEW"], ["getSaleLockV1", "RECALL_HOLD_VIEW"],
  ["reserveInventoryAllocationV1", "INVENTORY_ALLOCATION_CREATE"], ["releaseInventoryAllocationV1", "INVENTORY_ALLOCATION_CREATE"]
];
assert.deepEqual(pairsInNotes.map(pair => pair.join(" ")).sort(), expectedPairs.map(pair => pair.join(" ")).sort(), "notes section 6: the operation (permission) pairs drifted");
for (const [operationId, permission] of expectedPairs) {
  assert.equal(declaredPermissionOf.get(operationId), permission, `${operationId} declares x-permission ${permission}`);
}
// The operations named as outside the ten (403 for the M3 principal) really declare a permission that is not one of the ten.
for (const [operationId, permission] of [["listInventoryLedgerV1", "INVENTORY_LEDGER_VIEW"], ["listStockAlertsV1", "STOCK_ALERT_VIEW"], ["getPublicSkuV1", "PRODUCT_PUBLIC_VIEW"]]) {
  assert.equal(declaredPermissionOf.get(operationId), permission, `${operationId} declares x-permission ${permission}`);
  assert.ok(!m3Permissions.includes(permission), `${permission} is outside the ten`);
  assert.ok(principalSection.includes(`\`${operationId}\` (\`${permission}\`)`), `notes name ${operationId} (${permission}) as outside the ten`);
}
// The audience rows: the operation sits in the row of the audience it declares (verifier M15/M16).
const audienceRows = Object.fromEntries(principalSection.split("\n").filter(line => line.startsWith("| `ginsengfood-ops-core-external-")).map(line => [line.match(/^\| `([^`]+)`/)[1], line]));
for (const [operationId] of expectedPairs) {
  const audience = declaredAudienceOf.get(operationId);
  assert.ok(audienceRows[audience]?.includes(`\`${operationId}\``), `notes: ${operationId} must be in the row of ${audience}`);
  for (const other of Object.keys(audienceRows).filter(name => name !== audience)) {
    assert.ok(!audienceRows[other].includes(`\`${operationId}\``), `notes: ${operationId} must not be in the row of ${other}`);
  }
}
// The ceiling paragraph names exactly the ten permissions and says "ten" (verifier M28).
const ceilingParagraph = principalSection.split("\n\n").find(paragraph => paragraph.startsWith("The provider caps the permissions"));
assert.ok(ceilingParagraph, "notes section 6: ceiling paragraph missing");
assert.match(ceilingParagraph, /at ten, the approved ceiling/);
assert.deepEqual([...new Set([...ceilingParagraph.slice(0, ceilingParagraph.indexOf("Operations whose")).matchAll(/`([A-Z][A-Z_]+)`/g)].map(match => match[1]))].sort(), [...m3Permissions].sort(), "notes section 6: the ceiling lists exactly the ten permissions");
for (const phrase of ["no audience, scope or permission parameter", "INVENTORY_ALLOCATION_RELEASE", "403", "ten", "never inferred from a read permission"]) {
  assert.ok(principalSection.includes(phrase), `notes section 6 must say: ${phrase}`);
}
const serviceAuthText = read("service-auth.v1.yaml");
assert.match(serviceAuthText.replace(/\s+/g, " "), /carries only client_id and client_secret: there is no audience, scope or permission parameter/);
assert.match(serviceAuthText.replace(/\s+/g, " "), /INVENTORY_ALLOCATION_CREATE is the only permission that adds the allocation audience/);
const tokenRequestBlock = serviceAuthText.slice(serviceAuthText.indexOf("    ServiceTokenRequest:"), serviceAuthText.indexOf("    ServiceTokenResponse:"));
assert.deepEqual([...tokenRequestBlock.matchAll(/^        ([a-z_]+):$/gm)].map(match => match[1]), ["client_id", "client_secret"], "token request has exactly client_id and client_secret");

// NM3-32b point 7: the token may be cached in memory (the consumer has 10 token requests per minute per IP), never logged
// or written to disk; and the X-Correlation-Id grammar the provider enforces is part of the contract, not only of the webhook docs.
const squash = text => text.replace(/\s+/g, " ");
const authText = squash(serviceAuthText);
assert.doesNotMatch(authText, /returned tokens must not be logged or cached/, "service-auth.v1.yaml still forbids caching the token");
assert.match(authText, /never be written to a log or to disk/);
assert.match(authText, /may be kept in the consumer's process memory and reused until shortly before its expires_in elapses/);
assert.match(authText, /Cache-Control: no-store header forbids HTTP-layer caching, not in-memory reuse/);
assert.match(authText, /10 requests per minute per verified remote IP/);
assert.match(squash(fs.readFileSync(path.join(root, "openapi/ops-core/README.md"), "utf8")), /access token are never logged or written to disk; the token may be cached in memory until its `expires_in` elapses/);
const correlationStandard = squash(normalize(fs.readFileSync(path.join(root, "docs/correlation-audit-standard.md"), "utf8")));
for (const phrase of [
  "## X-Correlation-Id on the external /v1 API",
  "`^[A-Za-z0-9:_.-]{1,128}$`",
  "1 to 128 characters of `A-Z`, `a-z`, `0-9`, `:`, `_`, `.`, `-`",
  "is not an error",
  "generates a UUID",
  "echoed in the `X-Correlation-Id` response header",
  "must equal the header exactly",
  "422",
  // verifier F2: the 200 answer of the token endpoint is a bare OAuth-style body, it has no envelope and so no correlation block
  "except the `200` answer of `POST /v1/service-tokens`",
  "bare OAuth-style body without an envelope",
  "response header only"
]) {
  assert.ok(correlationStandard.includes(phrase), `correlation standard must say: ${phrase}`);
}
assert.ok(squash(m3Notes).includes("`X-Correlation-Id` rules are in `docs/correlation-audit-standard.md`"), "notes point to the correlation rule");

console.log("X04D external runtime v1 security metadata PASS: 27/27 operations plus negative tamper checks.");
