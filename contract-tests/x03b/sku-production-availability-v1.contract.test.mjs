// getSkuProductionAvailabilityV1 (D-m12-213, QD-6): the example validates against the schema and 16 tampered copies are rejected.
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";

const root = path.resolve(process.argv[2] ?? path.resolve(import.meta.dirname, "../.."));
const { loadSchema, validateSchema } = await import(pathToFileURL(path.join(root, "contract-tests/x03b/lib/mini-schema.mjs")).href);
const schema = loadSchema(root, "schemas/ops/x03b/external-sku-production-availability.schema.json");
const envelope = JSON.parse(fs.readFileSync(path.join(root, "examples/api/x03b/sku-production-availability.response.json"), "utf8"));
assert.equal(envelope.schemaVersion, "v1");
validateSchema(schema.schema, envelope.data, schema.file);
assert.equal(schema.schema.properties.orders.items.properties.milestone.properties.uom_code.enum[0], "hộp".normalize("NFC"));
const orders = envelope.data.orders;
assert.deepEqual(orders.map(o => o.milestone?.state ?? null), ["ON_TRACK", null, "CANCELLED"]);
assert.equal(orders[0].milestone.revision_no, 2);

const tampers = [
  ["extra top-level field", d => { d.order_code = "LSX-1"; }, /not whitelisted/],
  ["extra order field", d => { d.orders[0].planned_date = "2026-12-20"; }, /not whitelisted/],
  ["extra milestone field", d => { d.orders[0].milestone.set_by = "x"; }, /not whitelisted/],
  ["quantity 0", d => { d.orders[0].milestone.quantity = 0; }, /minimum/],
  ["quantity decimal", d => { d.orders[0].milestone.quantity = 1.5; }, /expected integer/],
  ["uom thùng", d => { d.orders[0].milestone.uom_code = "thùng"; }, /enum/],
  ["DRAFT order", d => { d.orders[1].order_status = "DRAFT"; }, /enum/],
  ["OPEN order", d => { d.orders[1].order_status = "OPEN"; }, /enum/],
  ["unknown stage", d => { d.orders[1].stage = "PLANNED"; }, /enum/],
  ["unknown state", d => { d.orders[0].milestone.state = "DELAYED"; }, /enum/],
  ["offset time", d => { d.orders[0].approved_at = "2026-12-10T10:00:00+07:00"; }, /pattern/],
  ["resolved_at offset", d => { d.resolved_at = "2026-12-13T16:00:00+07:00"; }, /pattern/],
  ["available_on date-time", d => { d.orders[0].milestone.available_on = "2026-12-16T00:00:00Z"; }, /date/],
  ["revision 0", d => { d.orders[0].milestone.revision_no = 0; }, /minimum/],
  ["milestone missing", d => { delete d.orders[1].milestone; }, /required/],
  ["resolved_at missing", d => { delete d.resolved_at; }, /required/]
];
for (const [label, mutate, failure] of tampers) {
  const copy = structuredClone(envelope.data);
  mutate(copy);
  assert.throws(() => validateSchema(schema.schema, copy, schema.file), failure, `${label} must be rejected`);
}
console.log(`SKU production availability contract PASS: example valid, ${tampers.length} tamper cases rejected.`);
