# Step 05 notes: Relational Databases and Normal Forms with Neon

Live server: https://learn-mcp-step-05.muhammadowais.workers.dev/mcp

## What I built and how to run it

This step starts from a copy of step 04, deployed as its own Worker (`learn-mcp-step-05`) with its own D1 database (and, until instruction 5, its own KV namespace) so earlier steps keep working.

### Auth (Better Auth on D1)

The simplified OAuth from step 04 was replaced with **real Better Auth** (`better-auth` 1.7.31, `@better-auth/mcp` 1.7.31):

- GitHub sign-in through Better Auth's `socialProviders.github`.
- Companies (tenants) through Better Auth's `organization` plugin (`creatorRole: "admin"`). The first sign-in creates a personal organization for the new user; a session starts in that user's first company.
- MCP auth through `@better-auth/mcp`: `requireMcpAuth` on `/mcp` verifies the bearer token (signature, issuer, audience, expiry, `azp`) and returns the RFC 9728 `WWW-Authenticate` challenge when it is missing or invalid.
- The OAuth 2.1 authorization server from `@better-auth/oauth-provider` (enabled by the `mcp` plugin): discovery metadata, Dynamic Client Registration, `/oauth2/authorize`, `/oauth2/consent`, `/oauth2/token`, PKCE, and a JWKS for access token verification.
- The JWT plugin (`jwt({ disableSettingJwtHeader: true })`) provides the signing keys and `/jwks`. Its `/token` route is disabled, because MCP clients get tokens from the OAuth provider's token endpoint instead.
- `customAccessTokenClaims` puts the company id (`org_id`) into each access token from the consent's `referenceId`, and `postLogin.consentReferenceId` takes it from the session's `activeOrganizationId`.
- The two HTML pages the flow needs: `/sign-in` (Continue with GitHub) and `/consent` (Allow / Deny an app). Both carry the signed OAuth request query through to Better Auth, which verifies the signature.

Tenant checks still happen on the server for every request: `src/tenant.ts` takes the user id and company id from the verified token claims and re-reads the user's membership and current role from D1 (`member` table) before any tool runs.

### Neon sales database

The KV notes server from step 04 was replaced with **Neon Postgres** as the business database. Auth stays in D1 (`AUTH_DB`); sales data lives in Neon, reached with `pg` (node-postgres) through the `DATABASE_URL` secret.

- `src/db.ts`: `withDb(env, fn)` opens one `pg.Client` per tool call, attaches the `error` listener before `connect()`, and closes the client in `finally`. No client lives at module level and nothing is kept in a Worker's memory between requests; step 06 replaces this with Hyperdrive and pooling.
- `src/migrate.ts` + `scripts/migrate.ts`: a small numbered SQL migration runner. It sorts `db/migrations/*.sql`, records each applied file in `schema_migrations (name, applied_at)`, runs each file in its own transaction, rolls back and reports any failure, and skips files already applied.
- `db/migrations/`:
  - `0001_create_staging_flat_sales.sql`: `staging.flat_sales`, 34 rows of raw spreadsheet text for the `demo` company, with a year of 2025 sales; three rows pack several products into `;`-separated cells and CUST-002 has two cities.
  - `0002_first_normal_form.sql`: `staging.sales_1nf`, one product per row, split with `unnest(string_to_array(...))`; 37 rows.
  - `0003_second_normal_form.sql`: `staging.orders_2nf`, `staging.products_2nf`, `staging.order_items_2nf`.
  - `0004_third_normal_form.sql`: final `customers`, `categories`, `products`, `orders`, `order_items` with composite `(org_id, ...)` keys, foreign keys, `NOT NULL`, `CHECK` and `UNIQUE` constraints; drops the intermediate 1NF/2NF tables and keeps `staging.flat_sales` for `compare_designs`.
- `src/seed.ts` + `scripts/seed.ts`: `copyDemoData` copies the `demo` company's rows into the signed-in learner's own company in one transaction, idempotently (`ON CONFLICT DO NOTHING`).
- `src/sales.ts`: the schema catalog query and the ten fixed, parameterized business questions against the normalized tables, the same questions over the flat table (for comparison), and the anomaly report.
- Tools in `src/index.ts` (all `readOnlyHint: true`; every result is scoped to the company from the verified token, never from tool input):
  - `describe_schema`: tables, columns and types, primary keys and foreign keys of the five sales tables; no sample rows.
  - `answer_business_question`: `question` is a Zod enum of the ten named questions (`monthly_revenue`, `top_products_by_revenue`, `top_products_by_units`, `best_customers`, `sales_by_category`, `sales_by_city`, `average_order_value`, `monthly_order_count`, `revenue_by_month_and_category`, `repeat_customers`). The model never supplies SQL. Returns a short text answer plus structured content.
  - `compare_designs`: runs the same named question against the normalized tables and `staging.flat_sales`, reports the rows that differ (keyed by the question's dimension columns), and lists the flat table's anomalies (customers with several cities, rows holding several products) and row counts.
  - `list_company_members` (kept from step 04, admin only, reads D1).
- All KV notes tools, resource and prompt were removed, along with the `NOTES` binding in `cloudflare.config.ts`.

### Commands

```bash
cd step-05-relational-databases
npm install
npm run dev        # local Worker (cf dev)
npm run typecheck  # cf workers types && tsc
npm test           # Vitest in the Workers runtime against the Neon test branch
npm run db:migrate # apply db/migrations/*.sql to DATABASE_URL
npm run db:seed -- --org <organizationId>  # copy demo rows into your company
npm run deploy     # cf deploy (only when ready)
```

### Database migrations

**D1 (auth schema).** The D1 auth schema `migrations/0001_better_auth_schema.sql` is generated by the Better Auth CLI, not hand-written:

```bash
npx auth@1.7.31 generate --config scripts/auth-schema.ts --output migrations/0001_better_auth_schema.sql --adapter kysely --dialect sqlite --yes
```

`scripts/auth-schema.ts` passes a placeholder env whose `AUTH_DB` stub implements `prepare`, `batch` and `exec`, so the adapter can introspect the SQLite dialect and generate the full schema (15 tables: `user`, `session`, `account`, `verification`, `organization`, `member`, `invitation`, `jwks`, `oauthClient`, `oauthResource`, `oauthClientResource`, `oauthRefreshToken`, `oauthAccessToken`, `oauthConsent`, `oauthClientAssertion`).

Apply D1 migrations with the database id (remote by default; add `--local` for local dev):

```bash
npx cf d1 migrations apply 1bd4b710-232b-48e2-a685-48c61dfb0918 --local
npx cf d1 migrations apply 1bd4b710-232b-48e2-a685-48c61dfb0918
```

Find your company's organization id in D1 (from your own terminal):

```bash
npx cf d1 query 1bd4b710-232b-48e2-a685-48c61dfb0918 --sql "SELECT id, name FROM organization"
```

**Neon (business schema).** One Neon project has a branch named `step-05` for this step and a `dev` branch for local work. `DATABASE_URL` in `.dev.vars` points at the dev branch; `TEST_DATABASE_URL` points at a separate `test` branch.

```bash
npm run db:migrate             # uses DATABASE_URL from .dev.vars (dev branch)
# after the dev branch has been tested, apply the same migrations to the step-05 branch:
node --env-file=.env.step-05 scripts/migrate.ts
```

`.env.step-05` is git-ignored (like `.dev.vars`) and holds `DATABASE_URL=<step-05 branch connection string>`; the migrations are idempotent, so re-running reports `Nothing to apply. 4 migrations already applied.` Apply them with `scripts/migrate.ts` before deploying (instruction 7). After deploying, seed your own company on that branch:

```bash
node --env-file=.env.step-05 scripts/seed.ts --org <your-organizationId>
```

**Tests.** `npm test` runs in the Workers runtime (Vitest + Cloudflare plugin, reading `cloudflare.config.ts`). `test/global-setup.ts` runs in Node before the tests: it requires `TEST_DATABASE_URL`, refuses to run if it equals `DATABASE_URL`, drops and recreates the `staging` and `public` schemas on the **test** branch, then applies the real `db/migrations/*.sql` files. The plugin injects `TEST_DATABASE_URL` into the Workers test runtime as `__TEST_DATABASE_URL__` (a `define` constant in `vitest.config.ts`, loaded from `.dev.vars`). D1 is still simulated per test by the Cloudflare plugin with the real auth migration applied.

### Secrets

Only names are recorded here; values are never committed. Set them in your own terminal with `npx cf workers secrets update <NAME>` for deployment, and in `.dev.vars` (git-ignored) for local work:

- `BETTER_AUTH_SECRET` — random string of at least 32 characters
- `BETTER_AUTH_URL` — deployed URL (for example `https://learn-mcp-step-05.muhammadowais.workers.dev`)
- `GITHUB_CLIENT_ID` — from a new GitHub OAuth App
- `GITHUB_CLIENT_SECRET` — from the same GitHub OAuth App
- `DATABASE_URL` — Neon connection string for the sales database (dev branch locally; `step-05` branch for the deployed Worker)

`TEST_DATABASE_URL` is local/test-only (in `.dev.vars`): it is never set as a Worker secret and must point at a different Neon branch from `DATABASE_URL`, because the test run wipes it.

The GitHub OAuth App's callback URL must be `<BETTER_AUTH_URL>/api/auth/callback/github`, because Better Auth mounts under `/api/auth`. Create a new GitHub OAuth App for step 05; do not reuse step 04's.

Set the Neon secret before deploying (in your own terminal; paste the value at the prompt):

```bash
npx cf workers secrets update DATABASE_URL
```

### Cloudflare and Neon resources for this step

- Worker: `learn-mcp-step-05`
- D1 database: `learn-mcp-step-05-auth` (`1bd4b710-232b-48e2-a685-48c61dfb0918`)
- KV namespace: `learn-mcp-step-05-notes` (`17f57f7517c54907a91acf416e016c15`) — created when step 04 was copied; no longer bound or used after the notes tools were replaced. Can be deleted from the dashboard.
- Neon: one Neon project with branches `step-05` (this step's deployment), its dev branch (used by `.dev.vars` locally), and `test` (owned by `npm test`).

## My decisions

- **GitHub as the only sign-in provider.** It is what step 04 used and needs no extra account.
- **Dynamic Client Registration enabled now; CIMD deferred to step 16.** DCR is Better Auth's built-in fallback for clients that don't use Client ID Metadata Documents yet, and it makes testing in Claude and ChatGPT straightforward today. CIMD is a step 16 (security hardening) topic.
- **Auth stays in D1.** D1 holds sign-in data only (users, sessions, accounts, organizations, members, invitations, OAuth clients/tokens/consents, JWKS keys). Business data lives in Neon Postgres, under row-level security from step 06.
- **One session per user starts in their first company.** Step 07 adds switching for people in several companies; for now `activeOrganizationId` comes from the `member` table on session creation.
- **Neon with `pg`, one client per call.** Neon is the business database because it is Postgres (real constraints, joins, transactions, `unnest`, later pgvector and row-level security). Step 05 opens a fresh `pg.Client` per tool call (no module-level client, nothing held in Worker memory); step 06 adds Hyperdrive and pooling without changing the tools. `pg` is used instead of a mock in tests because a mock cannot catch wrong SQL.
- **A migration runner inside the project.** Four numbered SQL files in `db/migrations/`, sorted by name, applied once each and recorded in `schema_migrations`. Each runs in its own transaction so a failed file rolls back and leaves no record. No down migrations in this step.
- **Normal forms taught as four migrations.** `flat_sales` (raw text, repeating groups) → 1NF (`sales_1nf`) → 2NF (`orders_2nf`, `products_2nf`, `order_items_2nf`) → 3NF (`customers`, `categories`, `products`, `orders`, `order_items`). Keeping all intermediate migrations makes the design reviewable and lets tests confirm the scratch tables are dropped. `staging.flat_sales` is kept so `compare_designs` can show the old design's anomalies.
- **`unit_price` on `order_items` is a copy on purpose.** It deliberately denormalizes 3NF so the price at the time of sale never changes when `products.list_price` changes. `list_price` on `products` is the current catalog price; revenue always uses `order_items.unit_price`.
- **Company in every key.** Every table carries `org_id`, and every primary key and foreign key starts with it (for example `order_items(org_id, order_id, product_id)` references `orders(org_id, order_id)` and `products(org_id, product_id)`). No row can link to another company's row, and every query passes the company from the verified token as `$1`.
- **Flat `customer_id='CUST-002'` city conflict resolved deterministically.** The 3NF migration picks the city from the customer's most recent order (`DISTINCT ON ... ORDER BY order_date DESC, order_id DESC`), which gives Liam Chen `Dallas`; the stray `Austin` on ORD-1006 is recorded as an anomaly `compare_designs` reports.
- **Ten named questions, fixed SQL.** Business questions come from a Zod enum; there is no tool that accepts SQL. Both `answer_business_question` and `compare_designs` return a short text summary plus structured content that matches their Zod output schemas.
- **Seed copies demo data into any organization id.** `copyDemoData` inserts in FK order inside one transaction with `ON CONFLICT DO NOTHING`; `staging.flat_sales` is copied only if the target company has none, so re-running the seed adds nothing.
- **Test tokens are real JWTs signed by the JWT plugin**, and test sessions are created through Better Auth's internal adapter and signed like `better-auth` cookies. Tests run in the Workers runtime against the real D1 migrations and the real Neon test branch; no mock auth or database layer.

## Auth flow (as built)

1. Client hits `/mcp` with no token → 401 with `WWW-Authenticate` pointing at the protected-resource metadata (`/.well-known/oauth-protected-resource`).
2. Client reads authorization-server metadata (`/.well-known/oauth-authorization-server/api/auth`, because the issuer is `<BETTER_AUTH_URL>/api/auth`) and discovers the endpoints.
3. Client registers with Dynamic Client Registration (`/api/auth/oauth2/register`) with `token_endpoint_auth_method: "none"`, then sends the browser to `/api/auth/oauth2/authorize` with PKCE.
4. Not signed in → redirect to `/sign-in?<signed query>`; the page posts `{ provider: "github", callbackURL: "/sign-in", disableRedirect: true, oauth_query }` to `/api/auth/sign-in/social` and follows the returned GitHub URL. GitHub returns to `/api/auth/callback/github`.
5. Signed in → `/consent?<signed query>` shows the app and scopes; Allow posts `{ accept: true, oauth_query }` to `/api/auth/oauth2/consent`, which returns the redirect back to the app with a code.
6. Client exchanges the code (with PKCE verifier) at `/api/auth/oauth2/token` for an access token carrying `org_id` and `azp`.
7. `/mcp` requests carry `Authorization: Bearer <token>`. `requireMcpAuth` verifies it and passes the claims to `resolveTenant`, which re-checks membership and role in D1 on every request.

## Local development note

OAuth sign-in with GitHub needs the GitHub OAuth App's callback URL to match a URL GitHub accepts. Use `http://localhost:8787` for local work only if the GitHub OAuth App supports it; otherwise test against the deployed Worker URL (described in the step 04 notes, where local callback testing needs the deployed URL or a separate callback entry). For Neon, `npm run dev` reads `DATABASE_URL` from `.dev.vars` (the dev branch); `npm test` reads `TEST_DATABASE_URL` (the test branch).

## Neon schema walkthrough (1NF, 2NF, 3NF) and ER diagram

Demo data: 34 rows in `staging.flat_sales` for company `demo`, covering 24 orders, 6 customers, 10 products and 4 categories in 2025. Three rows (`ORD-1005`, `ORD-1010`, `ORD-1017`) put two products in `;`-separated cells; CUST-002 (Liam Chen) is `Dallas` on every row except `ORD-1006` (`Austin`).

### Why the flat table is dangerous: its anomalies

**Update anomaly.** Product `PROD-007` is `Standing Desk` on every row. Renaming it in only one row (`ORD-1015`) leaves the same product under two names:

```sql
UPDATE staging.flat_sales SET product_name = 'Standing Desk v2'
WHERE org_id = 'demo' AND order_id = 'ORD-1015' AND product_id = 'PROD-007';

SELECT product_id, array_agg(DISTINCT product_name ORDER BY product_name) AS names
FROM staging.flat_sales
WHERE org_id = 'demo' AND product_id = 'PROD-007'
GROUP BY product_id;
```

Result: `PROD-007 → ["Standing Desk", "Standing Desk v2"]` until every row is updated. The same happens with a customer's city: the repeated facts drift apart (CUST-002 is both Austin and Dallas in the sample data).

**Insert anomaly.** A customer or product cannot exist without an order line. Adding Grace Lin, who has not ordered yet, means inserting a row with empty order and product cells:

```sql
INSERT INTO staging.flat_sales
  (org_id, order_id, order_date, customer_id, customer_name, customer_email, customer_city,
   product_id, product_name, category_id, category_name, quantity, unit_price)
VALUES ('demo', NULL, NULL, 'CUST-007', 'Grace Lin', 'grace.lin@example.com', 'Seattle',
        NULL, NULL, NULL, NULL, NULL, NULL);
```

Result: the row has `order_id` and `product_id` NULL (`rows_without_an_order = 1`), so totals and order counts must filter it out; there is no clean place for a customer who hasn't bought anything. In the normalized schema, `INSERT INTO customers ...` works on its own.

**Delete anomaly.** Deleting CUST-006's rows (Mason Brooks) to remove one order removes the customer's only copy of their name, email and city too:

```sql
DELETE FROM staging.flat_sales WHERE org_id = 'demo' AND customer_id = 'CUST-006';
```

Result: distinct customers drop from 6 to 5 (`mason_rows_left = 0`). The same happens to a product's name, category and price when its last order row is deleted. All three demonstrations were run in transactions that were rolled back, so the dev branch still has the 34 original rows.

### 1NF: one value per cell

**Rule:** every cell holds a single value; no repeating groups.

**Violation in `staging.flat_sales`:** `product_id`, `product_name`, `category_id`, `category_name`, `quantity` and `unit_price` hold several `;`-separated values on ORD-1005, ORD-1010 and ORD-1017 (for example `'PROD-007; PROD-008'`).

**Fix (`0002_first_normal_form.sql`):** `staging.sales_1nf`, with typed columns (`date`, `integer`, `numeric(10,2)`), a primary key `(org_id, order_id, product_id)`, and `CHECK (quantity > 0)`, `CHECK (unit_price >= 0)`. The split uses `CROSS JOIN LATERAL unnest(string_to_array(...), ...)` over the six repeating columns. 34 flat rows become **37 rows** (37 order lines; 3 rows split in two). Customer and product facts still repeat on every line, which the next forms remove.

### 2NF: every non-key column depends on the whole key

**Rule:** with a composite key, every other column must depend on the whole key, not part of it.

**Violation in `staging.sales_1nf`:** the key is `(org_id, order_id, product_id)`, yet `order_date` and `customer_id` depend only on `(org_id, order_id)`; `product_name`, `category_id` and `list_price` depend only on `(org_id, product_id)`; the customer's name, email and city repeat per line.

**Fix (`0003_second_normal_form.sql`):** three tables, each keyed by the part of the old key it depends on:

- `staging.orders_2nf` — PK `(org_id, order_id)`: `order_date`, `customer_id`, and (still repeated) customer details. 24 rows.
- `staging.products_2nf` — PK `(org_id, product_id)`: `product_name`, `category_id` (still with `category_name`), `list_price`. 10 rows.
- `staging.order_items_2nf` — PK `(org_id, order_id, product_id)`: `quantity` and `unit_price`, with foreign keys to the other two. 37 rows.

### 3NF: no non-key column depends on another non-key column

**Rule:** every non-key column depends only on the key, so each fact is stored once in the table it describes.

**Violation in the 2NF tables:**

- `orders_2nf`: `customer_name`, `customer_email`, `customer_city` depend on `customer_id`, not on the order (and disagree on CUST-002: Austin on ORD-1006, Dallas elsewhere).
- `products_2nf`: `category_name` depends on `category_id`, not on the product, so it repeats for every product in that category.

**Fix (`0004_third_normal_form.sql`):** the final five tables, each keyed and constrained with `org_id`:

- `customers (org_id, customer_id)` — `name`, `email`, `city`; `UNIQUE (org_id, email)`; non-blank `CHECK`s. 6 rows.
- `categories (org_id, category_id)` — `name`; `UNIQUE (org_id, name)`; non-blank `CHECK`. 4 rows.
- `products (org_id, product_id)` — `name`, `category_id`, `list_price`; `UNIQUE (org_id, name)`; `CHECK (list_price >= 0)`; FK `(org_id, category_id) → categories`. 10 rows.
- `orders (org_id, order_id)` — `customer_id`, `order_date`; FK `(org_id, customer_id) → customers`. 24 rows.
- `order_items (org_id, order_id, product_id)` — `quantity`, `unit_price`; `CHECK (quantity > 0)`, `CHECK (unit_price >= 0)`; FKs to `orders` and `products`, both carrying `org_id`. 37 rows.

The migration fills `customers` with `DISTINCT ON (org_id, customer_id) ... ORDER BY order_date DESC, order_id DESC`, so Liam Chen gets `Dallas` from his latest order. Then it drops `staging.sales_1nf`, `staging.orders_2nf`, `staging.products_2nf` and `staging.order_items_2nf`. `staging.flat_sales` stays for `compare_designs`.

### The copy we keep on purpose

`order_items.unit_price` is stored on each order line even though `products.list_price` exists. That is a deliberate break from 3NF: the price the customer actually paid is a fact about that sale, and it must not change if the catalog price changes later. If a product's `list_price` rises from 20.00 to 50.00 next month, past orders still show the price at the time of sale (tested: a line with `quantity = 2` and `unit_price = 10.00` stays at 20.00 after `list_price` is updated). `describe_schema` shows both columns; `order_items` revenue always uses `oi.unit_price`.

### Result after normalization

| Check | Result |
| --- | --- |
| `staging.flat_sales` rows (demo) | 34 |
| Rows after the 1NF split | 37 |
| Normalized `orders` / `order_items` | 24 / 37 |
| Normalized `customers` / `categories` / `products` | 6 / 4 / 10 |
| Total revenue (checked by hand) | 3420.00 |
| Average order value | 142.50 |
| `sales_by_city` normalized | Austin 1247, Houston 1170, Dallas 1003 |
| `sales_by_city` flat | Austin 1297, Houston 1170, Dallas 953 |

`compare_designs` reports the two city differences (`Austin`: 1247 vs 1297; `Dallas`: 1003 vs 953) because CUST-002's ORD-1006 (50.00) is filed under Austin in the flat table but under the customer's single `Dallas` row in the normalized schema. Other questions whose facts are not contradicted in the demo data (for example `monthly_revenue`) return the same totals from both designs; the anomalies list still shows Liam Chen's two cities and the three combined-cell rows.

### ER diagram

```mermaid
erDiagram
    customers ||--o{ orders : "places"
    orders ||--o{ order_items : "contains"
    products ||--o{ order_items : "sold as"
    categories ||--o{ products : "classifies"

    customers {
        text org_id PK
        text customer_id PK
        text name
        text email
        text city
    }
    categories {
        text org_id PK
        text category_id PK
        text name
    }
    products {
        text org_id PK
        text product_id PK
        text name
        text category_id FK
        numeric list_price
    }
    orders {
        text org_id PK
        text order_id PK
        text customer_id FK
        date order_date
    }
    order_items {
        text org_id PK
        text order_id PK, FK
        text product_id PK, FK
        integer quantity
        numeric unit_price
    }
    staging_flat_sales {
        text org_id
        text order_id
        text order_date
        text customer_id
        text customer_name
        text customer_email
        text customer_city
        text product_id
        text product_name
        text category_id
        text category_name
        text quantity
        text unit_price
    }
```

Every foreign key includes `org_id`, so for example `products (org_id, category_id)` can only point at a category in the same company; `order_items` is the many-to-many resolver between `orders` and `products` and carries the sale's `quantity` and `unit_price`.

## Testing results

- `npm run typecheck`: passes (`cf workers types && tsc`).
- `npm test`: **51 tests pass** across 4 files, in the Workers runtime against the real Neon `test` branch (reset and migrated first by `test/global-setup.ts`) and D1 auth migrations:
  - `test/stateless.test.ts`: discovery metadata, Dynamic Client Registration, `/sign-in` and `/consent`, the full authorize → consent → code → token → `/mcp` flow, token rejection (missing, tampered, wrong issuer/audience, expired, missing `azp`, wrong company, removed member, demoted admin), role/membership checks on every call, and concurrent tool calls for two companies using the sales tools (no notes tools remain).
  - `test/migrations.test.ts`: all four migrations recorded in order and skipped on re-run; a failing migration rolls back its table and is not recorded; duplicate migration names are rejected; the five normalized tables and `staging.flat_sales` exist with no 1NF/2NF scratch tables; row counts 34/6/4/10/24/37; CUST-002 resolves to Dallas; `describe_schema` reports columns, types, composite primary keys and foreign keys (every key carries `org_id`) with no sample values; `copyDemoData` copies idempotently into another company.
  - `test/constraints.test.ts`: duplicate email rejected within a company but allowed across companies; cross-company FK links rejected; CHECK constraints reject zero/negative quantity, negative prices, blank names; duplicate order line rejected by primary key; deleting a customer with orders refused; catalog price change leaves `order_items.unit_price` intact; duplicate category/product names rejected within a company.
  - `test/sales.test.ts`: all ten business questions match hand-computed answers from the 34 flat rows; empty company returns no rows (zero for `average_order_value`); `compare_designs` shows exactly the Austin/Dallas differences and all three flat anomalies; `monthly_revenue` comparison has no differences; MCP `tools/list` exposes only `describe_schema`, `answer_business_question`, `compare_designs` and `list_company_members`, all read-only, with `question` limited to the ten named values; MCP calls return text and structured content; unknown questions and SQL-shaped strings are rejected without changing data; a second company sees only its own rows and sale prices.

## Practice questions

Practice: 1 C, 2 A, 3 D, 4 B, 5 A, 6 C, 7 B, 8 D, 9 A, 10 C, 11 D, 12 C, 13 B, 14 B, 15 A

## Reflection

### What I learned

I learned how much of database design is really about deciding where each fact belongs. Starting from the flat sales sheet, I could see the update, insert and delete anomalies myself: renaming one product left two names for it, and deleting a customer's rows erased the customer too. Splitting the repeating `;` cells gave 1NF, moving the parts that depended on only half of the composite key gave 2NF, and moving customer and category details out gave 3NF. I also learned why we sometimes copy a fact on purpose: `order_items.unit_price` has to stay on the sale, or a later catalog price change would rewrite old invoices. Keeping `org_id` in every key and foreign key, and putting constraints in the database instead of trusting the tools, made the tenant boundary something Postgres enforces. On the infrastructure side, I learned to run numbered migrations with a `schema_migrations` table, to pass the Neon connection string only as a secret, and to test against a real Neon test branch instead of a mock.

### What was hard and how I got past it

The hardest part was the messy flat data: three rows had two products packed into `;`-separated cells and one customer had two cities. It was tempting to fix those values by hand, but I had to write SQL that split the rows with `unnest` and choose one clear rule for the city conflict. I used the customer's latest order, which gives Dallas, and then made `compare_designs` show the exact places where the flat table still disagrees. Another hard part was testing with real connections from the Workers runtime: each tool call opens a fresh Neon connection, so the tests were slow and I had to make sure tests could only wipe a separate `TEST_DATABASE_URL` branch and never the dev branch. Reading the failing constraint errors and checking the migration transactions one at a time helped me trust the result rather than guess.

### What I will learn next on my own

Next I want to understand how Step 06 will replace the per-call connection with Cloudflare Hyperdrive and pooling, and how row-level security enforces `org_id` inside Postgres as well as in the tools. I also want to practise reading SQL a model or teammate writes and checking its totals against a second method, so I can judge queries instead of just running them.
