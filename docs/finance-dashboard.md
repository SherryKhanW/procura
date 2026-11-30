# Finance, dashboard and validation

The finalized application builds on Wajeeh's invoice/payment work with completed finance safeguards, dashboard and validation. It is integrated separately from PR #3. No database migration or new runtime grants are required. Keep the existing schema, seed, approval procedure, payment trigger, and working `server/.env`.

## Finance workflow

Only Finance has invoice/payment API access. Finance opens **Invoices & Payments**, chooses a fully received PO without an invoice, and enters the vendor's invoice number, dates, actual quantities and unit prices. Every PO item must be included exactly once; duplicate or foreign items fail validation. Header, lines and the PO's `Invoiced` status commit together.

Invoice details compare every ordered item with its receipts and invoice values, including quantity and unit price. Missing, foreign and empty invoice lines are mismatches. Both per-line and overall results are supplied by the server. Search combines with **Paid/Unpaid** and **Match/Mismatch** filters. Search treats `%` and `_` literally.

The payment dropdown contains only unpaid invoices with a full match and no payment. Invoice details disable payment for mismatches or already-paid invoices. Finance can jump directly from a matched invoice to its preselected payment form. Payment history uses calendar dates and stored amounts.

The backend rechecks eligibility in a transaction. Writers lock the PO before its invoice and item records, using current locking reads for receipt totals. Two simultaneous submissions cannot create duplicate invoices or payments. Amounts are compared using integer cents, avoiding floating-point rounding. Payment insertion invokes the existing `trg_payment_three_way_match`; its known business errors return HTTP 400. The payment, invoice `Paid` status and PO `Closed` status commit together or all roll back.

The MS3 trigger checks complete quantity coverage and full payment amount. The application additionally requires the invoice unit price to match the stored PO unit price. The existing trigger remains installed and is not bypassed or rewritten.

Financial implementation: `server/src/procurement/finance.js`. Existing request/order/delivery operations remain in `repository.js`. No direct table deletion or schema-administration privileges are added.

## Home dashboard

`GET /api/dashboard` requires a signed-in supported employee. Request counts and request activity are restricted to the user's own rows unless the role already has `requests:read:all`.

- Open requests are Pending or Approved requests without a PO.
- Awaiting approval counts Pending requests in that same request scope.
- Open orders counts POs not yet Closed; shown to roles with order-read or existing dashboard permission.
- Invoice mismatches counts Unpaid invoices failing the complete match; shown only to existing dashboard-permitted roles.
- Recent activity includes only record categories the user can already read. Invoice/payment details appear only for Finance. Aggregate dashboard permission does not grant another role financial record access.

Cards link to accessible lists; Finance's mismatch card opens the combined Unpaid/Mismatch filter. Returning Home or pressing Refresh reloads current data. Activity displays record dates and current statuses, not an invented audit timestamp. Recent-activity links open module lists rather than exact records, and open-request/open-order cards do not apply a count-specific filter. PO delivery references are text; related-document deep links are not implemented.

## Offline checks

From the root, with the project's Node.js version and dependencies installed:

```sh
npm test
npm run build
```

There are 57 offline tests. Financial additions cover input validation, all financial routes' role boundaries, CSRF, filters, exact amounts, trigger-error translation, and session-derived dashboard identity.

## Real-database integration tests

Use a **separate local MariaDB test server**, not the hosted alwaysdata service. Provide a local setup account that can create a temporary database/user and install routines. The test harness refuses non-loopback hosts, never reads `DB_*` settings, and never seeds or drops a caller-specified application database.

```sh
TEST_DB_HOST=127.0.0.1 TEST_DB_PORT=3306 TEST_DB_USER=YOUR_LOCAL_SETUP_USER npm run test:integration
```

If that setup account requires a password, supply `TEST_DB_PASSWORD` privately in the shell environment. Do not commit it. Adjust the port to your isolated local server.

The harness generates its own unique `procura_test_*` database, installs the repository SQL, creates a restricted temporary runtime user with the same grants as the app, runs the checks, then removes only its own generated database/user. The app's own database and credentials are untouched.

The 11 integration cases cover:

1. Every financial route's Finance-only access.
2. Actual payable-invoice SQL, combined filters and literal search.
3. Persisting actual vendor values and rejecting mismatched payment without side effects.
4. Invalid, duplicate, foreign and unreceived invoice input.
5. Simultaneous invoice creation: one success and one conflict.
6. Exact payment amount and simultaneous payment: one success, one conflict, Paid/Closed states.
7. Missing, foreign and empty historical invoice lines.
8. Invoice insertion rollback after an injected line failure.
9. Payment rollback after an injected status-update failure.
10. Independent enforcement by the installed MS3 trigger.
11. Dashboard counts/activity privacy for different roles.

Validated locally on MariaDB 10.4.28 with 57 offline tests, 11 database integration tests, a production build, and a browser walkthrough of dashboard-to-filter navigation, mismatch protection, invoice creation, eligible payment selection and Paid persistence. These are isolated-database checks; they do not establish current hosted-database connectivity.

## Shared-database verification — November 30, 2026

The final verification continued the existing shared case from the report. Request #19 was Approved by Lina Hassan (Approval #17), PO #13 ordered ten Wireless Keyboards from KeyWorks Supply at $40.00 each, and Deliveries #13/#14 recorded four then six units. These existing records were inspected; new Receiving entry was not repeated in the final session.

Finance created Invoice #13, `KEY-2026-FINAL-013`, for $400.00 through the UI, showing ordered/received/invoiced quantities of 10 and matching $40.00 prices. A $399.99 payment attempt returned HTTP 400 and left the invoice Unpaid and payment count at 10. The full payment then succeeded through the UI as Payment #11 (Bank Transfer), changing the invoice to Paid and PO #13 to Closed. A fresh Finance login retained the payment and statuses. Duplicate payment returned HTTP 409 with payment count unchanged at 11; a second invoice for PO #13 also returned HTTP 409.

Invoice #12, `CLR-2026-002`, showed 20 monitors ordered/received versus 22 invoiced. The UI displayed Mismatch with payment disabled; a direct authenticated API attempt returned HTTP 400 without creating a payment. Combined Unpaid/Mismatch filtering returned only invoices #11/#12. Paid and mismatched invoices were absent from the payment selector. The Finance dashboard's open-order count decreased from three to two while its mismatch count stayed at two.

All five supplied roles (Employee, Manager, Purchasing, Admin, Finance) signed in successfully. The 51 final live API assertions covered role denials, employee request ownership, hidden foreign-request access, invalid credentials, write-header/Origin protection, logout-token revocation, financial filters/eligibility and persisted financial outcomes. Multiple independent API sessions remained usable. Competing-write and fault-injection guarantees are results of the isolated suite, not a hosted stress test. API mismatch rejection alone is not independent evidence that the trigger rejected an INSERT; the isolated suite tests the trigger separately.

The user confirmed a fresh `npm run db:check` success over verified TLS: all 16 original tables plus the session table readable, password column and approval procedure visible, and no direct schema-administration or grant-delegation privileges. The diagnostic does not execute the procedure/trigger or test concurrency.

To repeat a workflow, create a new case through the normal roles. Do not reimport seeds, change statuses in phpMyAdmin or reset the existing accounts. The completed invoice cannot be paid or created again.

## Final report assembly notes

The revised report keeps Section 2.3 (orders/deliveries) together, followed by Section 2.4 (finance) and Section 2.5 (dashboard). It records **57 offline tests, 11 isolated real-database integration tests, 51 live shared API assertions**, a successful build and the verified-TLS diagnostic, with the environment and scope of each result distinguished.

Figures 17–20 retain the source PO/partial/full-receipt evidence. Figures 21–25 show actual invoice entry, listing, matched comparison, the eligible payment form and persisted history. Figures 26–29 add mismatch protection, combined filters, the Closed order and dashboard. Application security describes Finance-only routes and permission-scoped dashboard data, referencing `finance.js`, `dashboard.js` and the route checks. The database design, security grants, procedure and trigger remain unchanged.
