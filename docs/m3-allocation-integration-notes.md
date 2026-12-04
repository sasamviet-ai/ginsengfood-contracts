# M3 <-> ops-core allocation: integration notes

Audience: the `ginsengfood-business-platform` (M3) owner and the ops-core owner. These are integration notes, not a new contract surface: the binding definitions are `reserveInventoryAllocationV1` and `releaseInventoryAllocationV1` in `openapi/ops-core/inventory.v1.yaml`, the x03b schemas, `enums/ops/inventory-allocation-status.yaml` and `state-machines/ops/allocation-state.md`. Where a note here and a schema disagree, the schema wins and this file is wrong.

Scope of the change these notes belong to: the allocation write surface becomes two commands (hold and self-release) plus a fourth status, `ISSUED`. See `CHANGELOG.md` (Unreleased, "additive, coordinated") and `compatibility/consumer-compatibility-matrix.md` for the deliberate exception to "business-platform must not mutate inventory".

## 1. Order identity: how M3 produces `source_object_id`

ops-core stores `source_object_id` exactly as received and requires only a non-nil UUID. It never derives or validates it, so the consumer owns the identity rules (EXT-OD-02). M3 order ids are numeric (BIGINT), so M3 derives a UUID from the order id deterministically instead of storing a second identifier.

**Rule.** For a hold with `source_object_type = EXTERNAL_ORDER`:

```
source_object_id = UUIDv5(ORDER_SOURCE_NAMESPACE_UUID, "order:" + orderId)
```

- ORDER_SOURCE_NAMESPACE_UUID = `f13ae28e-7225-4364-83ff-0d55cccf8cb7`
- This namespace is a published constant, not a secret. It was generated once as a random (version 4) UUID on 2026-11-11 and is fixed for the life of the v1 contract. Changing it changes every derived `source_object_id`, so holds already placed could no longer be found, listed or released: never rotate it.
- UUIDv5 is the RFC 4122 section 4.3 algorithm: SHA-1 over the 16 namespace bytes followed by the UTF-8 bytes of the name, first 16 bytes of the digest, version nibble set to 5, variant bits set to 10.
- `orderId` is the canonical decimal text of the M3 order id: digits only, no sign, no leading zeros, no separators, no padding. The name is the ASCII prefix `order:` followed by that text, so the same order always yields the same UUID and it can be recomputed after any incident without a lookup table.
- The derivation is the consumer's identity function. The phrase "never synthesized" in the allocation schemas forbids deriving the id from unstable or positional data (order header plus SKU plus ordinal, a hash of mutable fields, the allocation id). A fixed encoding of a stable order id is not that.

**Test vectors** (an implementation must reproduce them exactly; `contract-tests/x03b/external-allocation-write-v1.contract.test.mjs` recomputes them):

| name | UUIDv5 |
| --- | --- |
| `order:1` | `3cec2522-d110-55a0-8eac-2a898257d3ca` |
| `order:123456` | `5d65e4a9-b171-599d-ac58-c4308320bf1d` |
| `order-item:1` | `39070d13-8ab5-5bc6-8f86-69cd65695c47` |
| `order-item:123456` | `42fbced9-2551-5195-8b83-8c789629ef73` |

**One source holds one scope.** A source id can hold only one SKU, one warehouse, one unit and one quantity: asking again with the same id and a different scope is answered `409 INSUFFICIENT_STOCK`, not a second hold. An order with several lines therefore needs one `EXTERNAL_ORDER_ITEM` source per line, not one `EXTERNAL_ORDER` source per order. For lines, use the same namespace with a name built from the stable M3 order-item id, for example `order-item:<orderItemId>` with the same canonical decimal rule. The two `order-item:` vectors above were computed independently by the provider and by M3 on 2026-11-12 and agree; M3 pins them in its own tests. The contract still only requires a stable UUID per line, never one built from a position in the order, so a consumer that keeps its own stable per-line name is conformant; the `order-item:` name is the one both sides use today.

## 2. Calling the two commands

Example key shapes (not part of the contract): `m3:rsv:<orderId>:<n>` for hold and `m3:rel:<orderId>:<n>`. The contract fixes only the charset and length of `X-Idempotency-Key`: 1 to 200 characters of letters, digits and `: - _ .`. One key per intent; reuse the same key (and the same body) for every retry of that intent, never a new key for the same intent, because a new key for the same source can hold twice. A key belongs to the service principal that first used it (another principal gets `403`). The scope differs by command: for reserve it is the source (the same key with another source is a new command; the same key and source with a different body is `422`, and the body fingerprint includes `expires_at`, so a retry must resend the original `expires_at` unchanged); for release it is the key alone (the same key with another source is `422`). A repeat reserve for the same source and scope with a new key and a later `expires_at` extends the hold: its RESERVED lines move to the new `expires_at`, and an earlier or equal `expires_at`, or none, changes nothing, so a hold is never shortened. Extensions are limited in total, not in number: an extension never moves `expires_at` past the hold's `requested_at` plus the provider's maximum total hold (section 7: 7 days (10080 minutes) by default, set by provider configuration, never more than 30 days (43200 minutes)). A later `expires_at` that passes the window check is cut to that moment: the answer is still `200` `ALREADY_RESERVED` and its lines carry the cut `expires_at`, so read `allocations[].expires_at` of the answer and never assume the value you sent. A hold already at that moment is not moved; the expiry worker releases it there, and an order not confirmed by then is handled like any expired hold (QT-CHUNG-016, 16/11/2026; D-m12-168, 02/12/2026). Each call, an extension included, is held to the maximum hold window counted from its own receipt (section 7); a later `expires_at` is `422` `EXPIRES_AT_LIMIT_EXCEEDED` and the hold stays as it was. The original key keeps replaying the original answer, with the original `expires_at`. A hold already past its `expires_at` is never extended or revived: until the expiry worker releases it, a repeat call with a new key is `409` `ALLOCATION_CONFLICT` without `details`. Once it is released, a reserve for the same source with a new key is a first reserve again: when it holds, it places a new hold with a new `requested_at`. (M12-QT-005 (4), 16/11/2026; before it, a repeat reserve never moved `expires_at`.)

| Call | Answer | Meaning | What the consumer does |
| --- | --- | --- | --- |
| reserve | `201` `RESERVED` | New hold created | Store `allocation_id` of each line. |
| reserve | `200` `ALREADY_RESERVED` | An equivalent hold of this principal already exists; nothing created. A later `expires_at` sent with a new key extended its RESERVED lines to that value, or to the hold's `requested_at` plus the maximum total hold (7 days by default) when that comes first (never shortened) | Same as `201`; keep the `expires_at` of this answer as the hold's expiry (it can be earlier than the value you sent), unless it is the replay of an older key (a replay repeats the original answer, so its `expires_at` may predate a later extension). |
| reserve | `409` `INSUFFICIENT_STOCK` | One code for five causes: short stock, lots blocked, different scope held for this source, source held by another principal (any state, `ISSUED` included; the holder is never disclosed), more than 20 lots | Do not show "out of stock"; call `POST /v1/availability/check` for the reason. |
| reserve | `409` `ALLOCATION_CONFLICT` | The hold of this key is no longer held (expired, or released by the warehouse or by your own release call), or the source was already `ISSUED` for an allocation of your own principal, or (new key, same source and scope) your hold is past its `expires_at` and the expiry worker has not released it yet; no `details` in any of these cases | Read `GET /v1/inventory/allocations?sourceObjectId=` once. An `ISSUED` row of your own: stop, never reserve it again. No holding row: the hold ended (expired, or released by the warehouse or by your own release call), send a new key if the order is still live. A `RESERVED` row past its `expires_at`: the hold expired and is waiting for the expiry worker; wait about a minute and reserve again with a new key. |
| release | `200` `RELEASED` | Every RESERVED line of this principal for the source was released | Order is free of the hold. A replay with the same key returns the same body. |
| release | `409` `ALLOCATION_NOT_HELD` | Already released, or expired and waiting for the expiry worker | Treat as success: nothing is held. |
| release | `409` `ALLOCATION_CONFLICT` | The warehouse already confirmed or issued stock of the source (nothing released), or the allocation changed mid-call | Do not loop. Read `GET /v1/inventory/allocations?sourceObjectId=` once; `CONFIRMED` or `ISSUED` means the warehouse owns it, contact the warehouse. |
| release | `404` `NOT_FOUND` | This principal holds nothing for the source (an unknown source and another principal's source look the same) | Treat as nothing to release; check the id derivation if unexpected. |
| reserve | `422` `VALIDATION_FAILED` | Bad, missing or over-long key; the key already used for this source with a different body (`expires_at` included); bad body field; `details[]` names it | Fix the request; do not retry unchanged. |
| release | `422` `VALIDATION_FAILED` | Bad, missing or over-long key; the key already used for a different source; bad body field; `details[]` names it | Fix the request; do not retry unchanged. |
| either | `403` `FORBIDDEN` | Missing permission or audience, a token without subject, or a key first used by another service principal | Do not retry; check the credentials and that keys are never shared between principals. |
| either | `429` `RATE_LIMITED` | The `ExternalAllocationWrite` bucket (5 per second, burst 10) is empty, or a call with the same key is still running (`Retry-After: 1`), or temporary contention on the same source or stock that outlasted the provider's own retries (`Retry-After: 1`, no `details`) | Not out of stock, nothing changed. Wait `Retry-After`, repeat with the same key and the same body (see "Retrying a 429" below). |

The consumer cannot confirm or issue an allocation, and cannot release a `CONFIRMED` one.

Send an `X-Correlation-Id` on every call and log it with the answer: the `X-Correlation-Id` rules are in `docs/correlation-audit-standard.md` (at most 128 characters of letters, digits and `: _ . -`; a malformed value is replaced by a generated one, never rejected, and the id in effect is echoed in the response header and body). Cache the access token in memory until its `expires_in` elapses instead of asking for a token per call (10 token requests per minute per IP); never write it to a log or to disk.

### Retrying a 429

One code, `RATE_LIMITED`, three causes: the bucket is empty, a call with the same key is still running, or temporary contention (the provider's database transaction was rejected because of concurrent activity on the same source or stock and its own retries, 6 attempts in a few hundred milliseconds, ran out). The contention case has the message "The request could not be completed because of concurrent activity. Retry later with the same X-Idempotency-Key." and no `details`; the message is a hint, not part of the contract. Handle all three the same way:

1. It is not "out of stock" and nothing changed: the transaction did not commit, so the idempotency key is reusable. Never show a customer an out-of-stock message for a `429`.
2. Wait at least `Retry-After` seconds (1), then send the same call with the same `X-Idempotency-Key` and the same body (`expires_at` included). A new key for the same intent can open a second hold on reserve, or a second release.
3. Retry up to about 5 times in total, with a growing pause and some jitter so competing callers do not retry in step. This is `max_retries: 5` of `x-retry-policies.ExternalIdempotentReplay` in `inventory.v1.yaml`: a recommended ceiling, not a cap the provider enforces. Replaying the same key and the same body is always valid, also after a lost response or a timeout, and the same rule applies to release.
4. If it is still `429` after that, treat the outcome as UNKNOWN: neither held nor refused. Do not report out of stock, do not mint a new key; keep the intent open, repeat later with the same key and body, or resolve it by reading `GET /v1/inventory/allocations?sourceObjectId=` once (your own rows only).

Before the provider change that introduced the contention answer, the same situation was reported as `409 INSUFFICIENT_STOCK` on reserve and `409 ALLOCATION_CONFLICT` on release, which a consumer could only read as "no stock" or "do not retry". Those two `409` answers now mean a real shortage, an issued source, or an ordinary state conflict.

### The closed table of `details[].reason`

`error.details` is an optional array of `{ "field"?, "reason" }` items (`$defs/Detail` in both error schemas; closed, no other key, never an empty array). It appears on exactly two answers of these commands, and on no other: the `409 ALLOCATION_CONFLICT` of a reservation quota refusal, and a `422 VALIDATION_FAILED`. No `409` of the release command carries `details`, and a `429` never does. The stable tokens below are contract values and never change wording; the machine-readable copy is `x-detail-reasons` in `external-allocation-reserve-error.schema.json` and `external-allocation-release-error.schema.json`.

| Command | Status and `code` | `field` | `reason` | Meaning |
| --- | --- | --- | --- | --- |
| reserve | `409` `ALLOCATION_CONFLICT` | omitted | `HOLD_LIMIT_REACHED` | The principal already has the maximum number of active holds (one hold = one `source_object_id`; RESERVED and not expired, or CONFIRMED). Nothing reserved, the key stays reusable: send the same request again after holds were released or expired. |
| reserve | `409` `ALLOCATION_CONFLICT` | `requested_quantity` | `HOLD_SHARE_LIMIT_REACHED` | The hold would take more than the allowed share of the physical stock of that SKU, warehouse and unit. Not a shortage; same handling as above. |
| reserve | `422` `VALIDATION_FAILED` | `requested_quantity` | `REQUESTED_QUANTITY_LIMIT_EXCEEDED` | `requested_quantity` is above the per-line limit. Send less or split the line; do not retry unchanged. |
| reserve | `422` `VALIDATION_FAILED` | `expires_at` | `EXPIRES_AT_LIMIT_EXCEEDED` | `expires_at` is later than the maximum hold window after the call, an extension included (an existing hold then stays as it was). Send an earlier `expires_at`. |
| reserve, release | `422` `VALIDATION_FAILED` | `X-Idempotency-Key` | `IDEMPOTENCY_KEY_REUSED` | The key was already used for a different request: reserve, the same source with a different body (`expires_at` included); release, a different source. Use a new key for a new intent. |

Rules:

- Every other `reason` on a `422` is free text from input validation, for example `sku_id is required.` for a body field; the wording for an `X-Idempotency-Key` that is missing, too long or has bad characters may be Vietnamese. It is free text, not contractual, and can change without notice: handle a `422` by `field` and status (fix the request, never retry unchanged), never by matching the text. The fields that can appear this way: for reserve `source_object_type`, `sku_id`, `warehouse_id`, `source_object_id`, `source_object_no` (too long, or not displayable text), `uom_code`, `requested_quantity`, `expires_at` and `X-Idempotency-Key`; for release `source_object_type`, `source_object_id` and `X-Idempotency-Key`.
- `ALLOCATION_NOT_HELD`, `ALLOCATION_CONFLICT` and `INSUFFICIENT_STOCK` are `error.code` values, not reasons. The provider's internal markers behind some of them (for example "already issued by the warehouse" or "committed by the warehouse") are never on the wire: those answers have no `details`.
- Outside these two commands, `GET /v1/inventory/allocations` answers `422` with `field` `sourceObjectId` and `reason` `SOURCE_OBJECT_ID_REQUIRED` when a request omits the filter once the provider flag that makes it mandatory is on (off by default; the CHANGELOG says when it is switched on). That answer belongs to the shared read error schema, which this table does not close; always send `sourceObjectId`.
- The limits behind the quota refusals are never echoed in any answer.

### Reserving in boxes

Send the exact requested unit in `uom_code` (D-m12-151). For `hộp`, ops-core takes eligible loose boxes first. It opens only the whole eligible cartons needed for the remaining quantity, in allocation order with FEFO within each group. For each carton, ops-core uses authoritative packaging records linking the box contents and captured factor to the stock. The current catalog factor describes current packaging. Pre-existing stock uses its captured factor. A receipt in cartons alone is insufficient to open them without proof of the contents and lot trace.

Ops-core commits both inventory ledger entries and the hold together. The entries reduce the carton count and add the corresponding boxes with the stock's source lot trace. A failed hold rolls back both entries, and an idempotent replay returns the prior result without converting stock again. All allocation lines are in the requested unit. Release or expiry returns boxes from an opened carton to available stock in boxes. Stock-balance snapshots show quantities by recorded UOM, and the sellable quantity in `hộp` comes from `POST /v1/availability/check`.

The paired example starts with eight eligible loose boxes and one eligible carton whose captured factor is ten. A request for `15.000 hộp` holds eight loose boxes and seven boxes from the opened carton. Three boxes remain available. On release, all eighteen boxes are available. The request and response use the existing wire shapes. [Reserve request](../examples/api/x03b/allocation-reserve.request.json) · [Reserve response](../examples/api/x03b/allocation-reserve.response.json)

## 3. Status values the consumer must tolerate

`GET /v1/inventory/allocations` returns `status` in `RESERVED`, `CONFIRMED`, `ISSUED`, `RELEASED`. `ISSUED` is new, so a parser written against the three-value schema from 2026-09-21 must accept it and, in general, any value it does not know, without mapping it to another status. `ISSUED` adds no field: the row looks like a `CONFIRMED` one. Expiry, warehouse release and consumer self-release all read `RELEASED`.

The snapshot lists only allocations created by the calling service principal; rows of another principal are not visible. `allocated_quantity` is written without trailing zeros there (`"5"`), while reserve and release lines always carry three decimals (`"5.000"`): compare quantities as decimals, never as strings between the two.

## 4. Cap-release webhooks and source reconciliation

The expiry worker queues `ops-core.inventory.allocation-total-hold-cap-released.v1` only when it actually releases an M3-owned allocation at the applied total hold cap. The outbox record commits with the release and delivery starts after commit. The signal covers the allocation named by `allocation_id`. Ordinary expiry, manual release, consumer self-release and issue keep their current behavior.

Deduplicate delivery by `eventId`. Several allocations may share `(source_object_type, source_object_id)` and emit separate events. Re-read all current rows for the source using `GET /v1/inventory/allocations?sourceObjectId=...` with `INVENTORY_ALLOCATION_VIEW` and the bulk-read audience. Apply the M3 cap handling once for the affected source and keep the other valid holds. M3 routes the affected source to its cap-resolution flow and stops automatic holds for it. Periodic reads also detect that a hold ended when a delivery is missed. REST status alone does not identify the reason for a release.

Use `POST /v1/availability/check` for the current sell decision. [Event schema](../events/ops-core/inventory/allocation-total-hold-cap-released.v1.json) · [Fixture](../contract-tests/fixtures/allocation-total-hold-cap-released.v1.fixture.json) · [Webhook transport](webhook-transport.md)

## 5. Review checklist before the provider turns the new surface on in a shared environment

1. M3 parser accepts `ISSUED` and unknown `status` values.
2. M3 derives `source_object_id` with the rule above and reproduces both vectors.
3. M3 cancellation flow calls release, treats `ALLOCATION_NOT_HELD` and `404` as done, and routes `ALLOCATION_CONFLICT` to the warehouse instead of re-reserving.
4. M3 never builds a new idempotency key for a retry of the same intent, and treats every `429` on these two commands as retry-with-the-same-key-and-body, never as out of stock.
5. M3 pins a contracts revision that contains these files.

## 6. The service principal of M3: audiences and permissions

`POST /v1/service-tokens` carries only `client_id` and `client_secret`: there is no audience, scope or permission parameter. The principal decides. The permissions granted to it decide which audiences (`aud`) the token carries, and every operation requires its own audience (`x-audience`) and its own permission (`x-permission`). A call whose token lacks either is `403 FORBIDDEN`, however right the rest of the request is. A principal and its credentials belong to one ops-core environment: credentials of one environment mean nothing in another, and an idempotency key belongs to the principal that first used it (another principal gets `403`).

M3 calls operations of three audiences, so its one principal per environment must hold at least one permission for each:

| Audience (`aud`) | The token carries it when the principal holds | Operations behind it (permission) |
| --- | --- | --- |
| `ginsengfood-ops-core-external-availability-v1` | `SELLABLE_CHECK` or `SELLABLE_STATUS_VIEW` | `checkAvailabilityV1` (`SELLABLE_CHECK`), `getSellableStatusV1` (`SELLABLE_STATUS_VIEW`) |
| `ginsengfood-ops-core-external-bulk-read-v1` | any one of `SKU_CATALOG_VIEW`, `RECALL_CASE_VIEW`, `RECALL_HOLD_VIEW`, `INVENTORY_BALANCE_VIEW`, `INVENTORY_ALLOCATION_VIEW`, `WAREHOUSE_VIEW`, `WAREHOUSE_RECEIPT_VIEW`, `SELLABLE_STATUS_VIEW` | `listInventoryAllocationsV1` (`INVENTORY_ALLOCATION_VIEW`), `listStockBalancesV1` (`INVENTORY_BALANCE_VIEW`), `listWarehousesV1` (`WAREHOUSE_VIEW`), `listWarehouseLocationsV1` (`WAREHOUSE_VIEW`), `listWarehouseReceiptsV1` (`WAREHOUSE_RECEIPT_VIEW`), `getSkuV1` (`SKU_CATALOG_VIEW`), `getSkuOperationalStatusV1` (`SELLABLE_STATUS_VIEW`), `getRecallCaseV1` (`RECALL_CASE_VIEW`), `getSaleLockV1` (`RECALL_HOLD_VIEW`) |
| `ginsengfood-ops-core-external-allocation-v1` | `INVENTORY_ALLOCATION_CREATE` only | `reserveInventoryAllocationV1` (`INVENTORY_ALLOCATION_CREATE`), `releaseInventoryAllocationV1` (`INVENTORY_ALLOCATION_CREATE`) |

Two things that are easy to get wrong. The allocation audience is never inferred from a read permission: it is separate on purpose, so a token that can read stock cannot hold it. And listing allocations is a read: `listInventoryAllocationsV1` needs `INVENTORY_ALLOCATION_VIEW` and the bulk-read audience, not the allocation audience, so a principal that only holds `INVENTORY_ALLOCATION_CREATE` can reserve and release but cannot read its own holds back. The warehouse permission `INVENTORY_ALLOCATION_RELEASE` is never granted to a service principal; release uses `INVENTORY_ALLOCATION_CREATE`.

The provider caps the permissions of the M3 sales principal at ten, the approved ceiling (a grant outside it is refused and never reaches the token): `SELLABLE_CHECK`, `SELLABLE_STATUS_VIEW`, `SKU_CATALOG_VIEW`, `RECALL_CASE_VIEW`, `RECALL_HOLD_VIEW`, `INVENTORY_ALLOCATION_CREATE`, `INVENTORY_ALLOCATION_VIEW`, `INVENTORY_BALANCE_VIEW`, `WAREHOUSE_VIEW`, `WAREHOUSE_RECEIPT_VIEW`. Operations whose permission is outside the ten answer `403` to this principal, for example `listInventoryLedgerV1` (`INVENTORY_LEDGER_VIEW`), `listStockAlertsV1` (`STOCK_ALERT_VIEW`), `getPublicSkuV1` (`PRODUCT_PUBLIC_VIEW`), the recipe, formula, BOM and activation reads, and every operator operation.

Open point: the ten is today's default. Whether `SELLABLE_STATUS_VIEW` and `WAREHOUSE_RECEIPT_VIEW` stay in it is not decided, and provider configuration can narrow the ceiling to eight. Until it is decided, M3 must not depend on `getSellableStatusV1`, `getSkuOperationalStatusV1` or `listWarehouseReceiptsV1`; `checkAvailabilityV1` and every call of the three groups above that use the other eight permissions are not affected.

## 7. Provider limits: current defaults and guaranteed minimums

The refusals of "The closed table of `details[].reason`" come from limits that are provider configuration (section `ExternalApi:AllocationHoldLimits`), not from the wire: no request or response field carries them and no answer echoes them. No wire field and no status code is added by publishing them here. They are active as soon as the reserve route is, with no flag. These are the values the provider uses today when nothing overrides them (`x-provider-limits` in `inventory.v1.yaml` carries the same numbers):

| Setting | Current default | What it limits | Refusal |
| --- | --- | --- | --- |
| `MaximumActiveHoldsPerPrincipal` | 4800 | Active holds of one principal; one hold is one `source_object_id` (RESERVED and not expired, or CONFIRMED). | `409` `ALLOCATION_CONFLICT`, `HOLD_LIMIT_REACHED` |
| `MaximumShareOfOnHandPercent`, `ShareFloorQuantity` | 80% and 50 | What one principal may hold of one SKU in one warehouse and one unit, its other active holds included: the larger of 80% of the physical on-hand stock and 50 units. The floor lets small stock (5 boxes) sell its last box. | `409` `ALLOCATION_CONFLICT`, `HOLD_SHARE_LIMIT_REACHED` |
| `MaximumRequestedQuantityPerLine` | 1000 | `requested_quantity` of one reserve call, that is one line or one order. | `422` `VALIDATION_FAILED`, `REQUESTED_QUANTITY_LIMIT_EXCEEDED` |
| `MaximumHoldWindowMinutes` | 1560 minutes (26 hours) | How far ahead `expires_at` may be, counted from the moment the provider receives the call; this applies to every call, an extension included. An omitted `expires_at` still means 30 minutes. | `422` `VALIDATION_FAILED`, `EXPIRES_AT_LIMIT_EXCEEDED` |
| `MaximumTotalHoldMinutes` | 10080 minutes (168 hours) | How long one hold may live in total, counted from its `requested_at` (the call that created it), extensions included. An extension past that moment is cut to it, and the expiry worker releases the hold there. | None: the extension is cut, `200` `ALREADY_RESERVED` with the cut `expires_at` |

The current defaults of the hold-number cap and of the hold window changed on 16/11/2026 (M12-QT-005 (4)): the window from 60 minutes to 26 hours, so that a hold lives as long as an M3 order is held (24 hours by default) with 2 hours to spare for clock drift, and the hold-number cap from 200 to 4800 (200 × 24, because holds now live about 24 times longer, so about 24 times more of them are active at once). Both are current defaults, and the guaranteed minimums below do not change. The total hold time was capped on 16/11/2026 (QT-CHUNG-016): before, extensions could keep a hold alive without end, holding stock that other orders need; now an extension never moves the `expires_at` of a RESERVED hold past its `requested_at` plus the maximum total hold (7 days by default), however many extensions it gets, and the expiry worker releases a hold cut to that moment within about a minute of it. A hold extended past that moment before this provider build, or before the total was configured lower, keeps its later `expires_at`, because a hold is never shortened; a CONFIRMED hold has no expiry and is not affected. The default total went from 48 hours to 7 days on 02/12/2026 (D-m12-168); it is set by provider configuration, with a hard ceiling of 30 days, and the hold window did not change. The expiry worker records the reason of the actual release. REST still reads RELEASED. Section 4 defines the reason carried by the M3 cap-release event.

The provider refuses to start with a nonsensical value, so the configured hold window is never below 30 minutes (the default window it must not undercut) and never above 48 hours (2880 minutes, `max_hold_window_config_ceiling_minutes`). The configured maximum total hold is never below the configured hold window and never above 30 days (43200 minutes, `max_total_hold_config_ceiling_minutes`), so a first reserve, held to the window, is never cut; only an extension can be. That is a rule about the provider's own configuration. What a consumer may rely on is the guaranteed minimum given below: a hold whose `expires_at` is at most 60 minutes after the provider receives the call is not refused for its window in any deployment a consumer is connected to. A longer `expires_at` is accepted only while the configured maximum of that environment is at least that long, which is a current default of the provider, not a guarantee. A deployment sets these per environment, so the live value of an environment can differ from the default in this table, but never below its guaranteed minimum.

### Which holds count against which limit

The first row of the table says one hold is one `source_object_id`. The behavior CHOSEN for SEC-14c (the provider change that follows the NM3-32c review, applied after the cutover) counts statuses as follows. The hold-number cap `HOLD_LIMIT_REACHED` counts distinct pairs of `source_object_type` and `source_object_id`, so M3, which sends `EXTERNAL_ORDER_ITEM`, has one hold per order line (one hold is one order line, not one order).

| Status of the allocation | Counts toward the hold-number cap (`HOLD_LIMIT_REACHED`) | Counts toward the on-hand share cap (80%, floor of 50) and every quantity sum | Stops counting when |
| --- | --- | --- | --- |
| RESERVED, not past `expires_at` | yes | yes | the warehouse confirms it (CONFIRMED), the consumer or the warehouse releases it, or `expires_at` passes |
| RESERVED, past `expires_at` | no | no | it is treated as released: the quantity is back in the available quantity |
| CONFIRMED | no after SEC-14c (today: yes) | yes | the warehouse issues it (ISSUED) or releases it; CONFIRMED never expires on its own |
| ISSUED | no | no (the stock left the held quantity) | terminal |
| RELEASED | no | no | terminal |

In words: after SEC-14c the hold-number cap counts only RESERVED and not past its `expires_at`. CONFIRMED (the warehouse accepted the order and started picking, so it does not expire) is subject only to the on-hand share cap and to every quantity sum, never to the hold-number cap. RELEASED, ISSUED and expired RESERVED count nowhere. **Today, in a build without SEC-14c, CONFIRMED still counts toward the hold-number cap**; the behavior of the table takes effect when the build that carries SEC-14c is deployed, and until then the hold-number cap is also spent by confirmed holds. Publishing this changes no wire field, no status code and no operation.

**The numbers a consumer may rely on are FIXED (14/11/2026, SEC-15 / M3-158, the M3 and ops-core owners).** They are the current defaults of the table, now guaranteed as minimums (`guaranteed_minimums` in `x-provider-limits`):

| Guaranteed minimum | Value | What the consumer may rely on |
| --- | --- | --- |
| Active holds per principal | 200 | At least 200 holds of one principal at once (one hold is one `source_object_id`) before `HOLD_LIMIT_REACHED`. |
| Hold window | 60 minutes | An `expires_at` up to 60 minutes after the provider receives the call is never refused for its window. |
| Share of on-hand stock | 80% and 50 | At least the larger of 80% of the physical on-hand stock and 50 units of one SKU in one warehouse and one unit before `HOLD_SHARE_LIMIT_REACHED`. |
| Quantity per reserve call | 1000 | A `requested_quantity` up to 1000 is never refused for its size. |

Every deployment a consumer is connected to is configured at or above each minimum. A value above its minimum may change without a change of this contract (a deployment may raise it). Going below a minimum is a contract change that the provider announces to the consumer before it deploys it, never a silent configuration change; a deployment found below a minimum is a provider defect. The guarantee covers the minimums only: a consumer that relies on more (a window above 60 minutes, a line above 1000) depends on the configuration of its environment and gets `422` when that is lower. M3's 24-hour order hold relies on the current default of 26 hours, not on a guarantee. The 7-day total is a current default as well, and the total hold time is not one of the guaranteed minimums. Never refused is not never cut: an extension past the hold's `requested_at` plus the maximum total hold is cut to that moment (section 2), so the line is covered until the `expires_at` of the answer, not the one sent. The 30-minute window used when `expires_at` is omitted is a current default, not one of these minimums.

Consumer rule: **fail closed on every limit refusal.** `HOLD_LIMIT_REACHED`, `HOLD_SHARE_LIMIT_REACHED`, `REQUESTED_QUANTITY_LIMIT_EXCEEDED` and `EXPIRES_AT_LIMIT_EXCEEDED` all mean that nothing was reserved and the line is not covered by a hold: do not sell the line as if it were held, do not report out of stock (stock may be intact), and do not mint a new key to try again. One exception: an extension refused with `EXPIRES_AT_LIMIT_EXCEEDED` leaves the existing hold as it was, so the line stays covered until that hold's current `expires_at`. A quota `409` may be sent again with the same key and body once holds were released or expired; a `422` needs a smaller `requested_quantity` or an earlier `expires_at`.

## 8. Quantities: whole numbers are not guaranteed

The provider stores stock, holds and the quantity blocks in columns `numeric(18,3)` with no whole-number constraint, so the quantity of a counted unit (`hộp`, `thùng`) can be fractional, up to three decimal places. For example `POST /v1/inventory/allocations` accepts a `requested_quantity` with up to three decimals, and a stock of 150.5 `hộp` is possible and is returned as it is, in `available_quantity` and `sellable_quantity` of `POST /v1/availability/check` and in the stock balances. The contract says only what the pattern says: a decimal string with at most three decimal places. It does NOT guarantee a whole number, for any unit.

The rule that a counted unit must be whole (KHO-Q1) is NOT applied by the provider today. A consumer must therefore be ready to receive a fractional quantity. A consumer that treats a fractional quantity as UNKNOWN_BLOCKED (as the current M3 consumer does) fails closed, which is a valid way to meet it. If the provider applies KHO-Q1 later, it will tell M3 before it does, as a contract change with notice; it will not start silently. No wire field, status code or operation changes here.

## 9. Two spellings that look alike: `item_type` and `warehouse_type`

`item_type` is `FINISHED_GOOD` (singular) in the stock balances (`item_type` is narrowed to that single value in v1), the inventory ledger and the allocations. `warehouse_type` is `FINISHED_GOODS` (plural) in the warehouse registry (`RAW_MATERIAL` or `FINISHED_GOODS`). They are different vocabularies for different things: `item_type` names an inventory item, `warehouse_type` names a kind of warehouse. Both strings stay as they are, with no change of value, so a consumer compares each one byte for byte against its own vocabulary and must never normalise one into the other (for example by stripping or adding the final S).
