# Invexiqs Developer API v1

Use the API from a configured non-production workspace during validation. The workspace administrator can issue, rotate, and revoke credentials from Settings → Developer API after the warehouse is enabled for the pilot. Keys expire after 90 days. Copy a newly issued token before leaving that screen and keep it in the caller's secret store.

Requests use the `Authorization: Bearer <token>` header. A key belongs to one active warehouse and carries only the scopes selected at issue. The API allows up to 60 requests per key per minute. Disabling the warehouse feature, deactivating the issuing account, or revoking the key removes access.

| Method and path | Scope | Result |
|---|---|---|
| `GET /api/v1/inventory` | `inventory:read` | Active SKU, stock unit, usable and reserved units, available units, and sellable pack equivalents |
| `POST /api/v1/receipts` | `inventory:receive` | Canonical posted lot identifier and stock units for a packaged receipt |
| `GET /api/v1/events` | `events:read` | Posted stock movement IDs, timestamps, source, product and quantity delta |

Read pages accept `limit` from 1 to 100 and an opaque `cursor` from the previous response's `next_cursor`. Inventory is ordered by product ID. Event pages move from the newest committed movements toward older ones. Clients can deduplicate audit records by event ID. Pack equivalents divide usable, unreserved stock by the configured factor and round down to whole packs. Physical sealed-package availability requires separate handling.

## Posting a receipt

Send `Content-Type: application/json` and a UUID in `Idempotency-Key`. Persist that UUID with the source operation and reuse it on retries. Supplying another payload for the same request yields a conflict. The receipt uses the same stock, permissions, lot, serial and bin checks as a warehouse receipt.

| Field | Value |
|---|---|
| `product_id`, `lot_number` | Active warehouse product UUID and lot label |
| `quantity` | Positive quantity as a decimal string. Stock quantities use whole units. Explicitly configured fractional package entries must convert to whole stock units. |
| `cost_at_receipt`, `cost_basis` | Decimal amount string with up to four places. Basis is `stock` by default or `package` for package receipts. |
| `package` | Optional object with conversion `id` and the expected decimal `factor`. This preserves the selected conversion in the posted record. |
| `bin_id`, `supplier_id`, `expiration_date`, `serial_numbers` | Optional inventory details subject to existing rules |

Response errors contain `error.code` and `error.message`. Check the HTTP status before retrying. A successful write represents a committed transaction. Requests can return 400 for invalid inputs, 401 for an unusable key, 403 for insufficient scope, 409 for a conflict, or 429 for rate limits. No endpoints expose provider credentials.

## Pilot activation and troubleshooting

This module uses the `developer_api` row in `warehouse_upgrade_flags` for the selected local warehouse. Run the documented local migrations before enabling it. The existing Supabase service credential stays on the server. The browser receives only the administrator-issued API token at creation or rotation.

The feed is for audit browsing. Shopify and WooCommerce retain their own worker leases, provider behavior and connection settings. Calls on this API authenticate the Invexiqs warehouse and do not bind, provision, or claim an external marketplace connection.
