# Vendo — Versioned Migrations Plan

Plan for replacing `sequelize.sync()` with versioned migrations (umzug) and for every fix from
`ARCHITECTURE-REVIEW.md` that needs a schema change. To be executed in a later session.

---

## Why (verified locally)

Three boots with the original `DB_SYNC=true` → plain `sync({ alter: true })` against a seeded database:

| Problem | Evidence |
|---|---|
| Silent data loss | A column not in the models (`Products.legacyNote`, 5 rows of data) was dropped on the first boot, data included. Renaming a model field does the same (drop + add). |
| Index growth | Each boot added another copy of column-level unique indexes: `DiscountCodes.code, code_2, code_3, code_4`, same for `ProductCategories.categoryName`. MySQL allows 64 per table → eventually "Too many keys" and `sync` fails (only logged; server keeps serving, reconciliation job never starts). Only column-level `unique: true` is affected (`category.model.ts`, `discountCode.model.ts`); named entries in `indexes: [...]` are not. |
| Foreign keys rebuilt | Every boot dropped and recreated FKs (constraint names moved `_ibfk_1` → `_ibfk_7` / `_ibfk_12`), locking tables at startup. |
| Declared ≠ actual FK rules | See Phase 4.2. `models/index.ts` declares several relations on both sides with different options; the database ends up with whatever sync created last. |

## Current state (interim mitigations already applied)

- `DB_SYNC=true` (default in `.env.example`) runs `syncSchema()` (`src/config/schemaSync.ts`):
  `sync({ alter: true })` that creates tables, adds columns/indexes and applies column changes
  automatically, but **never drops a column** — removals are skipped and logged as
  `[schema-sync] … NOT dropped (data kept)`.
- Column-level `unique: true` on `ProductCategories.categoryName` and `DiscountCodes.code` replaced by
  named indexes (`categoryName`, `code` — same names as the existing indexes), so boots no longer add
  `*_2, *_3 …` copies. **Existing duplicates in deployed databases are not removed** (Phase 4.1).
- Still true with the interim sync: FKs are dropped/re-created on every boot; a risky column change
  can fail the sync; a renamed field becomes a new empty column (old column kept, data not copied).
- `npm run seed` is guarded (`src/seed-guard.ts`): refuses non-local hosts and `NODE_ENV=production`
  unless `SEED_CONFIRM=<DB_NAME>`.

---

## Decisions needed before starting

1. **Production schema**: provide `mysqldump --no-data --skip-add-drop-table --set-gtid-purged=OFF <db> > prod-schema.sql`
   and the output of the queries in Phase 0. The baseline must match production exactly.
2. **Deploy**: configure Railway's *pre-deploy command* in the dashboard, or commit a `railway.json`
   (`deploy.preDeployCommand`)?
3. **User deletion policy** (drives Phase 4.2): never delete customers with orders (RESTRICT) and
   anonymize instead? Is a "delete my account" feature wanted now or later?
4. **Demo database**: is the Railway DB the public demo that gets reseeded? (Seed must then run
   migrations + insert, never drop tables — Phase 3.3.)
5. **Stale `finalPrice` rows in production** (bug fixed this session): review them before Phase 5.1
   (query in Phase 0).

---

## Phase 0 — Preparation (no code changes)

- [ ] Take a backup of production (Railway snapshot and/or `mysqldump` with data). Verify it restores.
- [ ] Capture the real schema: `prod-schema.sql` (see decision 1).
- [ ] Capture FK rules:
  ```sql
  SELECT k.TABLE_NAME, k.COLUMN_NAME, k.REFERENCED_TABLE_NAME, r.DELETE_RULE, r.UPDATE_RULE, k.CONSTRAINT_NAME
  FROM information_schema.KEY_COLUMN_USAGE k
  JOIN information_schema.REFERENTIAL_CONSTRAINTS r
    ON r.CONSTRAINT_SCHEMA = k.CONSTRAINT_SCHEMA AND r.CONSTRAINT_NAME = k.CONSTRAINT_NAME
  WHERE k.TABLE_SCHEMA = DATABASE() ORDER BY k.REFERENCED_TABLE_NAME, k.TABLE_NAME;
  ```
- [ ] Capture duplicate indexes:
  ```sql
  SELECT TABLE_NAME, INDEX_NAME, NON_UNIQUE, GROUP_CONCAT(COLUMN_NAME ORDER BY SEQ_IN_INDEX) AS cols
  FROM information_schema.STATISTICS WHERE TABLE_SCHEMA = DATABASE()
  GROUP BY TABLE_NAME, INDEX_NAME, NON_UNIQUE ORDER BY TABLE_NAME, cols, INDEX_NAME;
  ```
- [ ] Capture data that later migrations depend on:
  ```sql
  SELECT COUNT(*) FROM Products WHERE stock IS NULL;                                   -- Phase 4.3
  SELECT id, finalPrice, ROUND(supplyPrice*(1+margin/100),2) AS correct FROM Products
   WHERE finalPrice <> ROUND(supplyPrice*(1+margin/100),2);                            -- Phase 5.1
  SELECT userId, COUNT(*) FROM Addresses WHERE isDefault = 1 GROUP BY userId HAVING COUNT(*) > 1; -- Phase 5.4
  SELECT TABLE_NAME, TABLE_COLLATION FROM information_schema.TABLES WHERE TABLE_SCHEMA = DATABASE(); -- Phase 4.4
  SELECT @@version;
  ```
- [ ] Local test database = **MySQL 8** (`DB/docker-compose.yml`), same major version as production.
  MariaDB differs in DDL (e.g. `DROP INDEX IF EXISTS` exists only in MariaDB).

## Phase 1 — Tooling

- [ ] `npm i umzug` (BE).
- [ ] `src/db/migrator.ts`:
  ```ts
  new Umzug({
    migrations: { glob: ["migrations/*.{js,ts}", { cwd: __dirname + "/.." }] },
    context: sequelize.getQueryInterface(),
    storage: new SequelizeStorage({ sequelize, tableName: "SequelizeMeta" }),
    logger: console,
  });
  ```
- [ ] Concurrency: umzug has no lock. Wrap runs in `SELECT GET_LOCK('vendo_migrations', 300)` /
  `RELEASE_LOCK` so two instances/deploys can't migrate at once.
- [ ] Scripts: `migrate` (up), `migrate:down` (one step), `migrate:status`, `migrate:create <name>`
  (template file `YYYYMMDDHHmm-name.ts`). Dev via ts-node, production via compiled `dist/`
  (check `tsc` includes `src/migrations`).
- [ ] Migration conventions (write them into the README):
  - Never import models in migrations — use `queryInterface` or raw SQL (models change, migrations must not).
  - One concern per migration; always write `down`.
  - MySQL DDL is **not transactional** — keep each migration small so a failure leaves a known state;
    make data backfills re-runnable.
  - Name every index and constraint explicitly.
  - Renames / drops / NOT NULL: **expand → migrate code → contract** over separate deploys.
  - Test `up → down → up` on a fresh MySQL 8 DB and on a copy of production data.

## Phase 2 — Baseline

- [ ] `0001-baseline`: `CREATE TABLE` statements taken from `prod-schema.sql` (cleaned of
  `AUTO_INCREMENT=` counters), **including production's current quirks** (duplicate indexes, FK
  names). Fixing them is Phase 4, not the baseline.
- [ ] Verify: build a fresh DB from migrations only, dump it with `--no-data`, diff against
  `prod-schema.sql` (normalise `AUTO_INCREMENT` and table-option noise). Must be identical.
- [ ] Mark the baseline as applied on production **without running it**:
  `INSERT INTO SequelizeMeta (name) VALUES ('0001-baseline.js');` (or a `migrate:mark-baseline` script).
  Same for any other existing environment (staging, demo).

## Phase 3 — Switch over

- [ ] Remove `DB_SYNC`, `config/schemaSync.ts` and the sync call from `app.ts`; remove `DB_SYNC` from `.env.example`.
- [ ] List columns the interim sync kept but no model uses (search logs for `[schema-sync]`, or compare
  `information_schema.COLUMNS` with the models) and drop them in a reviewed migration.
- [ ] Bootstrap in `server.ts`: connect DB → `listen` → start reconciliation job, and exit(1) if the DB
  is unreachable (today a startup failure is only logged and the job silently never starts).
- [ ] Railway: pre-deploy command `npm run migrate` (decision 2). A failed migration must fail the deploy.
- [ ] Seed (`seed.ts`): replace `sync({ force: true })` with: run migrations → truncate tables
  (`SET FOREIGN_KEY_CHECKS=0; TRUNCATE …`) → insert. Keep `seed-guard.ts`.
- [ ] Update README (local setup: `docker compose up` → `npm run migrate` → `npm run seed`),
  `start-dev.ps1`.

## Phase 4 — Schema hygiene

### 4.1 Duplicate unique indexes
- [ ] Migration: for each table, find unique indexes with an identical column list (from
  `information_schema.STATISTICS`) and `DROP INDEX` all but one. Build the statements dynamically —
  the count differs per environment (`code_2 … code_N`).
- [ ] Rename the survivor to an explicit name (`ux_discount_codes_code`, `ux_product_categories_name`).
- [x] Models: column-level `unique: true` replaced with named indexes in `category.model.ts` and
  `discountCode.model.ts` (done as an interim fix). Update the names there if the survivor is renamed.

### 4.2 Foreign keys: explicit names and correct delete rules (review Step 3 #4)
Actual rules found locally (production may differ — use the Phase 0 query):

| FK | Actual | Proposed |
|---|---|---|
| Orders.userId → Users | CASCADE | **RESTRICT** (financial history) |
| OrderProducts.orderId → Orders | NO ACTION | RESTRICT |
| Reviews.orderId → Orders | NO ACTION | RESTRICT |
| Carts.userId → Users | CASCADE | CASCADE |
| CartProducts.cartId → Carts | NO ACTION | CASCADE |
| Addresses.userId → Users | NO ACTION (code declares CASCADE) | per decision 3 (CASCADE if anonymization deletes addresses) |
| DiscountCodes.userId → Users | NO ACTION (code declares CASCADE) | per decision 3 |
| Reviews.userId → Users | NO ACTION | RESTRICT (or SET NULL + nullable, to keep reviews after anonymization) |
| Products / CartProducts / OrderProducts / Reviews → Products, Products → ProductCategories | NO ACTION | RESTRICT (products are soft-deleted) |
| Carts/Orders.discountCodeId → DiscountCodes | SET NULL | SET NULL |

- [ ] One migration per table: `ALTER TABLE x DROP FOREIGN KEY <old>, ADD CONSTRAINT fk_x_col FOREIGN KEY … ON DELETE …`
  (old names come from Phase 0; differ per environment → look them up dynamically).
- [ ] `models/index.ts`: declare each relation **once**, with the same `onDelete` as the database.
- [ ] If decision 3 = anonymize: `users.service.anonymize(userId)` (replace email, clear password,
  delete addresses/cart) — code change, no schema change needed beyond the FK rules.

### 4.3 `Products.stock` NOT NULL
- [ ] Backfill `UPDATE Products SET stock = 0 WHERE stock IS NULL;` then
  `ALTER TABLE Products MODIFY stock INT UNSIGNED NOT NULL DEFAULT 0;` Model: `allowNull: false`.

### 4.4 Charset / collation
- [ ] If any table is not `utf8mb4`: `ALTER TABLE … CONVERT TO CHARACTER SET utf8mb4 COLLATE utf8mb4_0900_ai_ci`
  (locks the table — run off-peak). Add `define: { charset: "utf8mb4" }` in `config/database.ts`.
  Found this session: the seed fails on a latin1 database (product names contain `−`, `°`).

### 4.5 Order status values
- [ ] Code: give `OrderStatuses` explicit values (`Pending = 0, …`) + "never reorder" comment.
- [ ] Optional migration: `CHECK (status BETWEEN 0 AND 4)` (enforced from MySQL 8.0.16).

## Phase 5 — Data-model fixes (expand / contract)

### 5.1 `finalPrice` as a MySQL generated column
- [ ] Decide on stale rows first (decision 5).
- [ ] Deploy A (code): stop writing `finalPrice` — remove the `beforeValidate`/`beforeUpdate` price
  hooks and exclude the attribute from inserts/updates (MySQL rejects explicit values for generated columns).
- [ ] Deploy B (migration): `ALTER TABLE Products MODIFY finalPrice DECIMAL(10,2)
  GENERATED ALWAYS AS (ROUND(supplyPrice * (1 + margin / 100), 2)) STORED NOT NULL;`
  (MySQL allows converting a normal column to a STORED generated column.)
- Fixes: static `Product.update` bypassing the hook (review Step 3 "other issues"), and the class of bug fixed this session.

### 5.2 `OrderProducts.supplyPriceAtPurchase` (review Steps 3 & 8)
- [ ] Expand: `ADD COLUMN supplyPriceAtPurchase DECIMAL(10,2) NULL`.
- [ ] Backfill from current `Products.supplyPrice` (best available — document that historical rows are
  approximate).
- [ ] Code: write it in `createPaymentIntent`; analytics use it instead of `p.supplyPrice`.
- [ ] Contract: `MODIFY … NOT NULL` after all rows are filled.

### 5.3 Remove `DiscountCodes.orderId` (duplicates `Orders.discountCodeId`, can drift)
- [ ] Code: stop reading/writing it (webhook sets it; `cancelOrder` never resets it).
- [ ] Contract: `ALTER TABLE DiscountCodes DROP COLUMN orderId;` (next deploy).

### 5.4 One default address per user
- [ ] Clean existing duplicates (Phase 0 query; keep the most recent).
- [ ] `ADD COLUMN defaultForUser INT UNSIGNED GENERATED ALWAYS AS (IF(isDefault, userId, NULL)) STORED,
  ADD UNIQUE INDEX ux_addresses_default (defaultForUser);`
- [ ] Code: `setDefaultAddress` / `createAddress` already clear the old default in a transaction — keep
  the order (clear first, then set).

### 5.5 Money in integer cents (review Steps 3, 5, 6)
- Large, cross-cutting (DB, API, FE, Stripe amounts). Separate project — plan after Phases 1–5.

## Phase 6 — Tables and columns for later steps

Create each together with the feature that uses it (not up front):

| Migration | For |
|---|---|
| `StripeEvents(id VARCHAR PK, type, receivedAt, processedAt)` | Step 6 #4 — webhook idempotency |
| `Orders.paidAt, shippedAt, deliveredAt, cancelledAt, cancellationReason` (optional — `OrderStatusHistory` already records who/when/why) | Step 7 |
| `OrderStatusHistory` and `Outbox` **already exist** (created by the interim sync in Step 7) — include them in the baseline, with their named indexes (`ix_order_status_history_order`, `ux_outbox_dedupe_key`, `ix_outbox_status_next_attempt`). | Step 7 #3, #4 |
| `RefreshTokens(id, userId, tokenHash, expiresAt, replacedBy, revokedAt)` (refresh-token model, Step 4 #1 option B). `Users.tokenVersion` already exists (added by the interim sync) — include it in the baseline. | Step 4 #1 / #4 |
| `Users.emailVerifiedAt` + `EmailVerificationTokens` | Step 8 #3 |
| `INDEX ix_orders_status_created (status, createdAt)` | Step 8 — analytics |
| `FULLTEXT INDEX ft_products_search (name, description)` (optional) | Step 8 — search |

## Verification checklist (every phase)

- [ ] `npm run migrate` on a fresh MySQL 8 DB, then `npm run seed`, then the API smoke tests.
- [ ] `migrate:down` → `migrate` round-trip succeeds.
- [ ] Run against a restored copy of production data before deploying.
- [ ] After deploy: `migrate:status` clean; re-run the Phase 0 FK / index queries and compare with the
  expected state.
