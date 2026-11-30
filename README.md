# Procura

Procurement and vendor management for Intro to Databases, Milestone 4.

Workflow: purchase request → approval → purchase order → delivery → invoice → payment.

## Final application

Password login, shared database sessions, logout, password changes, server-enforced roles, an authenticated workspace, and Admin employee/department management are implemented. Purchasing can manage vendors, products, and supplier listings, including deleting a listing without deleting the vendor or product. Employees can submit purchase requests; managers approve or reject them by calling `sp_decide_purchase_request`. Purchasing can create a single purchase order from an approved request using an active vendor that supplies every requested product; unit prices are copied to the order. Receiving can record partial or consolidated deliveries, and the app updates each affected order to Partially Received or Received. Finance can enter actual invoice quantities and prices, inspect three-way matches, filter invoices by payment and match status, and record full payments. Payment commits the Payment row, Paid invoice status and Closed order status together. Home provides permission-scoped counts and recent activity. See [finance, dashboard and validation](docs/finance-dashboard.md). See [order and delivery implementation notes](docs/orders-deliveries.md).

The backend uses parameterized SQL rather than an ORM so the database implementation stays visible. The original 16 tables and Milestone 3 procedure/trigger are retained; `Login_Session` brings the implemented schema to 17 tables. The shared database is provisioned on alwaysdata with restricted runtime grants. The shared walkthrough verified account administration and the request-to-payment handoff, including a Paid invoice, Closed order and persistence after signing in again. See [Admin management and validation](docs/admin-management.md), [authentication setup and the role contract](docs/authentication.md), and [final shared verification](docs/finance-dashboard.md#shared-database-verification--november-30-2026).

## Local application setup

Use Node.js 22.12+ (Node 22 LTS recommended) and npm. From the repository root:

```sh
npm ci
cp -n server/.env.example server/.env
```

Keep an existing `server/.env`; do not overwrite working database credentials. Configure the database variables and check the existing shared installation:

```sh
npm run db:check
npm run dev
```

Open http://127.0.0.1:5173 and sign in with an already-provisioned employee account; teammates receive application credentials privately. The shared installation already has `05-auth.sql` and configured accounts. For a separate installation, apply that migration after the other database scripts and use `npm run auth:set-password` to provision the seeded Admin, `sofia.garcia@procura.co`, at a hidden prompt. This application password is separate from the MariaDB password. See [full setup instructions](docs/authentication.md). Vite proxies `/api` to port 3001. If you use another browser origin, set `APP_ORIGIN` to it exactly in `server/.env`. If you change the API port, also update Vite's proxy. `/api/health` remains a public liveness endpoint.

`server/.env` is ignored by Git. Put database credentials there, never in client code or a `VITE_` variable. Use `DB_SSL=true` for a hosted database; set `DB_SSL_CA` if the provider supplies a CA certificate. Certificate verification is always enabled when TLS is enabled. Use `DB_SSL=false` only for a separate local database.

## Database installation

The shared service uses MariaDB 11.8.9 on alwaysdata, at `mysql-procura.alwaysdata.net:3306`, database `procura_db`. All teammates must use this shared database. The installation instructions below are for a separate NEW empty database when reproducing setup, not for reimporting the live seed.

Using a database setup account, create a NEW empty database named `procura` with `utf8mb4` encoding. Select that database in phpMyAdmin and import these files in order:

1. `database/01-schema.sql` — all 16 tables with original key constraints.
2. `database/02-seed.sql` — fictional baseline data, including the two intentionally mismatched invoices. Import once.
3. `database/03-advanced.sql` — `sp_decide_purchase_request` and `trg_payment_three_way_match`.

Create the runtime user and apply `database/04-app-privileges.sql` with the shared host's exact database/account names, then apply `database/05-auth.sql`. The GRANT statements target `procura_db` and `procura_app` on alwaysdata; adjust those qualifiers only for a separate installation. Do not reimport the schema or seed into the live shared database.

Equivalent CLI commands (replace `mariadb` with your installed client executable if necessary):

```sh
mariadb -h YOUR_HOST -u YOUR_SETUP_USER -p procura < database/01-schema.sql
mariadb -h YOUR_HOST -u YOUR_SETUP_USER -p procura < database/02-seed.sql
mariadb -h YOUR_HOST -u YOUR_SETUP_USER -p procura < database/03-advanced.sql
```

Use the host's documented TLS settings for remote CLI connections. Do not reimport the seed over existing data. These scripts deliberately exclude the later manual tests in COMMANDS.sql, so baseline request IDs 14 and 15 remain Pending. Historical test-workflow dashboard counts will differ from this clean baseline. The scripts are not migrations for an existing database.

Verify both advanced objects using the setup account:

```sql
SHOW CREATE PROCEDURE sp_decide_purchase_request;
SHOW CREATE TRIGGER trg_payment_three_way_match;
```

Configure a restricted application user before entering credentials in `server/.env`; the app must not run as root. Database privileges are defined in `04-app-privileges.sql` and the authentication migration's session grant. The historical email-only login query in `database/reference/ui-queries.sql` is reference material and must not be used as authentication.

After configuring `server/.env`:

```sh
npm run db:check
```

This read-only command verifies TLS when enabled, read access to all 16 business tables plus `Login_Session`, the password column, visibility of the approval procedure, and that the logged-in account has no direct schema-administration or grant-delegation privileges. It does not print credentials or authentication hashes. It does not create tables, import data, validate the full schema or column-level access policies, or execute the procedure/trigger. It exits nonzero when these connection/access checks fail.

The check uses one direct connection so DNS, network, TLS, and authentication failures retain their original error codes. `ENOTFOUND` means the hostname could not be resolved and authentication has not been attempted; `ER_ACCESS_DENIED_ERROR` means authentication was rejected. Follow the displayed hint before changing credentials. Keep `DB_SSL=true` for the hosted database.

## Production build

```sh
npm run build
npm start
```

Express serves the built client and API together. Set `HOST=0.0.0.0` when required by the hosting provider, its assigned `PORT`, `NODE_ENV=production`, and `APP_ORIGIN` to the exact public HTTPS origin. Use HTTPS at the reverse proxy. Configure trusted proxy hops explicitly when needed. The final walkthrough used the local application with the shared alwaysdata database. A publicly hosted frontend deployment has not been claimed or tested.

## Verification

Validation passed with 57 offline tests, 11 real-database integration tests on disposable local MariaDB 10.4.28, a production build, and 51 assertions against the running shared application. The shared browser walkthrough completed Request #19 / PO #13 through Invoice #13 (`KEY-2026-FINAL-013`) and Payment #11 for $400.00; the invoice is Paid and the order Closed. Wrong amounts, mismatches and duplicate submissions were rejected without unwanted writes. The user also confirmed a fresh verified-TLS `db:check` success.

Run `npm test` for offline authentication, administration, procurement and financial checks, and `npm run build` for the client. These offline tests use controlled repositories/drivers. `npm run test:integration` runs 11 additional financial/dashboard tests against an explicitly configured disposable local MariaDB server; see [the integration instructions](docs/finance-dashboard.md#real-database-integration-tests). Simultaneous competing writes, injected rollback failures and independent trigger enforcement were validated in that isolated environment. Existing receipt records were inspected and continued in the final shared walkthrough; new Receiving entry was not repeated. See [the complete validation scope and navigation limits](docs/finance-dashboard.md). Existing installations need to pull the final code and restart; no new migration, seed import, password reset or grants are required.

## Sequential handoffs

| Owner | Scope |
| --- | --- |
| Sheharyar | Foundation, shared database, authentication/authorization, layout, employee/department management, database privileges |
| Myra | Vendors/products, purchase requests, approval-procedure integration |
| Omer | Purchase orders and deliveries |
| Wajeeh | Invoices/payments, three-way matching, dashboard, integration and report assembly |

Each owner implements frontend and backend, tests their handoff, and supplies documentation/screenshots for their own work. Previous owners remain responsible for defects in their modules. Authentication and authorization must protect business routes before they are added.

The table records the original handoff plan. Sheharyar completed the final finance safeguards, dashboard, integration coverage, shared validation and report updates on top of the existing invoice/payment work.
