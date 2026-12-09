import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import fs from "node:fs";
import path from "node:path";

// X03B write surface: POST /v1/inventory/allocations (reserve) and POST /v1/inventory/allocations/release.
// Mirrors external-bulk-read-v1.contract.test.mjs: operation metadata is read from the OpenAPI text, payloads
// (examples + fixtures) are validated against the JSON Schemas, and every guarantee has a tamper/negative case.

const root = path.resolve(import.meta.dirname, "../..");
const inventoryFile = "openapi/ops-core/inventory.v1.yaml";
const allocationAudience = "ginsengfood-ops-core-external-allocation-v1";
const allocationStatuses = ["RESERVED", "CONFIRMED", "ISSUED", "RELEASED"];

const normalizeNewlines = text => text.replace(/\r\n?/g, "\n");
const read = relative => normalizeNewlines(fs.readFileSync(path.join(root, relative), "utf8"));
const parseJson = relative => JSON.parse(read(relative));
const exists = relative => fs.existsSync(path.join(root, relative));

// ---------------------------------------------------------------------------------------------------------
// Minimal JSON Schema validator (same subset as the bulk-read test, plus maxLength).
// ---------------------------------------------------------------------------------------------------------
function loadSchema(relative) {
  return { schema: parseJson(relative), file: path.join(root, relative) };
}

function resolveRef(ref, schemaFile) {
  const [relative, fragment] = ref.split("#", 2);
  const target = relative ? path.resolve(path.dirname(schemaFile), relative) : schemaFile;
  let schema = JSON.parse(fs.readFileSync(target, "utf8"));
  if (fragment) {
    assert.match(fragment, /^\//, `unsupported JSON pointer fragment: #${fragment}`);
    for (const token of fragment.slice(1).split("/")) {
      schema = schema[token.replaceAll("~1", "/").replaceAll("~0", "~")];
      assert.ok(schema, `unresolved JSON pointer #${fragment}`);
    }
  }
  return { schema, file: target };
}

function validateSchema(schema, value, schemaFile, location = "$") {
  if (schema === true) return;
  assert.notEqual(schema, false, `${location} is not allowed here`);
  if (schema.$ref) {
    const resolved = resolveRef(schema.$ref, schemaFile);
    return validateSchema(resolved.schema, value, resolved.file, location);
  }
  if (schema.allOf) for (const part of schema.allOf) validateSchema(part, value, schemaFile, location);
  if (schema.oneOf) {
    const matches = schema.oneOf.filter(part => {
      try {
        validateSchema(part, value, schemaFile, location);
        return true;
      } catch {
        return false;
      }
    });
    assert.equal(matches.length, 1, `${location} must match exactly one oneOf branch`);
  }
  if (schema.const !== undefined) assert.deepEqual(value, schema.const, `${location} must equal const`);
  if (schema.enum) assert.ok(schema.enum.includes(value), `${location} must be in enum`);
  if (schema.type) {
    const allowed = Array.isArray(schema.type) ? schema.type : [schema.type];
    const actual = value === null ? "null" : Array.isArray(value) ? "array" : Number.isInteger(value) ? "integer" : typeof value;
    const normalized = actual === "integer" && allowed.includes("number") ? "number" : actual;
    assert.ok(allowed.includes(normalized), `${location} expected ${allowed.join("|")}, got ${actual}`);
  }
  if (typeof value === "string") {
    if (schema.minLength !== undefined) assert.ok(value.length >= schema.minLength, `${location} minLength`);
    if (schema.maxLength !== undefined) assert.ok(value.length <= schema.maxLength, `${location} maxLength`);
    if (schema.pattern) assert.match(value, new RegExp(schema.pattern), `${location} pattern`);
    if (schema.format === "uuid") assert.match(value, /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i, `${location} uuid`);
    if (schema.format === "date-time") assert.ok(value.includes("T") && Number.isFinite(Date.parse(value)), `${location} date-time`);
  }
  if (typeof value === "number") {
    if (schema.minimum !== undefined) assert.ok(value >= schema.minimum, `${location} minimum`);
    if (schema.maximum !== undefined) assert.ok(value <= schema.maximum, `${location} maximum`);
  }
  if (Array.isArray(value)) {
    if (schema.minItems !== undefined) assert.ok(value.length >= schema.minItems, `${location} minItems`);
    if (schema.maxItems !== undefined) assert.ok(value.length <= schema.maxItems, `${location} maxItems`);
    if (schema.items) value.forEach((item, index) => validateSchema(schema.items, item, schemaFile, `${location}[${index}]`));
  }
  if (value !== null && typeof value === "object" && !Array.isArray(value)) {
    for (const required of schema.required ?? []) assert.ok(Object.hasOwn(value, required), `${location}.${required} required`);
    if (schema.additionalProperties === false) {
      for (const key of Object.keys(value)) assert.ok(Object.hasOwn(schema.properties ?? {}, key), `${location}.${key} is not whitelisted`);
    }
    for (const [key, propertySchema] of Object.entries(schema.properties ?? {})) {
      if (Object.hasOwn(value, key)) validateSchema(propertySchema, value[key], schemaFile, `${location}.${key}`);
    }
  }
}

function validateAgainst(schemaRelative, value, fragment = "") {
  const loaded = loadSchema(schemaRelative);
  const target = fragment ? resolveRef(`#${fragment}`, loaded.file) : loaded;
  validateSchema(target.schema, value, target.file);
}

function validateEnvelope(payload, dataSchemaRelative) {
  assert.equal(payload.schemaVersion, "v1");
  assert.deepEqual(Object.keys(payload).sort(), ["correlation", "data", "schemaVersion"].sort());
  const correlation = loadSchema("schemas/common/correlation.schema.json");
  validateSchema(correlation.schema, payload.correlation, correlation.file, "$.correlation");
  validateAgainst(dataSchemaRelative, payload.data);
}

// ---------------------------------------------------------------------------------------------------------
// OpenAPI text helpers (indentation based, same approach as the bulk-read test).
// ---------------------------------------------------------------------------------------------------------
function extractPathBlock(text, route) {
  const lines = normalizeNewlines(text).split("\n");
  const start = lines.findIndex(line => line === `  ${route}:`);
  assert.notEqual(start, -1, `missing route ${route}`);
  let end = lines.length;
  for (let index = start + 1; index < lines.length; index += 1) {
    if (/^  \//.test(lines[index]) || /^components:/.test(lines[index])) {
      end = index;
      break;
    }
  }
  return lines.slice(start, end).join("\n");
}

function extractMethodBlock(pathBlock, method) {
  const lines = normalizeNewlines(pathBlock).split("\n");
  const start = lines.findIndex(line => line === `    ${method}:`);
  assert.notEqual(start, -1, `missing ${method} method`);
  let end = lines.length;
  for (let index = start + 1; index < lines.length; index += 1) {
    if (/^    [a-z][a-z-]*:/.test(lines[index])) {
      end = index;
      break;
    }
  }
  return lines.slice(start, end).join("\n");
}

function extractInlineResponse(methodBlock, status) {
  const lines = methodBlock.split("\n");
  const start = lines.findIndex(line => line.startsWith(`        "${status}":`));
  assert.notEqual(start, -1, `missing response ${status}`);
  let end = lines.length;
  for (let index = start + 1; index < lines.length; index += 1) {
    if (/^        "\d{3}":/.test(lines[index])) {
      end = index;
      break;
    }
  }
  return lines.slice(start, end).join("\n");
}

function extractComponentBlock(text, group, component) {
  const lines = normalizeNewlines(text).split("\n");
  const componentsStart = lines.findIndex(line => line === "components:");
  const groupStart = lines.findIndex((line, index) => index > componentsStart && line === `  ${group}:`);
  assert.ok(groupStart > componentsStart, `components.${group} missing`);
  const start = lines.findIndex((line, index) => index > groupStart && line === `    ${component}:`);
  assert.notEqual(start, -1, `missing ${group} component ${component}`);
  let end = lines.length;
  for (let index = start + 1; index < lines.length; index += 1) {
    if (/^    [A-Za-z][A-Za-z0-9]*:/.test(lines[index]) || /^  [A-Za-z][A-Za-z0-9]*:/.test(lines[index])) {
      end = index;
      break;
    }
  }
  return lines.slice(start, end).join("\n");
}

function extractRootCatalogEntry(text, catalog, entry) {
  const lines = normalizeNewlines(text).split("\n");
  const catalogStart = lines.findIndex(line => line === `${catalog}:`);
  assert.notEqual(catalogStart, -1, `missing root catalog ${catalog}`);
  const start = lines.findIndex((line, index) => index > catalogStart && line === `  ${entry}:`);
  assert.notEqual(start, -1, `missing ${catalog} entry ${entry}`);
  let end = lines.length;
  for (let index = start + 1; index < lines.length; index += 1) {
    if (/^  [^ ].*:/.test(lines[index]) || /^[^ ]/.test(lines[index])) {
      end = index;
      break;
    }
  }
  return lines.slice(start, end).join("\n");
}

// ---------------------------------------------------------------------------------------------------------
// The two write operations.
// ---------------------------------------------------------------------------------------------------------
const errorDefinitions = schemaFile => ({
  "400": { code: "INVALID_REQUEST", retryable: false, ref: `${schemaFile}#/$defs/InvalidRequest` },
  "401": { code: "UNAUTHORIZED", retryable: false, ref: `${schemaFile}#/$defs/Unauthorized` },
  "403": { code: "FORBIDDEN", retryable: false, ref: `${schemaFile}#/$defs/Forbidden` },
  "404": { code: "NOT_FOUND", retryable: false, ref: `${schemaFile}#/$defs/NotFound` },
  "422": { code: "VALIDATION_FAILED", retryable: false, ref: `${schemaFile}#/$defs/ValidationFailed` },
  "500": { code: "INTERNAL_ERROR", retryable: false, ref: `${schemaFile}#/$defs/InternalError` }
});

const operations = [
  {
    operationId: "reserveInventoryAllocationV1",
    route: "/v1/inventory/allocations",
    writeSurface: "EXTERNAL_ALLOCATION_RESERVE",
    requestSchema: "external-allocation-reserve-request.schema.json",
    resultSchema: "external-allocation-reserve-result.schema.json",
    errorSchema: "external-allocation-reserve-error.schema.json",
    successStatuses: ["200", "201"],
    rateLimitedComponent: "AllocationReserveRateLimited",
    conflictDefs: ["InsufficientStock", "AllocationConflict"],
    conflictCode: "INSUFFICIENT_STOCK"
  },
  {
    operationId: "releaseInventoryAllocationV1",
    route: "/v1/inventory/allocations/release",
    writeSurface: "EXTERNAL_ALLOCATION_RELEASE",
    requestSchema: "external-allocation-release-request.schema.json",
    resultSchema: "external-allocation-release-result.schema.json",
    errorSchema: "external-allocation-release-error.schema.json",
    successStatuses: ["200"],
    rateLimitedComponent: "AllocationReleaseRateLimited",
    conflictDefs: ["AllocationConflict", "AllocationNotHeld"],
    conflictCode: "ALLOCATION_CONFLICT"
  }
];

function assertWriteOperation(operation, textOverride) {
  const text = normalizeNewlines(textOverride ?? read(inventoryFile));
  const block = extractMethodBlock(extractPathBlock(text, operation.route), "post");
  const id = operation.operationId;
  assert.match(block, new RegExp(`operationId: ${id}\\b`), `${id} operationId drift`);
  assert.match(block, /security:\n\s+- ServiceBearer: \[\]/, `${id} security drift`);
  assert.match(block, /x-auth-class: SERVICE_BEARER/, `${id} x-auth-class drift`);
  assert.match(block, /x-token-use: service/, `${id} x-token-use drift`);
  assert.match(block, new RegExp(`x-audience: ${allocationAudience}\\b`), `${id} x-audience drift`);
  assert.match(block, /x-permission: INVENTORY_ALLOCATION_CREATE\b/, `${id} x-permission drift`);
  assert.match(block, /x-permission-scope: SERVICE/, `${id} x-permission-scope drift`);
  assert.match(block, /x-rate-limit-policy: ExternalAllocationWrite(?![A-Za-z0-9_])/, `${id} x-rate-limit-policy drift`);
  assert.match(block, /x-idempotency: REQUIRED/, `${id} x-idempotency drift`);
  assert.match(block, new RegExp(`x-write-surface: ${operation.writeSurface}\\b`), `${id} x-write-surface drift`);
  assert.match(block, /\$ref: "#\/components\/parameters\/IdempotencyKey"/, `${id} must reference the shared X-Idempotency-Key parameter`);
  assert.doesNotMatch(block, /maxLength: 100\b/, `${id} must not restate a 100-character idempotency limit`);
  assert.match(block, new RegExp(`requestBody:[\\s\\S]*schemas/ops/x03b/${operation.requestSchema.replaceAll(".", "\\.")}`), `${id} request schema drift`);

  for (const status of operation.successStatuses) {
    const response = extractInlineResponse(block, status);
    assert.match(response, new RegExp(`schemas/ops/x03b/${operation.resultSchema.replaceAll(".", "\\.")}`), `${id} ${status} result schema drift`);
  }

  for (const [status, expected] of Object.entries(errorDefinitions(operation.errorSchema))) {
    const response = extractInlineResponse(block, status);
    assert.match(response, new RegExp(`x-error-code: ${expected.code}\\b`), `${id} ${status} x-error-code drift`);
    assert.match(response, new RegExp(`x-http-status: ${status}\\b`), `${id} ${status} x-http-status drift`);
    assert.match(response, new RegExp(`x-retryable: ${expected.retryable}\\b`), `${id} ${status} x-retryable drift`);
    assert.ok(response.includes(`schemas/ops/x03b/${expected.ref}`), `${id} ${status} error schema ref drift`);
  }

  const conflict = extractInlineResponse(block, "409");
  assert.match(conflict, new RegExp(`x-error-code: ${operation.conflictCode}\\b`), `${id} 409 x-error-code drift`);
  assert.match(conflict, /x-http-status: 409\b/);
  assert.match(conflict, /x-retryable: false\b/);
  for (const definition of operation.conflictDefs) {
    assert.ok(conflict.includes(`schemas/ops/x03b/${operation.errorSchema}#/$defs/${definition}`), `${id} 409 must offer ${definition}`);
  }

  assert.ok(
    extractInlineResponse(block, "429").includes(`#/components/responses/${operation.rateLimitedComponent}`),
    `${id} 429 component drift`
  );
  const rateLimited = extractComponentBlock(text, "responses", operation.rateLimitedComponent);
  assert.match(rateLimited, /x-error-code: RATE_LIMITED\b/);
  assert.match(rateLimited, /x-http-status: 429\b/);
  assert.match(rateLimited, /x-retryable: true\b/);
  assert.match(rateLimited, /Retry-After: \{ required: true, schema: \{ type: integer, minimum: 1 \} \}/);
  assert.ok(rateLimited.includes(`schemas/ops/x03b/${operation.errorSchema}#/$defs/RateLimited`), `${operation.rateLimitedComponent} schema drift`);
}

for (const operation of operations) {
  assertWriteOperation(operation);
  // Tamper checks: every guarantee the helper asserts must fail when its metadata line is damaged.
  const sourceText = read(inventoryFile);
  const sourceBlock = extractMethodBlock(extractPathBlock(sourceText, operation.route), "post");
  for (const [needle, replacement, failure] of [
    ["x-permission: INVENTORY_ALLOCATION_CREATE", "x-permission: ADMIN_FULL", /x-permission drift/],
    [`x-audience: ${allocationAudience}`, "x-audience: ginsengfood-ops-core-external-bulk-read-v1", /x-audience drift/],
    ["x-rate-limit-policy: ExternalAllocationWrite", "x-rate-limit-policy: ExternalAvailabilityCheck", /x-rate-limit-policy drift/],
    ["x-idempotency: REQUIRED", "x-idempotency: OPTIONAL", /x-idempotency drift/],
    [`x-write-surface: ${operation.writeSurface}`, "x-write-surface: EXTERNAL_ALLOCATION_CONFIRM", /x-write-surface drift/],
    ['$ref: "#/components/parameters/IdempotencyKey"', "schema: { type: string, minLength: 1, maxLength: 100 }", /shared X-Idempotency-Key parameter/]
  ]) {
    assert.ok(sourceBlock.includes(needle), `${operation.operationId} tamper setup failed for ${needle}`);
    assert.throws(
      () => assertWriteOperation(operation, sourceText.replace(sourceBlock, () => sourceBlock.replace(needle, () => replacement))),
      failure
    );
  }
}

// ExternalAllocationWrite is defined in the file that uses it (the 2026-09-21 contract referenced it without defining it).
const inventoryText = read(inventoryFile);
const writePolicy = extractRootCatalogEntry(inventoryText, "x-rate-limit-policies", "ExternalAllocationWrite");
for (const token of [
  "sustained_rps_per_principal: 5",
  "burst_per_principal: 10",
  "fleet_rps: 25",
  "queue_limit: 0",
  "partition_claims: [token_use, sub]",
  "required_token_use: service",
  "startup_fail_closed: true",
  "exhausted_or_unavailable_behavior: FAIL_CLOSED_NO_CACHED_PASS"
]) {
  assert.ok(writePolicy.includes(token), `ExternalAllocationWrite must declare ${token}`);
}
assert.doesNotMatch(inventoryText, /tạm dùng bucket hot/, "stale 'temporarily uses the hot bucket' comment must be gone");
const audienceEntry = extractRootCatalogEntry(inventoryText, "x-audience-catalog", allocationAudience);
assert.match(audienceEntry, /auth_class: SERVICE_BEARER/);
assert.match(audienceEntry, /token_use: service/);
assert.match(audienceEntry, /permission_scope: SERVICE/);

// X-Idempotency-Key: one definition, 1-200 characters, [A-Za-z0-9:_.-] (matches the provider and TB-08).
const keyParameter = extractComponentBlock(inventoryText, "parameters", "IdempotencyKey");
assert.match(keyParameter, /name: X-Idempotency-Key/);
assert.match(keyParameter, /in: header/);
assert.match(keyParameter, /required: true/);
assert.match(keyParameter, /minLength: 1\b/);
assert.match(keyParameter, /maxLength: 200\b/);
const keyPattern = keyParameter.match(/pattern: "([^"]+)"/)?.[1];
assert.equal(keyPattern, "^[A-Za-z0-9:_.-]+$", "X-Idempotency-Key pattern must be [A-Za-z0-9:_.-]");
const keyRegex = new RegExp(keyPattern);
for (const accepted of ["m3:rsv:123456:1", "a".repeat(200), "A_b-c.d:e", "5d65e4a9-b171-599d-ac58-c4308320bf1d"]) {
  assert.ok(keyRegex.test(accepted) && accepted.length <= 200, `key should be accepted: ${accepted.slice(0, 20)}`);
}
for (const rejected of ["", "has space", "slash/key", "dấu-tiếng-việt", "key\n"]) {
  assert.ok(!keyRegex.test(rejected), `key should be rejected: ${JSON.stringify(rejected)}`);
}
assert.equal(Number(keyParameter.match(/maxLength: (\d+)/)[1]), 200, "the 201st character is over the declared limit");

// ---------------------------------------------------------------------------------------------------------
// Payloads: examples + fixtures validate; tampered payloads do not.
// ---------------------------------------------------------------------------------------------------------
const reserveRequestFiles = ["examples/api/x03b/allocation-reserve.request.json", "contract-tests/x03b/fixtures/allocation-reserve.request.fixture.json"];
const reserveResponseFiles = ["examples/api/x03b/allocation-reserve.response.json", "contract-tests/x03b/fixtures/allocation-reserve.response.fixture.json"];
const releaseRequestFiles = ["examples/api/x03b/allocation-release.request.json", "contract-tests/x03b/fixtures/allocation-release.request.fixture.json"];
const releaseResponseFiles = ["examples/api/x03b/allocation-release.response.json", "contract-tests/x03b/fixtures/allocation-release.response.fixture.json"];

const reserveRequestSchema = "schemas/ops/x03b/external-allocation-reserve-request.schema.json";
const reserveResultSchema = "schemas/ops/x03b/external-allocation-reserve-result.schema.json";
const releaseRequestSchema = "schemas/ops/x03b/external-allocation-release-request.schema.json";
const releaseResultSchema = "schemas/ops/x03b/external-allocation-release-result.schema.json";
const releaseLineSchema = "schemas/ops/x03b/external-allocation-release-line.schema.json";

function expectInvalid(schemaRelative, mutate, sample, pattern, fragment = "") {
  const tampered = structuredClone(sample);
  mutate(tampered);
  assert.throws(() => validateAgainst(schemaRelative, tampered, fragment), pattern);
}

for (const relative of reserveRequestFiles) {
  const request = parseJson(relative);
  validateAgainst(reserveRequestSchema, request);
  expectInvalid(reserveRequestSchema, value => { value.channel = "web"; }, request, /not whitelisted/);
  expectInvalid(reserveRequestSchema, value => { value.boxes_per_carton = 10; }, request, /not whitelisted/);
  expectInvalid(reserveRequestSchema, value => { value.requested_quantity = 15; }, request, /expected string/);
  expectInvalid(reserveRequestSchema, value => { value.uom_code = "HỘP"; }, request, /enum/);
  expectInvalid(reserveRequestSchema, value => { value.source_object_type = "SHIPMENT_REFERENCE"; }, request, /enum/);
  expectInvalid(reserveRequestSchema, value => { value.source_object_id = "ORD-1"; }, request, /uuid/);
  expectInvalid(reserveRequestSchema, value => { delete value.warehouse_id; }, request, /warehouse_id required/);
}

for (const relative of reserveResponseFiles) {
  const response = parseJson(relative);
  validateEnvelope(response, reserveResultSchema);
  expectInvalid(reserveResultSchema, value => { value.partial_supported = true; }, response.data, /const/);
  expectInvalid(reserveResultSchema, value => { value.reservation_status = "RELEASED"; }, response.data, /enum/);
  expectInvalid(reserveResultSchema, value => { value.allocations = []; }, response.data, /minItems/);
  expectInvalid(reserveResultSchema, value => { value.allocations[0].lot_balance_id = "internal"; }, response.data, /not whitelisted/);
  expectInvalid(reserveResultSchema, value => { value.resolved_at = "2026-09-05T09:00:00+07:00"; }, response.data, /pattern/);
  // Every reserved line is on the allocation vocabulary, including the new terminal state.
  expectInvalid(reserveResultSchema, value => { value.allocations[0].status = "HELD"; }, response.data, /enum/);
  const issuedLine = structuredClone(response.data);
  issuedLine.allocations[0].status = "ISSUED";
  validateAgainst(reserveResultSchema, issuedLine);
}

const cartonOpeningRequest = parseJson(reserveRequestFiles[0]);
const cartonOpeningResponse = parseJson(reserveResponseFiles[0]).data;
assert.equal(cartonOpeningRequest.uom_code, "hộp");
assert.equal(cartonOpeningResponse.uom_code, cartonOpeningRequest.uom_code);
assert.equal(cartonOpeningResponse.reserved_quantity, cartonOpeningRequest.requested_quantity);
assert.deepEqual(cartonOpeningResponse.allocations.map(row => row.unit), ["hộp", "hộp"]);
assert.deepEqual(cartonOpeningResponse.allocations.map(row => row.allocated_quantity), ["8.000", "7.000"]);

for (const relative of releaseRequestFiles) {
  const request = parseJson(relative);
  validateAgainst(releaseRequestSchema, request);
  assert.deepEqual(Object.keys(request).sort(), ["source_object_id", "source_object_type"], "release body carries the source only");
  expectInvalid(releaseRequestSchema, value => { value.requested_quantity = "1.000"; }, request, /not whitelisted/);
  expectInvalid(releaseRequestSchema, value => { value.allocation_id = "14000000-0000-4000-8000-000000000001"; }, request, /not whitelisted/);
  expectInvalid(releaseRequestSchema, value => { delete value.source_object_type; }, request, /source_object_type required/);
  expectInvalid(releaseRequestSchema, value => { delete value.source_object_id; }, request, /source_object_id required/);
  expectInvalid(releaseRequestSchema, value => { value.source_object_type = "SHIPMENT_REFERENCE"; }, request, /enum/);
  expectInvalid(releaseRequestSchema, value => { value.source_object_id = "not-a-uuid"; }, request, /uuid/);
}

for (const relative of releaseResponseFiles) {
  const response = parseJson(relative);
  validateEnvelope(response, releaseResultSchema);
  assert.equal(response.data.release_status, "RELEASED");
  for (const line of response.data.allocations) {
    assert.equal(line.status, "RELEASED");
    assert.equal(line.source_object_id, response.data.source_object_id, "every released line belongs to the requested source");
    assert.ok(!Object.hasOwn(line, "expires_at"), "released lines carry released_at, not expires_at");
  }
  expectInvalid(releaseResultSchema, value => { value.release_status = "ALREADY_RELEASED"; }, response.data, /const/);
  expectInvalid(releaseResultSchema, value => { value.allocations = []; }, response.data, /minItems/);
  expectInvalid(releaseResultSchema, value => { delete value.resolved_at; }, response.data, /resolved_at required/);
  expectInvalid(releaseResultSchema, value => { value.resolved_at = "2026-10-20T09:00:00+07:00"; }, response.data, /pattern/);
  expectInvalid(releaseResultSchema, value => { value.allocations[0].status = "RESERVED"; }, response.data, /const/);
  expectInvalid(releaseResultSchema, value => { value.allocations[0].status = "ISSUED"; }, response.data, /const/);
  expectInvalid(releaseResultSchema, value => { delete value.allocations[0].released_at; }, response.data, /released_at required/);
  expectInvalid(releaseResultSchema, value => { value.allocations[0].released_at = "2026-10-20T09:00:00+07:00"; }, response.data, /pattern/);
  expectInvalid(releaseResultSchema, value => { value.allocations[0].expires_at = "2026-10-20T10:00:00Z"; }, response.data, /not whitelisted/);
  expectInvalid(releaseResultSchema, value => { value.allocations[0].released_by = "operator"; }, response.data, /not whitelisted/);
  expectInvalid(releaseResultSchema, value => { value.allocations[0].allocated_quantity = "8"; }, response.data, /pattern/);
  expectInvalid(releaseResultSchema, value => { value.allocations[0].allocated_quantity = "8.0000"; }, response.data, /pattern/);
  expectInvalid(releaseResultSchema, value => { value.allocations[0].warehouse_location_id = null; }, response.data, /expected string/);
  expectInvalid(releaseResultSchema, value => { value.allocations[0].item_type = "FINISHED_GOODS_UNIT"; }, response.data, /enum/);
  expectInvalid(releaseLineSchema, value => { delete value.lot_code; }, response.data.allocations[0], /lot_code required/);
}

// ---------------------------------------------------------------------------------------------------------
// Allocation status vocabulary: RESERVED -> CONFIRMED -> ISSUED, RESERVED|CONFIRMED -> RELEASED.
// ---------------------------------------------------------------------------------------------------------
const statusEnumText = read("enums/ops/inventory-allocation-status.yaml");
const enumValues = [...statusEnumText.matchAll(/^  - value: ([A-Z_]+)$/gm)].map(match => match[1]);
assert.deepEqual([...enumValues].sort(), [...allocationStatuses].sort(), "enum file must list the four allocation statuses");
for (const schemaRelative of [
  "schemas/ops/x03b/external-inventory-allocation.schema.json",
  "schemas/ops/x03b/external-allocation-reserve-line.schema.json"
]) {
  const status = parseJson(schemaRelative).properties.status;
  assert.deepEqual([...status.enum].sort(), [...allocationStatuses].sort(), `${schemaRelative} status enum must match inventory-allocation-status`);
}
assert.equal(parseJson(releaseLineSchema).properties.status.const, "RELEASED");

const allocationListSchema = "schemas/ops/x03b/external-inventory-allocation.schema.json";
const issuedList = parseJson("examples/api/x03b/inventory-allocations.issued.response.json");
assert.equal(issuedList.data[0].status, "ISSUED");
assert.deepEqual(Object.keys(issuedList.data[0]).filter(key => key.endsWith("_at")).sort(), ["confirmed_at", "requested_at"], "ISSUED adds no timestamp field");
issuedList.data.forEach(item => validateAgainst(allocationListSchema, item));
assert.equal(issuedList.meta.manifest_sha256, canonicalSha256({
  manifest_version: issuedList.meta.manifest_version,
  resource: "inventory.allocations",
  snapshot_id: issuedList.meta.snapshot_id,
  as_of: issuedList.meta.as_of,
  high_watermark: issuedList.meta.high_watermark,
  item_count: issuedList.meta.item_count,
  items: issuedList.data
}), "ISSUED allocation example manifest hash");
expectInvalid(allocationListSchema, value => { value.status = "SHIPPED"; }, issuedList.data[0], /enum/);
expectInvalid(allocationListSchema, value => { value.issued_at = "2026-10-20T09:00:00Z"; }, issuedList.data[0], /not whitelisted/);

function canonicalJson(value) {
  if (value === null || typeof value !== "object") return JSON.stringify(value);
  if (Array.isArray(value)) return `[${value.map(canonicalJson).join(",")}]`;
  return `{${Object.keys(value).sort().map(key => `${JSON.stringify(key)}:${canonicalJson(value[key])}`).join(",")}}`;
}
function canonicalSha256(value) {
  return createHash("sha256").update(canonicalJson(value), "utf8").digest("hex");
}

const stateMachine = read("state-machines/ops/allocation-state.md");
for (const row of [
  "| RESERVED | CONFIRMED |",
  "| CONFIRMED | ISSUED |",
  "| RESERVED | RELEASED |",
  "| CONFIRMED | RELEASED |",
  "| ISSUED | RELEASED |",
  "| ISSUED | CONFIRMED |"
]) {
  assert.ok(stateMachine.includes(row), `allocation state machine must contain ${row}`);
}
assert.match(stateMachine, /CONFIRMED[^\n]*never expires|never expires[^\n]*CONFIRMED/i, "CONFIRMED must be documented as never expiring");
assert.match(stateMachine, /expiry[^\n]*RELEASED|RELEASED[^\n]*expiry/i, "expiry must be documented as ending in RELEASED");

// ---------------------------------------------------------------------------------------------------------
// ALLOCATION_NOT_HELD lives in the release error vocabulary only (closed enums are per operation).
// ---------------------------------------------------------------------------------------------------------
const releaseErrorSchema = "schemas/ops/x03b/external-allocation-release-error.schema.json";
const releaseErrorEnum = parseJson(releaseErrorSchema).$defs.Error.properties.code.enum;
assert.deepEqual(
  [...releaseErrorEnum].sort(),
  ["ALLOCATION_CONFLICT", "ALLOCATION_NOT_HELD", "FORBIDDEN", "INTERNAL_ERROR", "INVALID_REQUEST", "NOT_FOUND", "RATE_LIMITED", "REQUEST_TIMEOUT", "SERVICE_UNAVAILABLE", "UNAUTHORIZED", "VALIDATION_FAILED"],
  "release error enum drift"
);
assert.ok(!parseJson("schemas/ops/x03b/external-allocation-reserve-error.schema.json").$defs.Error.properties.code.enum.includes("ALLOCATION_NOT_HELD"), "reserve never emits ALLOCATION_NOT_HELD");
assert.ok(!parseJson("schemas/ops/x03b/external-bulk-read-error.schema.json").properties.code.enum.includes("ALLOCATION_NOT_HELD"), "read routes never emit ALLOCATION_NOT_HELD");
assert.ok(!releaseErrorEnum.includes("INSUFFICIENT_STOCK"), "release never reports a shortage");
assert.match(read("error-codes/external-allocation-errors.yaml"), /code: ALLOCATION_NOT_HELD\n\s+httpStatus: 409/);

const releaseErrorCases = [
  { definition: "AllocationNotHeld", code: "ALLOCATION_NOT_HELD", status: 409 },
  { definition: "AllocationConflict", code: "ALLOCATION_CONFLICT", status: 409 },
  { definition: "NotFound", code: "NOT_FOUND", status: 404 },
  { definition: "ValidationFailed", code: "VALIDATION_FAILED", status: 422 },
  { definition: "RateLimited", code: "RATE_LIMITED", status: 429 },
  { definition: "Unauthorized", code: "UNAUTHORIZED", status: 401 },
  { definition: "Forbidden", code: "FORBIDDEN", status: 403 },
  { definition: "InvalidRequest", code: "INVALID_REQUEST", status: 400 },
  { definition: "InternalError", code: "INTERNAL_ERROR", status: 500 }
];
for (const expected of releaseErrorCases) {
  const envelope = {
    schemaVersion: "v1",
    correlation: { correlationId: `corr-release-${expected.status}` },
    error: { code: expected.code, message: "Safe external error.", httpStatus: expected.status, correlationId: `corr-release-${expected.status}` }
  };
  validateAgainst(releaseErrorSchema, envelope, `/$defs/${expected.definition}`);
  const wrongCode = structuredClone(envelope);
  wrongCode.error.code = expected.code === "FORBIDDEN" ? "UNAUTHORIZED" : "FORBIDDEN";
  assert.throws(() => validateAgainst(releaseErrorSchema, wrongCode, `/$defs/${expected.definition}`), /const|enum/);
  const wrongStatus = structuredClone(envelope);
  wrongStatus.error.httpStatus = expected.status === 403 ? 401 : 403;
  assert.throws(() => validateAgainst(releaseErrorSchema, wrongStatus, `/$defs/${expected.definition}`), /const/);
}
const detailEnvelope = {
  schemaVersion: "v1",
  correlation: { correlationId: "corr-release-detail" },
  error: {
    code: "VALIDATION_FAILED",
    message: "The request failed validation. See details for the offending fields.",
    httpStatus: 422,
    correlationId: "corr-release-detail",
    details: [{ field: "X-Idempotency-Key", reason: "IDEMPOTENCY_KEY_REUSED" }]
  }
};
validateAgainst(releaseErrorSchema, detailEnvelope, "/$defs/ValidationFailed");
const detailWithoutReason = structuredClone(detailEnvelope);
delete detailWithoutReason.error.details[0].reason;
assert.throws(() => validateAgainst(releaseErrorSchema, detailWithoutReason, "/$defs/ValidationFailed"), /reason required/);
const detailWithInternalKey = structuredClone(detailEnvelope);
detailWithInternalKey.error.details[0].stack = "internal";
assert.throws(() => validateAgainst(releaseErrorSchema, detailWithInternalKey, "/$defs/ValidationFailed"), /not whitelisted/);

for (const relative of [
  "examples/api/x03b/allocation-release.error-not-held.response.json",
  "contract-tests/x03b/fixtures/allocation-release.not-held.error.fixture.json"
]) {
  validateAgainst(releaseErrorSchema, parseJson(relative), "/$defs/AllocationNotHeld");
  assert.throws(() => validateAgainst(releaseErrorSchema, parseJson(relative), "/$defs/AllocationConflict"), /const/);
}
for (const relative of [
  "examples/api/x03b/allocation-release.error-conflict.response.json",
  "contract-tests/x03b/fixtures/allocation-release.conflict.error.fixture.json"
]) {
  validateAgainst(releaseErrorSchema, parseJson(relative), "/$defs/AllocationConflict");
  assert.throws(() => validateAgainst(releaseErrorSchema, parseJson(relative), "/$defs/AllocationNotHeld"), /const/);
}

// ---------------------------------------------------------------------------------------------------------
// Integration notes: M3 order identity (UUIDv5, published namespace constant) and the webhook transport spec.
// ---------------------------------------------------------------------------------------------------------
function uuidV5(namespace, name) {
  const hash = createHash("sha1")
    .update(Buffer.from(namespace.replaceAll("-", ""), "hex"))
    .update(Buffer.from(name, "utf8"))
    .digest();
  hash[6] = (hash[6] & 0x0f) | 0x50;
  hash[8] = (hash[8] & 0x3f) | 0x80;
  const hex = hash.subarray(0, 16).toString("hex");
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}
// RFC 4122 appendix B style check so the helper above cannot drift: uuid5(NAMESPACE_DNS, "python.org").
assert.equal(uuidV5("6ba7b810-9dad-11d1-80b4-00c04fd430c8", "python.org"), "886313e1-3b8a-5372-9b90-0c9aee199e5d");

const notes = read("docs/m3-allocation-integration-notes.md");
const namespace = notes.match(/ORDER_SOURCE_NAMESPACE_UUID = `([0-9a-f-]{36})`/)?.[1];
assert.ok(namespace, "integration notes must publish ORDER_SOURCE_NAMESPACE_UUID");
assert.match(namespace, /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/, "namespace constant must be a random (v4) UUID");
assert.match(notes, /not a secret/i, "namespace constant must be declared a published constant, not a secret");
const vectors = [...notes.matchAll(/^\| `(order(?:-item)?:[0-9]+)` \| `([0-9a-f-]{36})` \|$/gm)];
assert.ok(vectors.length >= 4, "integration notes must publish at least four UUIDv5 test vectors (two order, two order-item)");
assert.ok(vectors.filter(([, name]) => name.startsWith("order-item:")).length >= 2, "integration notes must publish the order-item vectors");
for (const [, name, expected] of vectors) {
  assert.equal(uuidV5(namespace, name), expected, `UUIDv5 vector for ${name}`);
}
assert.match(notes, /orderId[^\n]*decimal/i, "order id canonical text form must be stated");

const webhook = read("docs/webhook-transport.md");
for (const token of [
  "HMAC-SHA256",
  "X-Outbox-Event-Id",
  "X-Webhook-Timestamp",
  "X-Webhook-Key-Version",
  "X-Webhook-Signature",
  "v1=<hex>",
  "{timestamp}\\n{eventId}\\n",
  "300 seconds",
  "at-least-once",
  "dead-letter"
]) {
  assert.ok(webhook.includes(token), `webhook transport spec must mention ${token}`);
}
const webhookEventTypes = [...webhook.matchAll(/`(ops-core\.[a-z]+\.[a-z-]+\.v1)`/g)].map(match => match[1]);
assert.equal(new Set(webhookEventTypes).size, 14, "webhook transport spec lists exactly 14 routed event types");
for (const eventType of new Set(webhookEventTypes)) {
  const [, group, name] = eventType.match(/^ops-core\.([a-z]+)\.([a-z-]+)\.v1$/);
  const eventFile = `events/ops-core/${group}/${name}.v1.json`;
  assert.ok(exists(eventFile), `${eventType} must have a published event schema at ${eventFile}`);
  assert.equal(parseJson(eventFile).properties.eventType.const, eventType, `${eventFile} eventType drift`);
}
assert.ok(!webhookEventTypes.includes("ops-core.product.product-suspended.v1"), "product-suspended is not routed externally");
assert.match(read("asyncapi/README.md"), /webhook-transport\.md/, "asyncapi README must point to the transport spec");

// ---------------------------------------------------------------------------------------------------------
// Governance records: CHANGELOG and compatibility matrix state the intentional exception.
// ---------------------------------------------------------------------------------------------------------
const changelog = read("CHANGELOG.md");
const unreleased = changelog.slice(changelog.indexOf("## Unreleased"));
for (const token of ["releaseInventoryAllocationV1", "ISSUED", "ALLOCATION_NOT_HELD", "additive, coordinated", "ExternalAllocationWrite", "X-Idempotency-Key", "UUIDv5"]) {
  assert.ok(unreleased.includes(token), `CHANGELOG Unreleased must mention ${token}`);
}
// SEC-14: the quota refusals and the hold window are documented with their stable reasons.
const inventoryOpenApiText = read(inventoryFile);
for (const reason of ["HOLD_LIMIT_REACHED", "HOLD_SHARE_LIMIT_REACHED", "REQUESTED_QUANTITY_LIMIT_EXCEEDED", "EXPIRES_AT_LIMIT_EXCEEDED", "SOURCE_OBJECT_ID_REQUIRED"]) {
  assert.ok(inventoryOpenApiText.includes(reason), `inventory openapi must document ${reason}`);
  assert.ok(unreleased.includes(reason), `CHANGELOG Unreleased must mention ${reason}`);
}
// M12-QT-005 (4) / D-m12-076 (16/11/2026), as built in ops-core main (ExternalAllocationHoldLimits, ExternalAllocationHoldLimitPolicy.
// CheckRequest, ReserveExternalInventoryAllocationHandler.AnswerRepeatCallAsync, ExternalAllocationReservationExpired): the maximum hold
// window of each call is 26 hours by default and never more than 48 hours, counted from the receipt of that call, an extension
// included; a repeat call with a new key and a later expires_at extends the hold and never shortens it (extensions are not counted;
// their total is capped since QT-CHUNG-016, below); a hold already past its expires_at is never extended or revived (409 without details); once released, a new reserve
// is a new hold with a new requested_at.
// QT-CHUNG-016 (system owner, 16/11/2026), as built in ops-core 13f4ecdd9 (ExternalAllocationHoldLimits.MaximumTotalHoldMinutes,
// ReserveExternalInventoryAllocationHandler.ExtendReservedHoldsAsync): the TOTAL hold time is capped. An extension never moves
// expires_at past requested_at of the hold (provider time of the call that created it) plus the maximum total hold (configuration,
// 2880 minutes = 48 hours by default, between the hold window and 48 hours); a later value is cut to that moment and the answer stays
// 200 ALREADY_RESERVED with the cut expires_at. Extensions are not counted, so the contract says "limited in total, not in number"
// and never again "no limit on the number of extensions" (which read as an unlimited hold; it replaced D-lead-051 "no total ceiling").
// D-m12-168 (02/12/2026): the total's default goes from 2880 minutes (48 hours) to 10080 minutes (7 days), set by provider configuration
// with a hard ceiling of 43200 minutes (30 days, max_total_hold_config_ceiling_minutes); the per-call window does not change, the cut
// does not change. The dedicated cap-release event carries the reason for M3-owned allocations.
// D-m12-202 (08/12/2026, WP-HD48), as built in ops-core 3a789be6e (rule V5): the window default goes to 1440 minutes (24 hours), the total
// default to 2880 minutes (48 hours), and the total counts from the source's FIRST hold (released holds included): a new hold for a
// source held before is cut there, and once it has passed the reserve is 409 ALLOCATION_CONFLICT with TOTAL_HOLD_CAP_REACHED.
const unlimitedExtension = /no limit on the number of extensions|no total ceiling|extended without limit|any number of extensions/;
// The total counts from the source's first hold, never from the receipt of the extension call and never as requested_at plus the per-call window.
const wrongTotalAnchor = /plus the maximum hold window|plus that window|extension_total_ceiling|48 hours after the extension|after its last extension|from the (?:last )?extension/;
const totalHoldRule = /source's first hold(?: \([^)]*\))? plus the (?:provider's )?maximum total hold/;
// D-m12-202: no text may still give 26 hours (1560) or 7 days (10080) as the current default of the window or of the total, nor
// anchor the total on the current hold's own requested_at, nor call a reserve after a release a first reserve again.
const staleDefault = /26 hours by default|7 days(?: \(10080 minutes\))? by default|current default is (?:10080|1560)|_minutes: (?:10080|1560)\b|(?:hold's|line's|its) `?requested_at`? plus the|first reserve again/;
{
  const expiresAtDescription = parseJson(reserveRequestSchema).properties.expires_at.description.replace(/\s+/g, " ");
  assert.match(expiresAtDescription, /\(provider configuration, 24 hours by default, never more than 48 hours\)/, "expires_at must state the default maximum hold window and its ceiling");
  assert.doesNotMatch(expiresAtDescription, /at most 24 hours after it/, "expires_at must no longer present 24 hours as the working limit");
  // D-m12-202 made 24 hours the default window again; it must never read as the ceiling (48 hours).
  assert.doesNotMatch(expiresAtDescription, /24-hour|never more than 24 hours|24 hours (?:ceiling|at most)|60 minutes by default/, "expires_at must no longer state the 24-hour ceiling or the 60-minute default");
  for (const sentence of [
    /A repeat call for the same source and the same scope \(SKU, warehouse, unit, quantity\) with a new X-Idempotency-Key and a later expires_at extends the hold: its RESERVED lines move to the new expires_at and the 200 ALREADY_RESERVED answer carries it\./,
    /An earlier or equal expires_at, or none, changes nothing: a hold is never shortened\./,
    /Extensions are limited in total, not in number: an extension never moves expires_at past the source's first hold \(when the provider received the call that created the first hold of the same source_object_type and source_object_id, released holds included\) plus the provider's maximum total hold \(48 hours \(2880 minutes\) by default, set by provider configuration, never more than 30 days \(43200 minutes\) and never less than the maximum hold window\)\./,
    /A later expires_at that passes the window check is cut to that moment: the answer is still 200 ALREADY_RESERVED and its lines carry the cut expires_at, so read allocations\[\]\.expires_at of the answer and never assume the value sent\./,
    /A hold already at that moment is not moved, and the provider's expiry worker releases it there like any expired hold\./,
    /The total hold time was capped by QT-CHUNG-016 on 2026-11-16; D-m12-168 set its hard ceiling on 2026-12-02 and D-m12-202 its current default on 2026-12-08\./,
    /Each call, an extension included, is held to the maximum hold window counted from its own receipt; a later expires_at is rejected with 422 VALIDATION_FAILED \(details\[\]\.reason EXPIRES_AT_LIMIT_EXCEEDED\) and the hold stays as it was\./,
    /The original X-Idempotency-Key replays the original answer, original expires_at included\./,
    /A hold already past its expires_at is never extended or revived: until the provider's expiry worker releases it, a repeat call with a new X-Idempotency-Key is 409 ALLOCATION_CONFLICT without details\./,
    /Once it is released, a reserve for the same source with a new X-Idempotency-Key places, when it holds, a new hold with a new requested_at, but the total still counts from the source's first hold: its expires_at is cut to that moment, and once that moment has passed nothing is held \(409 ALLOCATION_CONFLICT, details\[\]\.reason TOTAL_HOLD_CAP_REACHED\)\./,
    /Omission defaults the hold to 30 minutes after the request is received\./
  ]) {
    assert.match(expiresAtDescription, sentence, `expires_at must say: ${sentence.source}`);
  }
  assert.doesNotMatch(expiresAtDescription, unlimitedExtension, "expires_at: the total hold time is capped (QT-CHUNG-016), never unlimited");
  assert.doesNotMatch(expiresAtDescription, wrongTotalAnchor, "expires_at: the total counts from requested_at, not from the call or the window (QT-CHUNG-016)");
}
const matrix = read("compatibility/consumer-compatibility-matrix.md");
assert.match(matrix, /reserveInventoryAllocationV1/);
assert.match(matrix, /releaseInventoryAllocationV1/);
assert.match(read("compatibility/api-version-matrix.md"), /releaseInventoryAllocationV1/);

// ---------------------------------------------------------------------------------------------------------
// Availability consumer mirror: the business-platform request is the provider's closed request, field for field.
// ---------------------------------------------------------------------------------------------------------
function availabilityRequestShape(file) {
  const block = extractComponentBlock(read(file), "schemas", "AvailabilityCheckRequest");
  assert.match(block, /^      additionalProperties: false$/m, `${file} request must be closed`);
  const properties = block.slice(block.indexOf("      properties:\n"));
  return {
    names: [...properties.matchAll(/^        ([a-z_]+):/gm)].map(match => match[1]).sort(),
    uomEnum: properties.match(/enum: (\[[^\]]+\])/)?.[1],
    required: block.match(/^      required: (\[[^\]]*\])$/m)?.[1]
  };
}
const providerRequest = availabilityRequestShape("openapi/ops-core/availability-sellable.v1.yaml");
const consumerRequest = availabilityRequestShape("openapi/business-platform/availability-consumer.v1.yaml");
assert.deepEqual(consumerRequest, providerRequest, "availability-consumer request must mirror the provider request");
function availabilityResponses(file) {
  const block = extractMethodBlock(extractPathBlock(read(file), "/v1/availability/check"), "post");
  return {
    codes: [...block.matchAll(/^        "(\d{3})":/gm)].map(match => match[1]),
    // The 200 body is envelope + data; the data schema is the last $ref of the response.
    okSchema: [...extractInlineResponse(block, "200").matchAll(/\$ref: "(?:\.\.\/)+(schemas\/[^"]*\.schema\.json)"/g)].at(-1)?.[1]
  };
}
const providerResponses = availabilityResponses("openapi/ops-core/availability-sellable.v1.yaml");
const consumerResponses = availabilityResponses("openapi/business-platform/availability-consumer.v1.yaml");
assert.equal(providerResponses.okSchema, "schemas/ops/sellable-status.schema.json", "provider 200 schema");
assert.deepEqual(consumerResponses, providerResponses, "availability-consumer responses (status set and 200 schema) must mirror the provider");
assert.ok(consumerResponses.codes.includes("429"), "availability-consumer declares 429");
for (const removed of ["channel_context_id", "customer_id"]) {
  assert.ok(!consumerRequest.names.includes(removed), `${removed} is not a provider field`);
}
const availabilityExample = parseJson("examples/api/availability-check.request.json");
for (const key of Object.keys(availabilityExample)) assert.ok(providerRequest.names.includes(key), `availability example field ${key} is not a provider field`);
assert.ok(Object.hasOwn(availabilityExample, "sku_id"), "sku_id is required");
assert.match(availabilityExample.sku_id, /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/, "sku_id is a UUID");
assert.ok(["hộp", "thùng", "lọ", "hũ"].includes(availabilityExample.uom_code), "uom_code is one of the four unit codes");
assert.equal(availabilityExample.requested_quantity.unit, availabilityExample.uom_code, "unit must equal uom_code when both are sent");
assert.equal(typeof availabilityExample.requested_quantity.value, "string", "quantity value is a decimal string");
assert.ok(!Object.hasOwn(availabilityExample, "data") && !Object.hasOwn(availabilityExample, "schemaVersion"), "request body is bare, not enveloped");

// ---------------------------------------------------------------------------------------------------------
// Semantics that live in prose: pin them so a later edit cannot silently reverse them.
// ---------------------------------------------------------------------------------------------------------
const collapse = text => text.replace(/\s+/g, " ");
const reserveBlock = extractMethodBlock(extractPathBlock(inventoryText, "/v1/inventory/allocations"), "post");
const releaseBlock = extractMethodBlock(extractPathBlock(inventoryText, "/v1/inventory/allocations/release"), "post");

// D-m12-151 / WP-NKB: reserve and read share carton eligibility while the public hold still uses the exact requested UOM.
assert.match(collapse(reserveBlock), /For hộp \(D-m12-151\), use eligible loose boxes first.*opens only the whole eligible cartons needed in allocation order/);
assert.match(collapse(reserveBlock), /authoritative packaging records.*the immutable boxes-per-carton factor applicable to the stock/);
assert.match(collapse(reserveBlock), /Opening and holding commit together and roll back together/);
assert.match(collapse(reserveBlock), /Other UOMs reserve only stock in that exact unit/);
assert.ok(reserveBlock.includes(`externalValue: ../../${reserveRequestFiles[0]}`), "box reserve request example");
assert.ok(extractInlineResponse(reserveBlock, "201").includes(`externalValue: ../../${reserveResponseFiles[0]}`), "box hold response example");
assert.match(collapse(releaseBlock), /For a box hold filled from opened cartons, the released quantity becomes available in boxes/);
for (const availabilityFile of ["openapi/ops-core/availability-sellable.v1.yaml", "openapi/business-platform/availability-consumer.v1.yaml"]) {
  assert.match(collapse(read(availabilityFile)), /whole cartons eligible to open under the reserve rules.*immutable/, availabilityFile);
}
assert.match(collapse(extractPathBlock(inventoryText, "/v1/inventory/stock-balances")), /units recorded on each stock row/, "stock snapshot preserves recorded UOM");

const reserve409 = collapse(extractInlineResponse(reserveBlock, "409"));
assert.match(reserve409, /INSUFFICIENT_STOCK is one code for five causes/);
assert.match(reserve409, /different warehouse, unit or quantity/);
assert.match(reserve409, /held by another service principal/);
assert.match(reserve409, /ALLOCATION_CONFLICT means the hold recorded for this idempotency key is no longer held \(it expired, or the warehouse or the consumer's own releaseInventoryAllocationV1 released it/);
assert.match(reserve409, /or the source was already ISSUED by the warehouse for an allocation of this same principal/);
assert.match(reserve409, /held by another service principal \(in any state, including ISSUED; the holder is not disclosed\)/);
assert.match(reserve409, /An ISSUED allocation created by another principal is not visible to the caller and is answered INSUFFICIENT_STOCK, never ALLOCATION_CONFLICT/);
assert.doesNotMatch(collapse(reserveBlock), /A source the warehouse already issued is answered/, "ISSUED => ALLOCATION_CONFLICT only holds for the caller's own allocation");
assert.match(collapse(reserveBlock), /whatever the state of that hold, ISSUED included/);
assert.match(collapse(reserveBlock), /A source whose allocation of this same principal the warehouse already issued is answered 409 ALLOCATION_CONFLICT whatever the key/);
assert.doesNotMatch(reserve409, /ALLOCATION_CONFLICT when the same source/, "a different scope is INSUFFICIENT_STOCK, never ALLOCATION_CONFLICT");

const release409 = collapse(extractInlineResponse(releaseBlock, "409"));
assert.doesNotMatch(release409, /still running|in progress/, "an in-flight call is a 429, not a 409");
assert.match(release409, /changed while the release was being processed; the code is the same for both/);

for (const [name, block] of [["reserve", reserveBlock], ["release", releaseBlock]]) {
  assert.match(collapse(block), /still running is 429 with Retry-After: 1/, `${name}: an in-flight call with the same key is 429`);
  assert.match(collapse(block), /another principal gets 403/, `${name}: a key belongs to its first principal`);
  assert.match(collapse(extractInlineResponse(block, "403")), /first used by another service principal/, `${name}: 403 cause`);
}
assert.match(collapse(reserveBlock), /idempotency scope of this operation is the source: a key sent for a different source is a new command/);
assert.match(collapse(reserveBlock), /includes expires_at, so a retry must resend the original expires_at unchanged/);
// M12-QT-005 (4) / D-m12-076 / D-m12-077: a repeat call with a later expires_at extends the hold, never shortens it; QT-CHUNG-016 caps the total.
assert.doesNotMatch(collapse(reserveBlock), /never extends the hold|keep their original expires_at/, "a repeat call with a later expires_at extends the hold (D-m12-076)");
for (const sentence of [
  /ALREADY_RESERVED when the existing hold is this principal's own: it creates nothing\. When that call carries an expires_at later than the current expiry of the hold's RESERVED lines, it extends them to it and the answer carries the new expires_at; an earlier or equal expires_at, or none, changes nothing, so a hold is never shortened\./,
  /Extensions are limited in total, not in number: each call, an extension included, is held to the maximum hold window counted from its own receipt, otherwise 422 VALIDATION_FAILED with details\[\]\.reason EXPIRES_AT_LIMIT_EXCEEDED and the hold stays as it was\./,
  /An extension never moves expires_at past the source's first hold \(the requested_at of the first hold of the same source_object_type and source_object_id, released holds included\) plus the provider's maximum total hold \(48 hours \(2880 minutes\) by default, set by provider configuration, never more than 30 days \(43200 minutes\)\): a later expires_at is cut to that moment and the 200 ALREADY_RESERVED answer carries the cut expires_at, so the consumer reads allocations\[\]\.expires_at of the answer; a hold already at that moment is not moved, and the expiry worker releases it there \(QT-CHUNG-016, D-m12-202\)\./,
  /That release records the total-hold-cap reason separately from ordinary per-call expiry\. REST continues to report RELEASED\. The M3-only event ops-core\.inventory\.allocation-total-hold-cap-released\.v1 carries the reason once the cap expiry release actually commits\./,
  /A replay of the original key still returns the original answer, original expires_at included\./,
  /A hold already past its expires_at that the provider's expiry worker has not released yet is never extended or revived: the repeat call is 409 ALLOCATION_CONFLICT without details\./,
  /Once the worker released it, a reserve for the same source with a new key places, when it holds, a new hold with a new requested_at, but the total still counts from the source's first hold: the new expires_at is cut to that moment, and once it has passed nothing is held and the answer is 409 ALLOCATION_CONFLICT with details\[\]\.reason TOTAL_HOLD_CAP_REACHED\./,
  /expires on its own \(default 30 minutes; at most the provider's maximum hold window, 24 hours by default and never more than 48 hours; expires_at is a request field; it never passes the source's first hold plus the maximum total hold, 48 hours by default\)/
]) {
  assert.match(collapse(reserveBlock), sentence, `reserve description must say: ${sentence.source}`);
}
assert.doesNotMatch(collapse(reserveBlock), /at most 24 hours/, "the 24-hour contract ceiling is gone");
assert.doesNotMatch(collapse(reserveBlock), unlimitedExtension, "reserve: the total hold time is capped (QT-CHUNG-016)");
assert.doesNotMatch(collapse(reserveBlock), wrongTotalAnchor, "reserve: the total counts from requested_at (QT-CHUNG-016)");
assert.match(
  collapse(extractInlineResponse(reserveBlock, "200")),
  /An equivalent hold of this service principal already existed; nothing was created\. When the request's expires_at was later than the hold's, its RESERVED lines now expire at that time, or at the source's first hold plus the maximum total hold \(48 hours by default\) when that comes first; a hold is never shortened\./,
  "200 ALREADY_RESERVED says it may carry an extended expiry, cut at the total hold time (QT-CHUNG-016)"
);
assert.match(
  reserve409,
  /ALLOCATION_CONFLICT is also the answer, without details, to a repeat call with a new key for the same source and scope whose hold of this principal has passed its expires_at but has not been released yet by the provider's expiry worker: an expired hold is never extended or revived\. Wait about a minute .* and reserve again with a new key; when it holds, that call places a new hold with a new requested_at, cut at the source's first hold plus the maximum total hold\./,
  "409 covers the expired hold that the worker has not released yet"
);
// D-m12-202 / WP-HD48: the 409 of a source past its total hold time names its stable token and forbids a retry with any key.
assert.match(
  reserve409,
  /ALLOCATION_CONFLICT with one details item, field source_object_id and reason TOTAL_HOLD_CAP_REACHED, means the source has used up the maximum total hold counted from its first hold \(released holds included\): nothing is held, and it is not a shortage\. Do not reserve the source again with any key: handle the order line like an expired hold\. A provider build that does not send this token yet answers the same case without details\./,
  "409 covers the source past its total hold time"
);
assert.match(
  collapse(extractInlineResponse(reserveBlock, "422")),
  /expires_at later than the maximum hold window counted from the call \(details\[\]\.reason EXPIRES_AT_LIMIT_EXCEEDED; on a repeat call an existing hold stays as it was\)/,
  "422: the window counts from each call, an existing hold is untouched"
);
assert.match(collapse(extractInlineResponse(reserveBlock, "422")), /already used for the same source with a different request body/);
assert.match(collapse(releaseBlock), /scope of this operation is the key alone, not the source: a key reused for a different source is 422/);
assert.match(collapse(extractInlineResponse(releaseBlock, "422")), /reused for a different source/);
assert.match(collapse(keyParameter), /for reserve the scope is the source/);
assert.match(collapse(keyParameter), /for release the scope is the key alone/);

for (const component of ["AllocationReserveRateLimited", "AllocationReleaseRateLimited"]) {
  const block = extractComponentBlock(inventoryText, "responses", component);
  assert.match(block, /Retry-After: \{ required: true, schema: \{ type: integer, minimum: 1 \} \}/);
  for (const header of ["X-RateLimit-Limit", "X-RateLimit-Remaining", "X-RateLimit-Reset"]) {
    assert.match(block, new RegExp(`${header}: \\{ required: false`), `${component} ${header} is optional`);
  }
  assert.match(collapse(block), /same X-Idempotency-Key is still running \(Retry-After: 1\)/, `${component} covers the in-flight case`);
}

const listDescription = collapse(extractMethodBlock(extractPathBlock(inventoryText, "/v1/inventory/allocations"), "get"));
assert.match(listDescription, /lists only allocations created by the calling service principal/);
assert.match(listDescription, /compare quantities as decimals, never as strings/);
assert.match(parseJson(allocationListSchema).description, /created by the calling service principal/);
assert.match(parseJson(allocationListSchema).properties.allocated_quantity.description, /Compare as decimals/);
assert.match(parseJson("schemas/ops/x03b/external-allocation-reserve-line.schema.json").properties.status.description, /not emitted on this route/);
const releaseErrorComment = parseJson(releaseErrorSchema)["$comment"];
assert.match(releaseErrorComment, /429 with Retry-After: 1, not 409/);
assert.match(releaseErrorComment, /details exist on a 422 VALIDATION_FAILED only, never on 409 ALLOCATION_CONFLICT, 409 ALLOCATION_NOT_HELD/);
assert.doesNotMatch(releaseErrorComment, /still in progress/);

const errorCatalog = read("error-codes/external-allocation-errors.yaml");
assert.match(errorCatalog, /One code for five causes/);
assert.match(errorCatalog, /an ISSUED allocation of another principal is INSUFFICIENT_STOCK, never this code/);
assert.match(errorCatalog, /held by another service principal in any state \(ISSUED included/);
assert.match(errorCatalog, /released by the warehouse or by the consumer's own releaseInventoryAllocationV1/);
assert.doesNotMatch(errorCatalog, /still in progress/);
assert.match(statusEnumText, /The real gate is on the consumer side/);
assert.doesNotMatch(statusEnumText, /before the provider emits ISSUED/, "the contract cannot promise the provider will hold ISSUED back");
assert.match(collapse(notes), /five causes: short stock/);
assert.match(collapse(notes), /for an allocation of your own principal/);
assert.match(collapse(notes), /source held by another principal \(any state, `ISSUED` included/);
assert.match(collapse(notes), /compare quantities as decimals/);
assert.match(collapse(notes), /\| either \| `429` `RATE_LIMITED` \| [^|]*or a call with the same key is still running/);
assert.doesNotMatch(collapse(notes), /allocation changed mid-call, or the first attempt/);

// Temporary contention (PERSIST-01, provider commit d55ff75a0): 429 RATE_LIMITED + Retry-After 1, never a 409.
const contentionMessage = "The request could not be completed because of concurrent activity. Retry later with the same X-Idempotency-Key.";
for (const component of ["AllocationReserveRateLimited", "AllocationReleaseRateLimited"]) {
  const text = collapse(extractComponentBlock(inventoryText, "responses", component));
  assert.match(text, /three causes that share one code, one status and one way to handle them/, `${component}: three causes`);
  assert.ok(text.includes(`message "${contentionMessage}"`), `${component}: contention message`);
  assert.match(text, /temporary contention/i, `${component}: contention cause`);
  assert.match(text, /\(6 attempts, a few hundred milliseconds in total\) ran out, Retry-After: 1/, `${component}: retry budget and Retry-After`);
  assert.match(text, /no details/, `${component}: no details`);
  assert.match(text, /(?:is not out of stock and changes|releases nothing and changes) no state, so the key stays reusable/, `${component}: not out of stock, key reusable`);
  assert.match(text, /repeat the call with the same key and the same body; never send a new key for the same intent/, `${component}: same key and body`);
  assert.match(text, /Only the message text tells the causes apart, and it is not contractual/, `${component}: message not contractual`);
}
assert.match(collapse(reserveBlock), /A 429 is also the answer when the provider's own database transaction kept being rejected because of concurrent activity .* the key stays reusable, so wait Retry-After and repeat with the same key and the same body/);
assert.match(reserve409, /Temporary contention is never reported as INSUFFICIENT_STOCK or ALLOCATION_CONFLICT; it is 429 RATE_LIMITED/);
assert.match(collapse(releaseBlock), /A 429 is also the answer when the provider's own database transaction kept being rejected because of concurrent activity and its internal retries ran out \(temporary contention\): nothing was released, the key stays reusable/);
assert.match(release409, /Temporary contention that outlasts the provider's own retries is 429 RATE_LIMITED, not this 409/);
assert.match(releaseErrorComment, /and so is temporary contention that outlasts the provider's own retries \(same code RATE_LIMITED, a different message, retry with the same key and body\)/);
assert.ok(errorCatalog.includes(contentionMessage), "error catalog carries the contention message");
assert.match(errorCatalog, /Temporary contention is never reported with this code, it is RATE_LIMITED \(429\)/);
assert.match(errorCatalog, /Temporary contention that outlasts the provider retries is RATE_LIMITED \(429\), never this code/);
assert.match(errorCatalog, /both handled the same way, wait and repeat with the same key and body, never as out of stock/);
assert.match(notes, /### Retrying a 429/);
assert.ok(notes.includes(`message "${contentionMessage}" and no \`details\``), "notes carry the contention message");
for (const rule of [
  "Never show a customer an out-of-stock message for a `429`",
  "send the same call with the same `X-Idempotency-Key` and the same body (`expires_at` included)",
  "Retry up to about 5 times in total",
  "treat the outcome as UNKNOWN: neither held nor refused",
  "Do not report out of stock, do not mint a new key"
]) {
  assert.ok(notes.includes(rule), `notes retry guidance must say: ${rule}`);
}
assert.match(collapse(notes), /treats every `429` on these two commands as retry-with-the-same-key-and-body, never as out of stock/);
assert.match(collapse(notes), /or temporary contention on the same source or stock that outlasted the provider's own retries/);
assert.match(unreleased, /\(e\) Temporary contention is `429`, not `409`\*\* \(provider commit `d55ff75a0`, local, not pushed\)/);
assert.ok(unreleased.includes(`the message "${contentionMessage}" and no \`details\``), "CHANGELOG carries the contention message");
assert.match(unreleased, /6 attempts \(about 375 ms of sleeping at most\)/);
assert.match(unreleased, /Until this change the same situation was answered `409 INSUFFICIENT_STOCK` \(reserve\) or `409 ALLOCATION_CONFLICT` \(release\)/);
assert.match(unreleased, /so those two `409` answers now never mean contention/);
assert.match(unreleased, /Internal and admin endpoints keep `409 CONCURRENCY_CONFLICT`/);

assert.match(unreleased, /#### Provider behavior coming with ops-core WP07b phase A \(NOT live yet\)/);
for (const marker of ["(a) A hold of another principal", "(b) `GET /v1/inventory/allocations` lists only", "(c) A call whose first attempt", "(d) Reserve: the same key reused with a different body"]) {
  assert.ok(unreleased.includes(marker), `CHANGELOG must record the coming provider change: ${marker}`);
}
assert.doesNotMatch(unreleased, /A key accepted before is still accepted/);
assert.match(unreleased, /an `ISSUED` allocation of another principal is answered `409 INSUFFICIENT_STOCK`/);
assert.match(unreleased, /not `ALLOCATION_CONFLICT` \(that code is kept for an `ISSUED` allocation of the calling principal itself\)/);
assert.match(stateMachine, /an issued allocation of another principal is answered `409 INSUFFICIENT_STOCK`/);
assert.match(parseJson("schemas/ops/x03b/external-allocation-reserve-line.schema.json").properties.status.description, /an issued allocation of another principal, 409 INSUFFICIENT_STOCK/);
assert.doesNotMatch(unreleased, /does not emit `ISSUED` or enable the release route/);

// ---------------------------------------------------------------------------------------------------------
// NM3-32b point 5: closed table of details[].reason. Which errors carry details, with which stable tokens; every
// other 422 reason is free text. Provider evidence: ExternalAllocationCommandV1Endpoints.MapError and
// ExternalAllocationReleaseV1Endpoint.MapError (details forwarded only on the 409 quota refusal and on 422).
// ---------------------------------------------------------------------------------------------------------
const reserveErrorSchema = "schemas/ops/x03b/external-allocation-reserve-error.schema.json";
const stableReasons = {
  reserve: [
    { httpStatus: 409, code: "ALLOCATION_CONFLICT", field: null, reason: "HOLD_LIMIT_REACHED" },
    { httpStatus: 409, code: "ALLOCATION_CONFLICT", field: "requested_quantity", reason: "HOLD_SHARE_LIMIT_REACHED" },
    // D-m12-202 / WP-HD48: the source used up its total hold counted from its first hold, released holds included.
    { httpStatus: 409, code: "ALLOCATION_CONFLICT", field: "source_object_id", reason: "TOTAL_HOLD_CAP_REACHED" },
    { httpStatus: 422, code: "VALIDATION_FAILED", field: "requested_quantity", reason: "REQUESTED_QUANTITY_LIMIT_EXCEEDED" },
    { httpStatus: 422, code: "VALIDATION_FAILED", field: "expires_at", reason: "EXPIRES_AT_LIMIT_EXCEEDED" },
    { httpStatus: 422, code: "VALIDATION_FAILED", field: "X-Idempotency-Key", reason: "IDEMPOTENCY_KEY_REUSED" }
  ],
  release: [
    { httpStatus: 422, code: "VALIDATION_FAILED", field: "X-Idempotency-Key", reason: "IDEMPOTENCY_KEY_REUSED" }
  ]
};
const freeTextFields = {
  reserve: ["X-Idempotency-Key", "source_object_type", "sku_id", "warehouse_id", "source_object_id", "source_object_no", "uom_code", "requested_quantity", "expires_at"],
  release: ["X-Idempotency-Key", "source_object_type", "source_object_id"]
};
const detailRules = {
  reserve: { schema: reserveErrorSchema, withoutDetails: ["InvalidRequest", "Unauthorized", "Forbidden", "NotFound", "InsufficientStock", "RateLimited", "InternalError"] },
  release: { schema: releaseErrorSchema, withoutDetails: ["InvalidRequest", "Unauthorized", "Forbidden", "NotFound", "RequestTimeout", "AllocationConflict", "AllocationNotHeld", "RateLimited", "InternalError", "ServiceUnavailable"] }
};
const envelopeOf = (code, httpStatus, details) => ({
  schemaVersion: "v1",
  correlation: { correlationId: "corr-details" },
  error: { code, message: "Safe external error.", httpStatus, correlationId: "corr-details", ...(details ? { details } : {}) }
});
const defNameOfCode = { INVALID_REQUEST: "InvalidRequest", UNAUTHORIZED: "Unauthorized", FORBIDDEN: "Forbidden", NOT_FOUND: "NotFound", INSUFFICIENT_STOCK: "InsufficientStock", ALLOCATION_CONFLICT: "AllocationConflict", ALLOCATION_NOT_HELD: "AllocationNotHeld", VALIDATION_FAILED: "ValidationFailed", RATE_LIMITED: "RateLimited", INTERNAL_ERROR: "InternalError", REQUEST_TIMEOUT: "RequestTimeout", SERVICE_UNAVAILABLE: "ServiceUnavailable" };
const statusOfCode = { INVALID_REQUEST: 400, UNAUTHORIZED: 401, FORBIDDEN: 403, NOT_FOUND: 404, INSUFFICIENT_STOCK: 409, ALLOCATION_CONFLICT: 409, ALLOCATION_NOT_HELD: 409, VALIDATION_FAILED: 422, RATE_LIMITED: 429, INTERNAL_ERROR: 500, REQUEST_TIMEOUT: 408, SERVICE_UNAVAILABLE: 503 };

for (const [which, rule] of Object.entries(detailRules)) {
  const schema = parseJson(rule.schema);
  // Typed details: a closed item shape instead of a free object.
  assert.equal(schema.$defs.Error.properties.details.items.$ref, "#/$defs/Detail", `${which}: details items are the Detail definition`);
  assert.equal(schema.$defs.Error.properties.details.minItems, 1, `${which}: details is never an empty array`);
  assert.equal(schema.$defs.Detail.additionalProperties, false, `${which}: Detail is closed`);
  assert.deepEqual(schema.$defs.Detail.required, ["reason"], `${which}: Detail requires reason`);
  assert.deepEqual(Object.keys(schema.$defs.Detail.properties).sort(), ["field", "reason"], `${which}: Detail has field and reason only`);
  // The published closed table equals the one in this test.
  assert.deepEqual(schema["x-detail-reasons"].stable, stableReasons[which], `${which}: x-detail-reasons.stable drift`);
  assert.ok(schema["x-detail-reasons"].other_reasons_are_free_text === true, `${which}: other 422 reasons are declared free text`);
  // Provider evidence: the handlers' Validation(...) calls and ExternalAllocationReserveCommandValidator (source_object_no, runs before idempotency).
  assert.deepEqual(schema["x-detail-reasons"].free_text_fields, freeTextFields[which], `${which}: x-detail-reasons.free_text_fields drift`);
  // Codes that never carry details reject them.
  for (const definition of rule.withoutDetails) {
    const code = Object.keys(defNameOfCode).find(key => defNameOfCode[key] === definition);
    validateAgainst(rule.schema, envelopeOf(code, statusOfCode[code]), `/$defs/${definition}`);
    assert.throws(() => validateAgainst(rule.schema, envelopeOf(code, statusOfCode[code], [{ field: "x", reason: "SOMETHING" }]), `/$defs/${definition}`), /not allowed here/, `${which}: ${definition} never carries details`);
  }
  // 422: any reason text, but the item shape is closed and the array never empty.
  validateAgainst(rule.schema, envelopeOf("VALIDATION_FAILED", 422, [{ field: "source_object_id", reason: "source_object_id is required." }]), "/$defs/ValidationFailed");
  validateAgainst(rule.schema, envelopeOf("VALIDATION_FAILED", 422, [{ reason: "free text without a field" }]), "/$defs/ValidationFailed");
  assert.throws(() => validateAgainst(rule.schema, envelopeOf("VALIDATION_FAILED", 422, []), "/$defs/ValidationFailed"), /minItems/);
  assert.throws(() => validateAgainst(rule.schema, envelopeOf("VALIDATION_FAILED", 422, [{ field: "x", reason: "y", stack: "z" }]), "/$defs/ValidationFailed"), /not whitelisted/);
  for (const row of stableReasons[which].filter(entry => entry.httpStatus === 422)) {
    validateAgainst(rule.schema, envelopeOf(row.code, 422, [{ field: row.field, reason: row.reason }]), "/$defs/ValidationFailed");
  }
}
// Reserve 409 quota or total hold cap refusal: exactly one detail with one of three stable tokens; a plain 409 carries none.
const quotaDetails = [{ reason: "HOLD_LIMIT_REACHED" }];
validateAgainst(reserveErrorSchema, envelopeOf("ALLOCATION_CONFLICT", 409, quotaDetails), "/$defs/AllocationConflict");
validateAgainst(reserveErrorSchema, envelopeOf("ALLOCATION_CONFLICT", 409, [{ field: "requested_quantity", reason: "HOLD_SHARE_LIMIT_REACHED" }]), "/$defs/AllocationConflict");
validateAgainst(reserveErrorSchema, envelopeOf("ALLOCATION_CONFLICT", 409, [{ field: "source_object_id", reason: "TOTAL_HOLD_CAP_REACHED" }]), "/$defs/AllocationConflict");
assert.throws(() => validateAgainst(reserveErrorSchema, envelopeOf("ALLOCATION_CONFLICT", 409, [{ field: "source_object_id", reason: "ALLOCATION_TOTAL_HOLD_CAP_REACHED" }]), "/$defs/AllocationConflict"), /enum/, "the event reason_code is not a details reason");
assert.throws(() => validateAgainst(reserveErrorSchema, envelopeOf("INSUFFICIENT_STOCK", 409, [{ field: "source_object_id", reason: "TOTAL_HOLD_CAP_REACHED" }]), "/$defs/InsufficientStock"), /not allowed here/, "TOTAL_HOLD_CAP_REACHED belongs to ALLOCATION_CONFLICT only");
assert.match(errorCatalog, /^    details_reasons: \[HOLD_LIMIT_REACHED, HOLD_SHARE_LIMIT_REACHED, TOTAL_HOLD_CAP_REACHED\]$/m, "error catalog: ALLOCATION_CONFLICT details reasons");
assert.match(collapse(errorCatalog), /details\[\]\.reason TOTAL_HOLD_CAP_REACHED, field source_object_id; nothing held, not a shortage, never reserve the source again with any key/, "error catalog: what TOTAL_HOLD_CAP_REACHED means");
validateAgainst(reserveErrorSchema, envelopeOf("ALLOCATION_CONFLICT", 409), "/$defs/AllocationConflict");
assert.throws(() => validateAgainst(reserveErrorSchema, envelopeOf("ALLOCATION_CONFLICT", 409, [{ reason: "ALLOCATION_ALREADY_ISSUED" }]), "/$defs/AllocationConflict"), /enum/, "internal markers never reach the wire");
assert.throws(() => validateAgainst(reserveErrorSchema, envelopeOf("ALLOCATION_CONFLICT", 409, [...quotaDetails, ...quotaDetails]), "/$defs/AllocationConflict"), /maxItems/);
// M12-QT-005 (4) / D-m12-076: the 409 ALLOCATION_CONFLICT of a hold past its expires_at carries no details; no reason token is
// added for it in this round, so the provider's internal marker can never reach the wire.
assert.throws(() => validateAgainst(reserveErrorSchema, envelopeOf("ALLOCATION_CONFLICT", 409, [{ field: "expires_at", reason: "RESERVATION_EXPIRED" }]), "/$defs/AllocationConflict"), /enum/, "an expired hold has no details token");
assert.ok(!read(reserveErrorSchema).includes("RESERVATION_EXPIRED"), "no RESERVATION_EXPIRED token in the reserve error schema");
assert.ok(!read(inventoryFile).includes("RESERVATION_EXPIRED"), "no RESERVATION_EXPIRED token in inventory.v1.yaml");
assert.match(
  parseJson(reserveErrorSchema).$defs.Error.properties.details.description,
  /No other code carries details, and neither does the 409 ALLOCATION_CONFLICT of a hold that is past its expires_at \(it has no stable reason token\)\./,
  "reserve details: the expired-hold 409 carries none"
);
assert.match(
  parseJson(reserveErrorSchema).$defs.Error.properties.details.description,
  /or a total hold cap refusal \(one item, field source_object_id, TOTAL_HOLD_CAP_REACHED: the source used up the maximum total hold counted from its first hold, released holds included; nothing held, not a shortage, never retried with any key\)/,
  "reserve details: the total hold cap refusal"
);

// The notes carry the same table, and say plainly what is free text.
const reasonHeading = "### The closed table of `details[].reason`";
const reasonStart = notes.indexOf(reasonHeading);
assert.notEqual(reasonStart, -1, "notes: missing section 'The closed table of details[].reason'");
const reasonSection = notes.slice(reasonStart, notes.indexOf("\n## ", reasonStart));
for (const row of [...stableReasons.reserve, ...stableReasons.release]) {
  assert.ok(reasonSection.includes(`\`${row.reason}\``), `notes table lists ${row.reason}`);
}
const freeTextLine = reasonSection.split("\n").find(line => line.includes("The fields that can appear this way:"));
assert.ok(freeTextLine, "notes: the free-text fields bullet is missing");
const [reserveFieldsText, releaseFieldsText] = freeTextLine.slice(freeTextLine.indexOf("for reserve")).split("; for release");
for (const field of freeTextFields.reserve) assert.ok(reserveFieldsText.includes(`\`${field}\``), `notes free-text bullet lists ${field} for reserve`);
for (const field of freeTextFields.release) assert.ok(releaseFieldsText.includes(`\`${field}\``), `notes free-text bullet lists ${field} for release`);
// Every row of the closed table in the notes carries the status, code, field and reason of x-detail-reasons (verifier M22/M26).
{
  const tableRows = reasonSection.split("\n").filter(line => line.startsWith("| reserve") || line.startsWith("| reserve, release"));
  const rowOf = reason => tableRows.find(line => line.includes(`\`${reason}\``));
  for (const row of [...stableReasons.reserve, ...stableReasons.release]) {
    const line = rowOf(row.reason);
    assert.ok(line, `notes table has a row for ${row.reason}`);
    const cells = line.split("|").map(cell => cell.trim());
    assert.equal(cells[2], `\`${row.httpStatus}\` \`${row.code}\``, `notes table: status and code of ${row.reason}`);
    assert.equal(cells[3], row.field === null ? "omitted" : `\`${row.field}\``, `notes table: field of ${row.reason}`);
    assert.equal(cells[4], `\`${row.reason}\``, `notes table: reason cell of ${row.reason}`);
  }
  assert.match(rowOf("HOLD_SHARE_LIMIT_REACHED"), /Not a shortage/, "notes table: a share refusal is not a shortage");
  assert.match(rowOf("HOLD_LIMIT_REACHED"), /Nothing reserved, the key stays reusable/, "notes table: a quota refusal reserves nothing");
  assert.match(rowOf("TOTAL_HOLD_CAP_REACHED"), /counted from its first hold, released holds included \(section 7\)\. Nothing reserved, not a shortage; never send it again with any key: handle the order line like an expired hold\. A provider build that does not send this token yet answers the same case without `details`\./, "notes table: the total hold cap refusal is final for the source");
}
for (const marker of ["SOURCE_OBJECT_ID_REQUIRED", "GET /v1/inventory/allocations", "free text", "ALLOCATION_NOT_HELD", "never on the wire", "Vietnamese"]) {
  assert.ok(collapse(reasonSection).includes(marker), `notes table section must mention ${marker}`);
}
assert.match(collapse(read(inventoryFile)), /closed table of details\[\]\.reason is in docs\/m3-allocation-integration-notes\.md/, "inventory.v1.yaml points to the closed table");
assert.match(parseJson(releaseErrorSchema).$defs.Error.properties.details.description, /422 VALIDATION_FAILED only/, "release details are documented as 422-only");

// ---------------------------------------------------------------------------------------------------------
// NM3-32b point 1: the provider's current hold limits are published as defaults of the configuration section
// ExternalApi:AllocationHoldLimits (description and x- extension, no wire field), and the consumer must fail closed.
// SEC-15 / M3-158 (14/11/2026): the minimum numbers guaranteed to a consumer are fixed and equal the current defaults
// (the omitted-expires_at default window of 30 minutes is not one of them).
// ---------------------------------------------------------------------------------------------------------
// M12-QT-005 (4) / D-m12-076 (16/11/2026): the current defaults of the hold-number cap and the hold window moved to 4800 and
// 1560 minutes (26 hours), with a configuration ceiling of 2880 minutes (48 hours). The guaranteed minimums below do NOT move.
// D-m12-202 (08/12/2026): the window default goes to 1440 minutes (24 hours).
const limitsDefaults = {
  max_active_holds_per_principal: 4800,
  max_hold_window_minutes: 1440,
  max_hold_window_config_ceiling_minutes: 2880,
  // QT-CHUNG-016 (16/11/2026): total hold time, extensions included. D-m12-168 (02/12/2026) set the hard ceiling of 43200 minutes
  // (30 days). D-m12-202 (08/12/2026): default 2880 minutes (48 hours, was 10080), counted from the source's first hold.
  max_total_hold_minutes: 2880,
  max_total_hold_config_ceiling_minutes: 43200,
  default_hold_window_minutes: 30,
  max_share_of_on_hand_percent: 80,
  share_floor_quantity: 50,
  max_requested_quantity_per_line: 1000
};
// SEC-15 / M3-158 (14/11/2026): the minimum numbers a consumer may rely on. A literal on purpose: they are no longer equal to the
// current defaults and must not follow them.
const guaranteedMinimums = {
  max_active_holds_per_principal: 200,
  max_hold_window_minutes: 60,
  max_share_of_on_hand_percent: 80,
  share_floor_quantity: 50,
  max_requested_quantity_per_line: 1000
};
// verifier F5: the replay comment must cover the replay of a reserve whose hold is gone (409), not only the original-result case.
assert.match(
  collapse(inventoryText.slice(inventoryText.indexOf("  ExternalIdempotentReplay:") - 2200, inventoryText.indexOf("  ExternalIdempotentReplay:")).replace(/^\s*# ?/gm, "")),
  /a reserve replay whose hold has meanwhile expired or been released: it is 409 ALLOCATION_CONFLICT/,
  "ExternalIdempotentReplay comment covers the replay after the hold ended"
);
const limitsBlock = extractMethodBlock(extractPathBlock(inventoryText, "/v1/inventory/allocations"), "post");
assert.match(limitsBlock, /^      x-provider-limits:$/m, "reserve declares x-provider-limits");
const limitsText = limitsBlock.slice(limitsBlock.indexOf("      x-provider-limits:"), limitsBlock.indexOf("      parameters:"));
for (const [key, value] of Object.entries(limitsDefaults)) {
  assert.match(limitsText, new RegExp(`^        ${key}: ${value}$`, "m"), `x-provider-limits.${key} must be ${value}`);
}
assert.match(limitsText, /^        config_section: ExternalApi:AllocationHoldLimits$/m);
assert.match(limitsText, /^        status: CURRENT_DEFAULTS$/m);
assert.doesNotMatch(limitsText, /NOT_YET_FIXED|NOT_A_GUARANTEE/, "the guaranteed minimums are fixed (SEC-15 / M3-158)");
assert.match(limitsText, /^        current_defaults_decision: M12-QT-005 \(4\) \/ D-m12-076, 2026-11-16$/m, "x-provider-limits names the decision behind the current defaults");
assert.match(
  collapse(limitsBlock.replace(/^\s*# ?/gm, "")),
  /max_hold_window_minutes is counted from the moment the provider receives each call, an extension included\./,
  "x-provider-limits comment: the window counts from each call"
);
// QT-CHUNG-016 / D-m12-168 / D-m12-202: the total hold time, where it counts from, its default and its hard ceiling.
assert.match(limitsText, /^        max_total_hold_decision: D-m12-202, 2026-12-08$/m, "x-provider-limits names the decision behind the total hold time");
for (const sentence of [
  /max_total_hold_minutes is the total time the holds of one source may live, counted from the source's first hold \(released holds included\), extensions included: an extension or a new hold past it is cut to it, and a new hold asked once it has passed is refused with TOTAL_HOLD_CAP_REACHED \(QT-CHUNG-016\)\./,
  /Its current default is 2880 \(48 hours, D-m12-202, 2026-12-08; D-m12-168 had set 10080 = 7 days on 2026-12-02\)\./,
  /the hold window went to 24 hours \(1440\) on 2026-12-08 \(D-m12-202\)/,
  /The hold window and the total hold time are not in config_section: they are set on the provider's operational configuration screen \(keys inventory\.allocation_hold_window_hours, 1 to 48 hours, and inventory\.allocation_total_hold_hours\)\./,
  /max_total_hold_config_ceiling_minutes is the hard ceiling: the provider accepts the total between max_hold_window_minutes and 43200 \(30 days\) and refuses a value outside that range\./,
  /The expiry worker records the reason on release; the dedicated M3 cap-release event carries it after commit\./
]) {
  assert.match(collapse(limitsBlock.replace(/^\s*# ?/gm, "")), sentence, `x-provider-limits comment must say: ${sentence.source}`);
}
assert.ok(
  limitsDefaults.max_hold_window_minutes <= limitsDefaults.max_total_hold_minutes &&
    limitsDefaults.max_total_hold_minutes <= limitsDefaults.max_total_hold_config_ceiling_minutes,
  "the total hold time lies between the hold window and its own configuration ceiling"
);
{
  assert.match(limitsText, /^        guaranteed_minimums:$/m, "x-provider-limits.guaranteed_minimums is a block");
  const start = limitsText.indexOf("        guaranteed_minimums:\n") + "        guaranteed_minimums:\n".length;
  const blockLines = [];
  for (const line of limitsText.slice(start).split("\n")) {
    if (!line.startsWith("          ")) break;
    blockLines.push(line);
  }
  const block = Object.fromEntries(blockLines.map(line => line.trim().split(": ")));
  assert.deepEqual(Object.keys(block).sort(), Object.keys(guaranteedMinimums).sort(), "guaranteed_minimums keys");
  for (const [key, value] of Object.entries(guaranteedMinimums)) {
    assert.equal(block[key], String(value), `guaranteed_minimums.${key} must be ${value}`);
  }
}
assert.match(limitsText, /^        guaranteed_minimums_decision: SEC-15 \/ M3-158, fixed 2026-11-14$/m);
assert.match(limitsText, /^        guaranteed_minimums_change_rule: LOWERING_IS_A_CONTRACT_CHANGE_ANNOUNCED_BEFORE_DEPLOY$/m);
assert.match(limitsText, /^        consumer_rule: FAIL_CLOSED_ON_EVERY_LIMIT_REFUSAL$/m);
assert.doesNotMatch(collapse(inventoryText), /minimum numbers a consumer may rely on are not fixed yet/, "409 description no longer says not fixed");
assert.match(
  collapse(inventoryText),
  /which also gives the minimum numbers a consumer may rely on \(guaranteed_minimums, fixed 2026-11-14\)\. Fail closed on every limit refusal\./,
  "409 description points to the fixed guaranteed minimums"
);
const limitsSectionStart = notes.indexOf("## 7. Provider limits: current defaults and guaranteed minimums");
assert.notEqual(limitsSectionStart, -1, "notes: missing section 7 on provider limits");
const limitsSection = collapse(notes.slice(limitsSectionStart));
// The section 7 table carries the very numbers of x-provider-limits (verifier M29).
{
  const sevenRows = notes.slice(limitsSectionStart).split("\n").filter(line => /^\| `(?:Maximum|inventory\.)/.test(line));
  const cell = name => sevenRows.find(line => line.startsWith(`| \`${name}\``))?.split("|").map(value => value.trim())[2];
  assert.equal(cell("MaximumActiveHoldsPerPrincipal"), String(limitsDefaults.max_active_holds_per_principal));
  assert.equal(cell("MaximumShareOfOnHandPercent"), `${limitsDefaults.max_share_of_on_hand_percent}% and ${limitsDefaults.share_floor_quantity}`);
  assert.equal(cell("MaximumRequestedQuantityPerLine"), String(limitsDefaults.max_requested_quantity_per_line));
  // D-m12-202: the two time limits are keys of the provider's operational configuration screen.
  assert.equal(cell("inventory.allocation_hold_window_hours"), `${limitsDefaults.max_hold_window_minutes} minutes (${limitsDefaults.max_hold_window_minutes / 60} hours)`);
  // QT-CHUNG-016: the total hold time row carries the x-provider-limits number; a live hold is cut, a new hold past it is refused.
  assert.equal(cell("inventory.allocation_total_hold_hours"), `${limitsDefaults.max_total_hold_minutes} minutes (${limitsDefaults.max_total_hold_minutes / 60} hours)`);
  const totalRow = sevenRows.find(line => line.startsWith("| `inventory.allocation_total_hold_hours`")).split("|").map(value => value.trim());
  assert.equal(
    totalRow[3],
    "How long the holds of one source may live in total, counted from the source's first hold (the `requested_at` of its first hold, released holds included), extensions included. An extension or a new hold past that moment is cut to it, and the expiry worker releases the hold there.",
    "notes section 7: what the total hold time limits"
  );
  assert.equal(totalRow[4], "None while a hold is live: it is cut, `200` `ALREADY_RESERVED` with the cut `expires_at`. A new hold asked after that moment: `409` `ALLOCATION_CONFLICT`, `TOTAL_HOLD_CAP_REACHED`", "notes section 7: the total hold time cuts a live hold and refuses a new one past it");
  // The current defaults never undercut a guaranteed minimum, and the window default stays inside the configuration ceiling.
  for (const [key, minimum] of Object.entries(guaranteedMinimums)) {
    assert.ok(limitsDefaults[key] >= minimum, `current default ${key} (${limitsDefaults[key]}) is below its guaranteed minimum ${minimum}`);
  }
  assert.ok(limitsDefaults.max_hold_window_minutes <= limitsDefaults.max_hold_window_config_ceiling_minutes, "the default hold window is within the configuration ceiling");
  assert.match(notes.slice(limitsSectionStart), new RegExp(`An omitted \`expires_at\` still means ${limitsDefaults.default_hold_window_minutes} minutes`));
}
for (const phrase of [
  "`ExternalApi:AllocationHoldLimits`",
  "200", "60 minutes", "80%", "50", "1000",
  "one hold is one `source_object_id`",
  "never below 30 minutes",
  "FIXED (14/11/2026, SEC-15 / M3-158",
  "configured at or above each minimum",
  "Going below a minimum is a contract change that the provider announces to the consumer before it deploys it",
  "a provider defect",
  "The 30-minute window used when `expires_at` is omitted is a current default, not one of these minimums",
  // The window sentence before the counted-status table repeats the guaranteed window: it must say the same number.
  `a hold whose \`expires_at\` is at most ${guaranteedMinimums.max_hold_window_minutes} minutes after the provider receives the call is not refused for its window in any deployment a consumer is connected to`,
  "but never below its guaranteed minimum",
  "fail closed",
  "may change without a change of this contract",
  "No wire field",
  // NM3-32c (a): the window sentence must read as a current default, never as a promise.
  "a current default of the provider, not a guarantee",
  // M12-QT-005 (4) / D-m12-076 / D-m12-077: the configuration ceiling and the new defaults' origin.
  "never above 48 hours (2880 minutes, `max_hold_window_config_ceiling_minutes`)",
  "counted from the moment the provider receives the call; this applies to every call, an extension included",
  "The current defaults of the hold-number cap and of the hold window changed on 16/11/2026 (M12-QT-005 (4))",
  "from 60 minutes to 26 hours",
  "from 200 to 4800",
  "the guaranteed minimums below do not change",
  "M3's 24-hour order hold relies on the current default of 24 hours, not on a guarantee: an `expires_at` later than 24 hours after the provider receives the call is `422` `EXPIRES_AT_LIMIT_EXCEEDED`, so leave a margin for clock drift.",
  "One exception: an extension refused with `EXPIRES_AT_LIMIT_EXCEEDED` leaves the existing hold as it was",
  // QT-CHUNG-016: the total hold time, its configuration range, and that "never refused" is not "never cut".
  // Verifier round 2: the whole sentence, anchored on requested_at and relative (never shortened, CONFIRMED has no expiry).
  "The total hold time was capped on 16/11/2026 (QT-CHUNG-016): before, extensions could keep a hold alive without end, holding stock that other orders need; now an extension never moves the `expires_at` of a RESERVED hold past the source's first hold plus the maximum total hold (48 hours by default), however many extensions it gets, and the expiry worker releases a hold cut to that moment within about a minute of it. A hold extended past that moment before this provider build, or before the total was configured lower, keeps its later `expires_at`, because a hold is never shortened; a CONFIRMED hold has no expiry and is not affected.",
  // D-m12-202: the new defaults, where they are set, the hard ceiling, and the count from the source's first hold.
  "On 08/12/2026 (D-m12-202) the defaults became 24 hours per call and 48 hours in total, both set on the provider's operational configuration screen, the total with a hard ceiling of 30 days. The total counts from the source's first hold, released holds included, so a new hold for a source released earlier is cut at the same moment, and once that moment has passed it is refused with `TOTAL_HOLD_CAP_REACHED`.",
  "The expiry worker records the reason of the actual release. REST still reads RELEASED. Section 4 defines the reason carried by the M3 cap-release event.",
  "The configured maximum total hold is never below the configured hold window and never above 30 days (43200 minutes, `max_total_hold_config_ceiling_minutes`), so the first hold of a source, held to the window, is never cut; an extension, or a new hold for a source held before, can be.",
  "the configuration screen takes whole hours from 1 to 48",
  "Never refused is not never cut: an extension past the source's first hold plus the maximum total hold is cut to that moment (section 2)",
  "The 48-hour total is a current default as well, and the total hold time is not one of the guaranteed minimums",
  "`TOTAL_HOLD_CAP_REACHED` is final for the source: never send it again, with any key.",
]) {
  assert.ok(limitsSection.includes(phrase), `notes section 7 must say: ${phrase}`);
}
for (const stale of ["never above 24 hours", "the contract ceiling stays 24 hours", "the cap of 200 is also spent", "only an extension can be", "refuses to start"]) {
  assert.ok(!limitsSection.includes(stale), `notes section 7 must no longer say: ${stale}`);
}
assert.doesNotMatch(collapse(notes), unlimitedExtension, "notes: the total hold time is capped (QT-CHUNG-016)");
assert.doesNotMatch(collapse(notes), wrongTotalAnchor, "notes: the total counts from requested_at (QT-CHUNG-016)");
// D-lead-051: the 60-minute guarantee sentence keeps its SEC-15 wording; QT-CHUNG-016 adds no clause to it (the cut is said apart).
assert.ok(!limitsSection.includes("for a repeat call that extends a hold"), "notes section 7: no extension clause on the guaranteed window");
assert.ok(!limitsSection.includes("NOT FIXED YET"), "notes section 7 no longer says the minimums are not fixed");
// The guaranteed-minimum table carries the very numbers of x-provider-limits.guaranteed_minimums.
{
  const rows = notes.slice(limitsSectionStart).split("\n").filter(line => /^\| (Active holds|Hold window|Share of on-hand|Quantity per reserve)/.test(line));
  assert.equal(rows.length, 4, "four guaranteed-minimum rows");
  const value = label => rows.find(line => line.startsWith(`| ${label}`)).split("|").map(cell => cell.trim())[2];
  assert.equal(value("Active holds per principal"), String(guaranteedMinimums.max_active_holds_per_principal));
  assert.equal(value("Hold window"), `${guaranteedMinimums.max_hold_window_minutes} minutes`);
  assert.equal(
    rows.find(line => line.startsWith("| Hold window")).split("|").map(cell => cell.trim())[3],
    `An \`expires_at\` up to ${guaranteedMinimums.max_hold_window_minutes} minutes after the provider receives the call is never refused for its window.`,
    "the guaranteed window row keeps its SEC-15 wording (D-lead-051)"
  );
  assert.equal(value("Share of on-hand stock"), `${guaranteedMinimums.max_share_of_on_hand_percent}% and ${guaranteedMinimums.share_floor_quantity}`);
  assert.equal(value("Quantity per reserve call"), String(guaranteedMinimums.max_requested_quantity_per_line));
}
// NM3-32c (e): which statuses count against which limit, and when they stop counting (question C11 of the M3 review).
{
  const heading = "### Which holds count against which limit";
  const start = notes.indexOf(heading);
  assert.notEqual(start, -1, "notes section 7 must have the table of counted statuses");
  const nextSection = notes.indexOf("\n## ", start);
  const section = collapse(notes.slice(start, nextSection === -1 ? undefined : nextSection));
  for (const phrase of [
    "SEC-14c",
    "RESERVED and not past its `expires_at`",
    "CONFIRMED",
    "RELEASED",
    "ISSUED",
    "expired RESERVED",
    "distinct pairs of `source_object_type` and `source_object_id`",
    "`EXTERNAL_ORDER_ITEM`",
    "one hold is one order line",
    "80%",
    "floor of 50",
    "Today, in a build without SEC-14c, CONFIRMED still counts toward the hold-number cap",
    "takes effect when the build that carries SEC-14c is deployed",
    "changes no wire field"
  ]) {
    assert.ok(section.includes(phrase), `which-holds-count section must say: ${phrase}`);
  }
  // The table rows: only RESERVED (not expired) counts toward the number cap after SEC-14c.
  const tableRows = notes.slice(start, nextSection === -1 ? undefined : nextSection).split("\n").filter(line => /^\| (RESERVED|CONFIRMED|ISSUED|RELEASED)/.test(line));
  assert.equal(tableRows.length, 5, "five rows: RESERVED, RESERVED past expiry, CONFIRMED, ISSUED, RELEASED");
  const cells = line => line.split("|").map(value => value.trim());
  const byLabel = Object.fromEntries(tableRows.map(row => [cells(row)[1], cells(row)]));
  assert.match(byLabel["RESERVED, not past `expires_at`"][2], /^yes/);
  assert.match(byLabel["RESERVED, past `expires_at`"][2], /^no/);
  assert.match(byLabel["CONFIRMED"][2], /^no after SEC-14c/);
  assert.match(byLabel["CONFIRMED"][3], /^yes/, "CONFIRMED stays in the on-hand share cap and every quantity sum");
  assert.match(byLabel["ISSUED"][2], /^no/);
  assert.match(byLabel["RELEASED"][2], /^no/);
}

// NM3-32c (a): "a hold of up to 30 minutes is never refused" read as a guarantee while the next paragraph says nothing is guaranteed.
assert.doesNotMatch(limitsSection, /a hold of up to 30 minutes is never refused/, "the window sentence must not promise that a hold is never refused");

// ---------------------------------------------------------------------------------------------------------
// NM3-32b minor point: the shared TooManyRequests of inventory.v1.yaml serves operations of two read policies. The provider
// sends X-RateLimit-Limit = sustained_rps_per_principal of the policy of the operation (ExternalRateLimitPolicy.
// TryApplyRejectionHeaders), so the header cannot be the constant 2.
// ---------------------------------------------------------------------------------------------------------
{
  const sharedBlock = extractComponentBlock(inventoryText, "responses", "TooManyRequests");
  assert.doesNotMatch(sharedBlock, /X-RateLimit-Limit: \{[^}]*const: 2/, "X-RateLimit-Limit must not be the constant 2");
  const policyRps = new Map();
  for (const policy of ["ExternalWarehouseRead", "ExternalBulkRead"]) {
    policyRps.set(policy, Number(extractRootCatalogEntry(inventoryText, "x-rate-limit-policies", policy).match(/sustained_rps_per_principal: (\d+)/)[1]));
  }
  const usedRates = new Set();
  const pathsText = inventoryText.slice(inventoryText.indexOf("\npaths:"), inventoryText.indexOf("\ncomponents:"));
  for (const operationText of pathsText.split(/\n    (?=get:|post:)/).slice(1)) {
    if (!operationText.includes('"429": { $ref: "#/components/responses/TooManyRequests" }')) continue;
    const policy = operationText.match(/x-rate-limit-policy: (\w+)/)[1];
    assert.ok(policyRps.has(policy), `unexpected policy ${policy} behind TooManyRequests`);
    usedRates.add(policyRps.get(policy));
  }
  assert.deepEqual([...usedRates].sort(), [2, 5], "TooManyRequests serves a 2 rps and a 5 rps policy");
  const limitHeader = sharedBlock.match(/X-RateLimit-Limit: \{ required: true, description: "([^"]*)", schema: \{ type: integer, enum: \[([^\]]*)\] \} \}/);
  assert.ok(limitHeader, "X-RateLimit-Limit declares a description and an integer enum");
  assert.deepEqual(limitHeader[2].split(",").map(value => Number(value.trim())).sort(), [2, 5], "X-RateLimit-Limit enum equals the sustained rates in use");
  assert.match(limitHeader[1], /sustained_rps_per_principal of the x-rate-limit-policy of the operation/);
}

// ---------------------------------------------------------------------------------------------------------
// M12-QT-005 (4) / D-m12-076 / D-m12-077 (16/11/2026): hold extension with a later expires_at, capped in total by QT-CHUNG-016 (16/11/2026),
// and the 409 of an expired hold, in every place that states the repeat-call rule (notes, state machine, error catalog, result and
// line schemas, the replay comment, CHANGELOG).
// ---------------------------------------------------------------------------------------------------------
{
  const notesText = collapse(notes);
  assert.doesNotMatch(notesText, /never extends a hold|nothing created, nothing extended/, "notes: a repeat call with a later expires_at extends the hold");
  for (const phrase of [
    "A repeat reserve for the same source and scope with a new key and a later `expires_at` extends the hold: its RESERVED lines move to the new `expires_at`, and an earlier or equal `expires_at`, or none, changes nothing, so a hold is never shortened.",
    // QT-CHUNG-016: limited in total, not in number; a cut, not a refusal; the consumer reads the answered expiry.
    "Extensions are limited in total, not in number: an extension never moves `expires_at` past the source's first hold (the `requested_at` of the first hold of the same `source_object_type` and `source_object_id`, released holds included) plus the provider's maximum total hold (section 7: 48 hours (2880 minutes) by default, set by provider configuration, never more than 30 days (43200 minutes)).",
    "A later `expires_at` that passes the window check is cut to that moment: the answer is still `200` `ALREADY_RESERVED` and its lines carry the cut `expires_at`, so read `allocations[].expires_at` of the answer and never assume the value you sent.",
    "A hold already at that moment is not moved; the expiry worker releases it there, and an order not confirmed by then is handled like any expired hold (QT-CHUNG-016, 16/11/2026; D-m12-202, 08/12/2026).",
    "Each call, an extension included, is held to the maximum hold window counted from its own receipt (section 7); a later `expires_at` is `422` `EXPIRES_AT_LIMIT_EXCEEDED` and the hold stays as it was.",
    "The original key keeps replaying the original answer, with the original `expires_at`.",
    "A hold already past its `expires_at` is never extended or revived: until the expiry worker releases it, a repeat call with a new key is `409` `ALLOCATION_CONFLICT` without `details`.",
    "Once it is released, a reserve for the same source with a new key places, when it holds, a new hold with a new `requested_at`, but the total still counts from the source's first hold: the new `expires_at` is cut to that moment, and once that moment has passed nothing is held (`409` `ALLOCATION_CONFLICT`, `TOTAL_HOLD_CAP_REACHED`)."
  ]) {
    assert.ok(notesText.includes(phrase), `notes section 2 must say: ${phrase}`);
  }
  const callRows = notes.split("\n").filter(line => line.startsWith("| reserve |"));
  const alreadyReservedRow = callRows.find(line => line.includes("`200` `ALREADY_RESERVED`"));
  assert.match(alreadyReservedRow, /A later `expires_at` sent with a new key extended its RESERVED lines to that value, or to the source's first hold plus the maximum total hold \(48 hours by default\) when that comes first \(never shortened\)/, "notes table: ALREADY_RESERVED may carry an extension, cut at the total (QT-CHUNG-016)");
  const capRow = callRows.find(line => line.startsWith("| reserve | `409` `ALLOCATION_CONFLICT` with `TOTAL_HOLD_CAP_REACHED` |"));
  assert.ok(capRow, "notes table: the reserve row of a source past its total hold time");
  assert.match(capRow, /Do not reserve the source again with any key; handle the order line like an expired hold\./, "notes table: what to do at the total hold cap");
  assert.match(alreadyReservedRow, /keep the `expires_at` of this answer as the hold's expiry \(it can be earlier than the value you sent\)/, "notes table: the consumer keeps the answered expiry");
  const conflictRow = callRows.find(line => line.startsWith("| reserve | `409` `ALLOCATION_CONFLICT` | The hold of this key"));
  assert.ok(conflictRow, "notes table: the reserve ALLOCATION_CONFLICT row");
  assert.match(conflictRow, /or \(new key, same source and scope\) your hold is past its `expires_at` and the expiry worker has not released it yet; no `details` in any of these cases/, "notes table: the expired-hold cause");
  assert.match(conflictRow, /A `RESERVED` row past its `expires_at`: the hold expired and is waiting for the expiry worker; wait about a minute and reserve again with a new key\./, "notes table: what to do with an expired hold");
  const expiresRow = notes.split("\n").find(line => line.startsWith("| reserve | `422` `VALIDATION_FAILED` | `expires_at` | `EXPIRES_AT_LIMIT_EXCEEDED` |"));
  assert.match(expiresRow, /`expires_at` is later than the maximum hold window after the call, an extension included \(an existing hold then stays as it was\)\. Send an earlier `expires_at`\./, "notes reason table: the window counts from each call");

  assert.doesNotMatch(stateMachine, /at most 24 hours ahead/, "state machine: the 24-hour ceiling is gone");
  assert.ok(stateMachine.includes("hold expiry at most the provider's maximum hold window ahead (provider configuration: 24 hours by default, never more than 48 hours; 30 minutes when `expires_at` is omitted). For a source held before, the expiry is cut at the source's first hold plus the maximum total hold, and once that moment has passed nothing is held (`409` `ALLOCATION_CONFLICT`, `TOTAL_HOLD_CAP_REACHED`)."), "state machine: the creation guard states the window and the total from the source's first hold");
  const extendRow = stateMachine.split("\n").find(line => line.startsWith("| RESERVED | RESERVED |"));
  assert.ok(extendRow, "state machine: RESERVED -> RESERVED (extension) row");
  assert.match(extendRow, /Only `expires_at` moves, and only later: never shortened\. Extensions are limited in total, not in number: `expires_at` never moves past the source's first hold \(the `requested_at` of the first hold of the same source, released holds included\) plus the provider's maximum total hold \(48 hours \(2880 minutes\) by default, set by provider configuration, never more than 30 days \(43200 minutes\)\), and a later value is cut to that moment \(`200` `ALREADY_RESERVED` with the cut value; QT-CHUNG-016, 2026-11-16; D-m12-202, 2026-12-08\)\. Each call is held to the maximum hold window counted from its receipt, otherwise `422` `EXPIRES_AT_LIMIT_EXCEEDED` and nothing changes\. A line already past its `expires_at` is never extended or revived \(`409` `ALLOCATION_CONFLICT`, no `details`\); once it is released, a new reserve places a new hold with a new `requested_at`, cut at the same moment\./, "state machine: extension guard");
  assert.match(collapse(stateMachine), /The expiry worker releases a RESERVED line at its `expires_at`, and an extension never moves that past the source's first hold plus the provider's maximum total hold \(48 hours by default, QT-CHUNG-016, D-m12-202\)\. A line cut to that moment is released there, within about a minute \(the worker sweeps every minute\)\. A line extended past that moment before this provider build, or before the total was configured lower, keeps its later `expires_at`, because a hold is never shortened\. A CONFIRMED line has no expiry and is not affected\./, "state machine notes: the total hold time ends in an expiry release and existing holds are never shortened");
  assert.match(collapse(stateMachine), /For M3 allocations released at the applied cap, the dedicated event carries `ALLOCATION_TOTAL_HOLD_CAP_REACHED` and REST reads RELEASED\./);
  assert.match(stateMachine, /\| Provider expiry worker \| `expires_at` has passed\. REST reads RELEASED\. An M3-owned allocation actually released at its applied total hold cap emits `ops-core\.inventory\.allocation-total-hold-cap-released\.v1` after commit\. \|/, "state machine: the cap-release signal follows the committed expiry transition");
  assert.doesNotMatch(collapse(stateMachine), /A line still RESERVED at that moment is released/, "state machine notes: no absolute release at the total (verifier round 2)");

  assert.match(collapse(errorCatalog), /or a repeat call with a new key for the same source and scope finds the hold of this principal past its expires_at and not yet released by the expiry worker \(an expired hold is never extended or revived; wait about a minute and reserve with a new key\)/, "error catalog: the expired-hold cause");

  assert.match(parseJson(reserveResultSchema).$comment, /when its expires_at was later than the hold's, the call extended the RESERVED lines to it, or to the source's first hold plus the provider's maximum total hold \(48 hours by default, QT-CHUNG-016, D-m12-202\) when that comes first \(never shortened\), and the lines carry the new expires_at/, "result schema: ALREADY_RESERVED may extend, cut at the total");
  const lineSchema = parseJson("schemas/ops/x03b/external-allocation-reserve-line.schema.json");
  assert.match(lineSchema.properties.expires_at.description, /On a 200 ALREADY_RESERVED answer it is the current expiry, after any extension made by that call; a replay of the original idempotency key returns the original value\./, "line schema: expires_at after an extension");
  assert.match(lineSchema.properties.expires_at.description, /It never passes the source's first hold plus the provider's maximum total hold \(48 hours by default, QT-CHUNG-016, D-m12-202\), for an extension or for a new hold of a source held before: a later value is cut to that moment, so it can be earlier than the expires_at the call sent\./, "line schema: expires_at cut at the total");
  // QT-CHUNG-016: requested_at is now the anchor of the total hold time; its type and format stay as they were.
  assert.equal(lineSchema.properties.requested_at.type, "string", "line schema: requested_at type unchanged");
  assert.equal(lineSchema.properties.requested_at.format, "date-time", "line schema: requested_at format unchanged");
  assert.deepEqual(Object.keys(lineSchema.properties.requested_at).sort(), ["description", "format", "type"], "line schema: requested_at only gains a description");
  assert.equal(
    lineSchema.properties.requested_at.description,
    "When the provider received the call that created this hold (provider time; not a request field). A repeat call or an extension never changes it. A hold placed after a release has a new requested_at, but the maximum total hold (48 hours by default, QT-CHUNG-016, D-m12-202) counts from the source's first hold: the requested_at of the first hold of the same source_object_type and source_object_id, released holds included.",
    "line schema: requested_at anchors the total hold time"
  );
  for (const file of [inventoryFile, reserveRequestSchema, reserveResultSchema, reserveErrorSchema, "schemas/ops/x03b/external-allocation-reserve-line.schema.json", "error-codes/external-allocation-errors.yaml", "state-machines/ops/allocation-state.md", "docs/m3-allocation-integration-notes.md"]) {
    assert.doesNotMatch(collapse(read(file)), unlimitedExtension, `${file}: the total hold time is capped (QT-CHUNG-016)`);
    assert.doesNotMatch(collapse(read(file)), wrongTotalAnchor, `${file}: the total counts from requested_at (QT-CHUNG-016)`);
    assert.doesNotMatch(collapse(read(file)), staleDefault, `${file}: 24 hours per call and 48 hours in total from the source's first hold since D-m12-202`);
  }
  // Every place that states the extension rule also states the total (verifier-style: one place cannot silently drop it).
  for (const file of [inventoryFile, reserveRequestSchema, reserveResultSchema, "schemas/ops/x03b/external-allocation-reserve-line.schema.json", "state-machines/ops/allocation-state.md", "docs/m3-allocation-integration-notes.md"]) {
    assert.match(collapse(read(file)), totalHoldRule, `${file}: must state that an extension stops at the source's first hold plus the maximum total hold (QT-CHUNG-016, D-m12-202)`);
  }

  const replayComment = collapse(inventoryText.slice(inventoryText.indexOf("  # Write commands (reserve, release)."), inventoryText.indexOf("  ExternalIdempotentReplay:")).replace(/^\s*# ?/gm, ""));
  assert.match(replayComment, /A replay of a reserve whose hold a later call with a new key extended still returns the original result, original expires_at included\./, "replay comment: a replay is not refreshed by an extension");

  assert.match(unreleased, /### Reserve: 26-hour default hold window, extension with a later `expires_at`, `409` for an expired hold \(M12-QT-005 \(4\), D-m12-076\)/, "CHANGELOG records the change");
  const entry = unreleased.slice(unreleased.indexOf("### Reserve: 26-hour default hold window"), unreleased.indexOf("\n### ", unreleased.indexOf("### Reserve: 26-hour default hold window") + 5));
  assert.doesNotMatch(entry, unlimitedExtension, "CHANGELOG (M12-QT-005 entry): no longer says the extensions are unlimited (QT-CHUNG-016)");
  for (const token of ["1560", "2880", "4800", "EXPIRES_AT_LIMIT_EXCEEDED", "ALLOCATION_CONFLICT", "guaranteed minimums", "`RESERVATION_EXPIRED`", "new `requested_at`", "not limited in number (their total is since QT-CHUNG-016, entry above)"]) {
    assert.ok(entry.includes(token), `CHANGELOG entry must mention ${token}`);
  }

  // QT-CHUNG-016: its own CHANGELOG entry, above the M12-QT-005 one.
  const totalHeading = "### Reserve: total hold time capped at 48 hours from `requested_at`, an extension past it is cut (QT-CHUNG-016)";
  assert.ok(unreleased.includes(totalHeading), "CHANGELOG records the total hold time");
  assert.ok(unreleased.indexOf(totalHeading) < unreleased.indexOf("### Reserve: 26-hour default hold window"), "the QT-CHUNG-016 entry comes first");
  const totalEntry = unreleased.slice(unreleased.indexOf(totalHeading), unreleased.indexOf("\n### ", unreleased.indexOf(totalHeading) + 5));
  assert.doesNotMatch(totalEntry, unlimitedExtension, "CHANGELOG (QT-CHUNG-016 entry): the total hold time is capped");
  for (const token of [
    "13f4ecdd9", "`x-provider-limits.max_total_hold_minutes: 2880`", "`max_total_hold_decision: QT-CHUNG-016, 2026-11-16`", "`MaximumTotalHoldMinutes`",
    "`requested_at`", "`200 ALREADY_RESERVED`", "`EXPIRES_AT_LIMIT_EXCEEDED`", "limited in total, not in number", "guaranteed minimums do not change",
    "`allocations[].expires_at`", "no field, status code, `error.code` or reason token",
    // Verifier round 2: the cut sentence itself, so its status code cannot drift while another bullet still says 200.
    "A later `expires_at` that passes the per-call window check is cut to that moment: the answer is still `200 ALREADY_RESERVED` and its lines carry the cut `expires_at`."
  ]) {
    assert.ok(totalEntry.includes(token), `CHANGELOG QT-CHUNG-016 entry must mention ${token}`);
  }

  // D-m12-168: its own CHANGELOG entry, above the QT-CHUNG-016 one.
  const newTotalHeading = "### Reserve: total hold time 7 days by default, configurable, hard ceiling 30 days (D-m12-168)";
  assert.ok(unreleased.includes(newTotalHeading), "CHANGELOG records the D-m12-168 total hold time");
  assert.ok(unreleased.indexOf(newTotalHeading) < unreleased.indexOf(totalHeading), "the D-m12-168 entry comes before the QT-CHUNG-016 one");
  const newTotalEntry = unreleased.slice(unreleased.indexOf(newTotalHeading), unreleased.indexOf("\n### ", unreleased.indexOf(newTotalHeading) + 5));
  assert.doesNotMatch(newTotalEntry, unlimitedExtension, "CHANGELOG (D-m12-168 entry): the total hold time is capped");
  for (const token of [
    "`x-provider-limits.max_total_hold_minutes: 10080`", "`x-provider-limits.max_total_hold_config_ceiling_minutes: 43200`",
    "`max_total_hold_decision: D-m12-168, 2026-12-02`", "`MaximumTotalHoldMinutes`", "`requested_at`", "`200 ALREADY_RESERVED`",
    "26 hours by default and never more than 48 hours", "never refused", "releases the hold on its own", "its own release reason",
    "The smaller number wins", "no field type changes", "guaranteed minimums do not change"
  ]) {
    assert.ok(newTotalEntry.includes(token), `CHANGELOG D-m12-168 entry must mention ${token}`);
  }

  // D-m12-202 / WP-HD48: its own CHANGELOG entry, first in Unreleased.
  const hd48Heading = "### Reserve: 24-hour window, 48-hour total from the source's first hold, `TOTAL_HOLD_CAP_REACHED`; ledger `FINISHED_GOODS_COMBO_BAG` (D-m12-202, WP-HD48)";
  assert.equal(unreleased.indexOf("\n### "), unreleased.indexOf(`\n${hd48Heading}`), "the D-m12-202 entry is the first of Unreleased");
  const hd48Entry = unreleased.slice(unreleased.indexOf(hd48Heading), unreleased.indexOf("\n### ", unreleased.indexOf(hd48Heading) + 5));
  for (const token of [
    "`x-provider-limits.max_hold_window_minutes: 1440`", "`x-provider-limits.max_total_hold_minutes: 2880`", "`max_total_hold_decision: D-m12-202, 2026-12-08`",
    "`inventory.allocation_hold_window_hours`", "`inventory.allocation_total_hold_hours`", "first hold", "released holds included",
    "`422 VALIDATION_FAILED` with `EXPIRES_AT_LIMIT_EXCEEDED`", "at most 24 hours after the provider receives the call",
    "`TOTAL_HOLD_CAP_REACHED`", "`source_object_id`", "without `details`", "`FINISHED_GOODS_COMBO_BAG`", "only after the consumer (M3) confirms",
    "`compatibility/breaking-change-policy.md`", "guaranteed minimums"
  ]) {
    assert.ok(hd48Entry.includes(token), `CHANGELOG D-m12-202 entry must mention ${token}`);
  }
}

console.log(`X03B allocation write-surface contract PASS: ${operations.length}/2 operations, ${reserveResponseFiles.length + releaseResponseFiles.length} response payloads, ${releaseErrorCases.length} release error envelopes, ${vectors.length} UUIDv5 vectors, 14 webhook event types, carton example and negative tamper checks.`);
