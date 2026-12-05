import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { loadSchema, validateSchema } from "../x03b/lib/mini-schema.mjs";

const root = path.resolve(import.meta.dirname, "../..");
const relative = "events/business-platform/demand/dealer-order-demand-revision.v1.json";
const { schema, file } = loadSchema(root, relative);
const eventType = "business-platform.demand.dealer-order-demand-revision.v1";

const order = {
  eventId: "distributor-order-104-revision-1",
  eventType,
  eventVersion: "1.0",
  occurredAt: "2026-12-05T09:00:00+07:00",
  source: "business-platform",
  correlationId: "order-104",
  data: {
    order_id: "104",
    order_code: "TEST-NPP-01",
    order_kind: "DISTRIBUTOR",
    order_revision: 1,
    lines: [
      {
        line_id: "301",
        sku_code: "A1",
        trade_item_code: "A1-CARTON",
        uom_code: "thùng",
        quantity: 2,
        boxes_per_unit: 18,
        need_date: "2026-12-08",
        status: "CONFIRMED",
      },
      {
        line_id: "302",
        sku_code: "B2",
        trade_item_code: "B2-BOX",
        uom_code: "hộp",
        quantity: 24,
        boxes_per_unit: 1,
        need_date: "2026-12-08",
        status: "CONFIRMED",
      },
    ],
  },
};

test("G3 carries both lines, their approved pack conversion and explicit cancellation", () => {
  validateSchema(schema, order, file);
  const revised = structuredClone(order);
  revised.eventId = "distributor-order-104-revision-2";
  revised.data.order_revision = 2;
  revised.data.lines[0].need_date = "2026-12-10";
  revised.data.lines[1].status = "CANCELLED";
  validateSchema(schema, revised, file);
});

test("G3 rejects missing dates, non-integral quantities and extra customer fields", () => {
  for (const mutate of [
    (event) => { delete event.data.lines[0].need_date; },
    (event) => { event.data.lines[0].need_date = "2026-02-30"; },
    (event) => { event.data.lines[0].quantity = 1.5; },
    (event) => { event.data.lines[0].status = "DRAFT"; },
    (event) => { event.data.phone = "fixture-only"; },
  ]) {
    const invalid = structuredClone(order);
    mutate(invalid);
    assert.throws(() => validateSchema(schema, invalid, file));
  }
});

test("AsyncAPI publishes the revision event and retains the created event", () => {
  const catalog = readFileSync(path.join(root, "asyncapi/business-platform-events.v1.yaml"), "utf8");
  assert.ok(catalog.includes(`${eventType}:`));
  assert.ok(catalog.includes(`$ref: ../${relative}`));
  assert.ok(catalog.includes("business-platform.demand.dealer-order-demand-created.v1:"));
});
