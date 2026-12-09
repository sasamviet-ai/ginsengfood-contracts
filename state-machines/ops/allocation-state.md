# Inventory Allocation State Machine v1

Owner: ops-core

Source basis: `inventory-allocation-status` enum, `external-inventory-allocation` schema, OWNER-DIRECTIVE-2026-09-05-EXT-ALLOC-RESERVE, OD-ALLOC-LIFECYCLE-01, OD-ALLOC-CONSUME-01 (C37), OD-M3-REPLY-01 section 3.2.

An allocation is one hold of finished-goods stock on one warehouse lot. One reserve call can create several allocations (one per lot) for the same source object; for the consumer-visible commands below they move together.

## Allowed Transitions

| From | To | Actor | Guard |
| --- | --- | --- | --- |
| (none) | RESERVED | Consumer, `POST /v1/inventory/allocations` | Full-fill only, sellability guard passed, hold expiry at most the provider's maximum hold window ahead (provider configuration: 24 hours by default, never more than 48 hours; 30 minutes when `expires_at` is omitted). For a source held before, the expiry is cut at the source's first hold plus the maximum total hold, and once that moment has passed nothing is held (`409` `ALLOCATION_CONFLICT`, `TOTAL_HOLD_CAP_REACHED`). |
| RESERVED | RESERVED | Consumer, `POST /v1/inventory/allocations` repeated for the same source and scope with a new idempotency key and a later `expires_at` | Only `expires_at` moves, and only later: never shortened. Extensions are limited in total, not in number: `expires_at` never moves past the source's first hold (the `requested_at` of the first hold of the same source, released holds included) plus the provider's maximum total hold (48 hours (2880 minutes) by default, set by provider configuration, never more than 30 days (43200 minutes)), and a later value is cut to that moment (`200` `ALREADY_RESERVED` with the cut value; QT-CHUNG-016, 2026-11-16; D-m12-202, 2026-12-08). Each call is held to the maximum hold window counted from its receipt, otherwise `422` `EXPIRES_AT_LIMIT_EXCEEDED` and nothing changes. A line already past its `expires_at` is never extended or revived (`409` `ALLOCATION_CONFLICT`, no `details`); once it is released, a new reserve places a new hold with a new `requested_at`, cut at the same moment. M12-QT-005 (4), 2026-11-16. |
| RESERVED | CONFIRMED | Warehouse | Warehouse starts picking the order. The consumer has no command for this transition. |
| CONFIRMED | ISSUED | Warehouse | A sales issue document linked to exactly this allocation is applied. Terminal. |
| RESERVED | RELEASED | Consumer, `POST /v1/inventory/allocations/release` | Only lines created by the calling service principal, and only while the hold has not expired. |
| RESERVED | RELEASED | Warehouse | Warehouse release with a reason. |
| RESERVED | RELEASED | Provider expiry worker | `expires_at` has passed. REST reads RELEASED. An M3-owned allocation actually released at its applied total hold cap emits `ops-core.inventory.allocation-total-hold-cap-released.v1` after commit. |
| CONFIRMED | RELEASED | Warehouse | Warehouse release with a reason. Not available to the consumer. |

## Blocked Transitions

| From | To | Reason |
| --- | --- | --- |
| ISSUED | RELEASED | Goods already left the warehouse; reversing an issue is a warehouse document, not a release. |
| ISSUED | CONFIRMED | Terminal state. |
| ISSUED | RESERVED | Terminal state. A reserve call for a source whose allocation of the same principal is issued is answered `409 ALLOCATION_CONFLICT`, with or without a new idempotency key; an issued allocation of another principal is answered `409 INSUFFICIENT_STOCK`. |
| RELEASED | RESERVED | A new reserve call creates new allocations; a released row is never reopened. |
| RELEASED | any | Terminal state. A second release is `409 ALLOCATION_NOT_HELD`. |
| CONFIRMED | RELEASED (consumer) | The warehouse committed part of the order; releasing the rest would leave half an order held. `releaseInventoryAllocationV1` answers `409 ALLOCATION_CONFLICT` and releases nothing. |
| RESERVED | ISSUED | An issue document can only consume a CONFIRMED allocation, because a RESERVED one may expire between drafting and applying the document. |
| Any state | Consumer-directed ledger write | Warehouse issue and internal carton-to-box ledger entries are owned by ops-core. |

## Notes

- Expiry applies to RESERVED only. CONFIRMED never expires on its own, and expiry always ends in RELEASED.
- The expiry worker releases a RESERVED line at its `expires_at`, and an extension never moves that past the source's first hold plus the provider's maximum total hold (48 hours by default, QT-CHUNG-016, D-m12-202). A line cut to that moment is released there, within about a minute (the worker sweeps every minute). A line extended past that moment before this provider build, or before the total was configured lower, keeps its later `expires_at`, because a hold is never shortened. A CONFIRMED line has no expiry and is not affected. The expiry worker records the reason of the actual release. For M3 allocations released at the applied cap, the dedicated event carries `ALLOCATION_TOTAL_HOLD_CAP_REACHED` and REST reads RELEASED.
- When a box hold requires an eligible carton to be opened, ops-core commits the paired carton decrease and box increase with the hold. A later release or expiry returns the opened boxes to available stock.
- Expiry is not distinguishable from an operator release or a consumer self-release through `status` alone; all three read RELEASED.
- A RESERVED line whose `expires_at` has passed but which the expiry worker has not swept yet cannot be released by the consumer (`409 ALLOCATION_NOT_HELD`); the worker releases it. A repeat reserve for it is `409 ALLOCATION_CONFLICT` without `details`, never an extension: reserve again with a new key once the worker released it, which places a new hold with a new `requested_at`, cut at the source's first hold plus the maximum total hold.
- ISSUED adds no field to `external-inventory-allocation.schema.json`: a consumer reading an ISSUED row sees the same fields as before, with `confirmed_at` set.
- A consumer that receives `ALLOCATION_CONFLICT` from reserve cannot tell "hold ended" from "already issued" by code: it reads `GET /v1/inventory/allocations?sourceObjectId=` once. An `ISSUED` row means stop; no row in a holding state means the hold ended (expired, or released by the warehouse or by the consumer's own release call).
- Consumers must tolerate an unknown status value (see `enums/ops/inventory-allocation-status.yaml`).
