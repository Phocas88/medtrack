# Invexiqs rollout and recovery

Use this runbook with the launch and provider acceptance checks in `COMMERCIAL_READINESS.md`.

## Before promoting a deployment

1. Use a dedicated Supabase staging project and staging provider accounts. Verify the actual migration history/schema before applying forward migrations. Never replay destructive historical migrations 00000 or 00003 on an existing database.
2. Back up the production database with the provider's supported backup/export tooling and record the recovery point. Supabase Storage object contents require their own backup; a database dump alone does not preserve uploaded documents.
3. Restore into an isolated project before making a production change. Disable outgoing workers and provider credentials in the restored environment until test-mode accounts are configured. Do not accidentally run restored live accounting/payment/shipping credentials.
4. Apply unapplied forward migrations through 00083 to staging in order. Check foreign-key/RLS policies, existing administrator accounts, trial dates, billing identifiers, legacy Shopify reconnection and revoked Zapier keys.
5. Run `npm test`, `npm run typecheck`, `npm run lint`, `npm run build` and the browser suite. Run `npm run test:staging` with the dedicated staging environment configuration described in the readiness report. The runner refuses the project referenced by the current public production deployment. The hosted runner creates test users, tenants, stock, orders and a document, then cleans them up. It never prints credentials or provider error payloads.
6. Exercise real test-mode Stripe checkout/duplicate clicks/plan changes/cancellation/failed payment; Supabase confirmation/invitation/recovery; Shopify install/link/import/publish/fulfillment/uninstall/privacy; Intuit authorization/refresh/revocation/invoice export; tenant-owned EasyPost connection, webhook registration, purchase timeout/recovery/tracker events; and Resend delivery/retry.
7. `vercel.json` runs the notifications and integration worker daily at 07:00 UTC. Set `CRON_SECRET` for the scheduler and `NOTIFICATION_API_KEY` for the notification worker. For shorter sync intervals, invoke `/api/cron/integrations` with the cron bearer credential from a supported scheduler.
8. Review provider mappings, currencies and taxes. QuickBooks export supports unpaid local warehouse-order USD invoices and does not record customer payments or post COGS journals. Shopify publishing replaces one location's available quantity with total Invexiqs availability less open commitments.
9. Verify actual Sentry alert delivery and an independent uptime monitor, then promote a reviewed deployment. Do not enable incomplete modules as part of the release.

## Alert checks

- Alert on repeated `/api/health` 503 responses and application error bursts. A healthy database response is not proof that email, OAuth or payments work.
- Alert on integration jobs in `failed`, or pending work older than 15 minutes. Inspect the administrator integration activity screen. Correct SKU/location/scopes/connectivity before retrying a failed job.
- Alert on `shipping_quotes.purchase_state='uncertain'`. Recovery must retrieve the original EasyPost shipment; never buy a second label to conceal an unresolved first purchase.
- Alert on unresolved accounting exports. Retry the same order/snapshot. A stable provider document number and request ID prevent normal retries from silently generating a different invoice. Exports unresolved for more than 24 hours require accountant reconciliation before another creation attempt.
- Monitor unsent notifications and email-provider errors. Provider idempotency has finite retention; prolonged outages require reviewing provider delivery records before bulk resending.
- Monitor missed scheduler invocations and verify token/configuration rotation without exposing secret values in logs.

## Recovery rules

- Re-run a stock operation using the original request UUID after a lost response; do not generate a new operation ID until the prior outcome is known.
- An integration worker lease expires after two minutes. Another worker can recover it. Revision changes during a stock publish keep the job pending for another pass.
- For a timed-out label purchase, retry recovery on the same shipment/order/rate. A second purchase is intentionally refused while the outcome is uncertain.
- Disconnecting Shopify removes embedded identity links and queued work and disables stock publishing. Reconnection and publishing are explicit actions. Shop redaction also removes mappings and challenges.
- Revoking QuickBooks access preserves exported invoice references and immutable snapshots for reconciliation. Changing companies is blocked until mappings/exports have been deliberately reconciled.
- Restore tests must check tenant isolation, role restrictions, billing state, stock totals, document contents/access and worker configuration before any outgoing work resumes.

## Invexiqs Suite Add-ons

Apply the unapplied forward migrations through 00083 before serving the updated app. The **Invexiqs Suite** workspace shows each optional subscription and links to the included WMS workflow. Add-on access requires an eligible WMS subscription and a current subscription for that product. Each add-on includes a setup checklist based on the workspace’s saved activity.

The public demo and Harborline test sign-in launch individual workspaces seeded from the same sample data. Exit expires that workspace immediately. Expired workspaces are removed by the scheduled notifications job.

- **Billing** uses a separate Stripe subscription for each add-on through the existing WMS billing customer. For verification, create six recurring Stripe test prices such as USD $1 per month and configure their `STRIPE_PRICE_ADDON_*` variables in staging. Use a test Stripe customer, signing secret, and customer portal to verify checkout, activation, renewal, failed payment, and cancellation. Production checkout requires separately approved live prices.
- **Purchasing** uses Supabase Auth supplier invitations. Allow the `/auth/reset` redirect and verify supplier isolation and email delivery. Submit an order through two approvers, receive part of the order, and check that invoice approval stops when billed quantities exceed receipts. Verify that accounting export includes the approved invoice lines.
- **Analytics** schedules daily and weekly CSV snapshots. Configure `RESEND_API_KEY` and a verified sender for email delivery. Check the saved report, attachment, and the recipient’s private report download. Warehouse filters use the location recorded when each movement is posted. Older movements without a recorded location appear as unassigned when grouping all warehouses.
- **Commerce** supports wholesale terms, invoices, recorded payments, and return credits. Use a WooCommerce test store to verify the **Order updated** webhook, product and variation mappings, available stock, and tracking writeback. **Sync Now** processes up to five ready jobs for the selected store. The order metadata field `invexiqs_tracking_numbers` stores tracking references for WooCommerce or a tracking extension to display.
- **POS** uses a store-owned Stripe Terminal account. In a test workspace, connect a supported simulated or physical reader with a restricted test key. The key needs Terminal reader access, PaymentIntent access, charge reads, and refund access. Verify approval, cancellation, replay, refund, and drawer closeout before connecting a live reader.
- **Shipping** uses EasyPost rates for parcels. For LTL, connect a ShipStation freight provider account and use a `TEST_` key with access to that account for sandbox verification. Verify quote selection, pickup booking, bill of lading, and access to delivery proof. If a booking times out, check the provider before clearing the attempt for retry. [ShipStation freight booking](https://docs.shipstation.com/apis/shipengine/docs/freight/freight-quote-book)
- **Manufacturing** supports released multilevel bills of materials, work-center capacity, partial runs, scrap, rework, and actual costing. Verify the bill stays pinned when a new revision is released and reconcile consumed components, finished lots, and quarantined rework. The company-wide material plan shows expected demand. Each revision work order issues components and posts output at its work center warehouse.
