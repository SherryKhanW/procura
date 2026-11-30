# Finance, dashboard and validation

This completion branch builds on Wajeeh's invoice/payment work while leaving PR #3 unmerged. No database migration or new runtime grants are required. Keep the existing schema, seed, approval procedure, payment trigger, and working `server/.env`.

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

Cards link to accessible lists; Finance's mismatch card opens the combined Unpaid/Mismatch filter. Returning Home or pressing Refresh reloads current data. Activity displays record dates and current statuses, not an invented audit timestamp.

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

## Shared-database handoff still to record

Do not reimport the seed or manually change workflow statuses in phpMyAdmin. With the existing hosted credentials, run `npm run db:check`, start the app, then use the application to:

1. Submit a request using products supplied by one active vendor.
2. Approve it as Manager.
3. Create its PO as Purchasing.
4. Record partial and final receipt as Receiving; verify `Received`.
5. Create a matching invoice as Finance; verify `Invoiced` and the full match.
6. Record the full payment; verify invoice `Paid`, PO `Closed`, and history after signing in again.
7. On another disposable demonstration workflow, enter a different invoice quantity or price and confirm mismatch/payment rejection. Confirm a duplicate payment also fails.
8. Use separate browser sessions simultaneously and record the results.

## Final report assembly notes

Keep all of Section 2.3 (orders/deliveries, including its testing) together, then Section 2.4 (finance). Update the old receiving code extract to the current PO-lock/current-read implementation. Use the validated totals of **57 offline + 11 real-database integration tests**, clearly naming the isolated environment. Keep hosted outcomes pending until the shared walkthrough above is actually performed.

Replace Figures 22-25 placeholders with PO creation, PO details, partial receipt and final Received screenshots. Add current finance comparison, payment and dashboard screenshots. The application security discussion should explain that financial routes are Finance-only and dashboard data remains scoped by existing permissions. Reference `finance.js` and `dashboard.js` alongside the route snippets. The database design, security grants, procedure and trigger remain unchanged.
