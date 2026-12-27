# Vendo — Fixes Applied & Next Steps

Session date: 2026-12-24. This document records what was fixed in this session (based on
`ARCHITECTURE-REVIEW.md`), what was deliberately postponed to other sessions, and what is still open.

- Section 1 — Before you deploy (required config / DB changes)
- Section 2 — Fixed in this session (issue → fix)
- Section 3 — Planned for other sessions (migrations, cart state refactor)
- Section 4 — Step 6: Checkout & Stripe payments (not done yet)
- Section 5 — Step 8: Email, admin analytics, raw SQL (not touched yet)
- Section 6 — Remaining open issues (lower priority + findings from this session)
- Section 7 — How things were tested (reusable for the next sessions)
- Section 8 — Files added / changed
- Section 9 — Later session: error logging and alerts (2026-12-26)

---

## 1. Before you deploy

| # | What | Why |
|---|---|---|
| 1 | **`DB_SYNC=true` on Railway** for the first deploy (or create the schema changes by hand, below). | New column `Users.tokenVersion` (Step 4) and new tables `Outbox`, `OrderStatusHistory` (Step 7). **Without `tokenVersion` every login fails with 500.** |
| 2 | Manual alternative to 1: `ALTER TABLE Users ADD COLUMN tokenVersion INT UNSIGNED NOT NULL DEFAULT 0;` and boot once with `DB_SYNC=true` to create the two tables. | Same as above. |
| 3 | Set `TRUST_PROXY=1` (default) on Railway; `0` if the API is ever exposed without a proxy. | Rate limits must see the real client IP. Too high a value lets clients spoof IPs via `X-Forwarded-For`. |
| 4 | Optional: `ADMIN_ALERT_EMAIL=<ops address>`. | Alerts for repaired orders and side effects that failed after all retries. Without it they only go to the log and Sentry (Section 9). |
| 5 | Review stale product prices in production (query below) before deciding to correct them. | The `finalPrice` bug (2.2) may have left old prices in the DB. |
| 6 | Decide on `FE/src/environments/environments.prod.ts`. | The Stripe publishable key was blanked in the working tree **before** this session. An empty key breaks checkout on Vercel; a `pk_test_…` key is public by design. `X_CSCAPI_KEY` is unused. |

```sql
SELECT id, name, supplyPrice, margin, finalPrice,
       ROUND(supplyPrice * (1 + margin / 100), 2) AS correctPrice
FROM Products
WHERE finalPrice <> ROUND(supplyPrice * (1 + margin / 100), 2);
```

Existing JWTs stay valid after the deploy (no forced logout); they are revoked by the user's next password change.

---

## 2. Fixed in this session

### 2.1 Repository hygiene

| Issue | Fix |
|---|---|
| Source Control showed ~185 modified files. All but one differed only in line endings (CRLF in the working tree, LF in git); there was no `.gitattributes`. | The 184 line-ending-only files were restored from git (content identical). Added `.gitattributes` (`* text=auto eol=lf`) so it cannot happen again. The only real change left was `environments.prod.ts` (see 1.6). |

### 2.2 Bug found during the session: product price not updated on edit

| Issue | Fix |
|---|---|
| Editing a product's margin or supply price never updated `finalPrice` (customers kept paying the old price). `finalPrice` was computed in a `beforeValidate` hook, but on update Sequelize decides which columns to save *before* that hook runs, so the new value was silently dropped. Reproduced on the original code. | `product.model.ts`: one `computeFinalPrice` helper; `beforeValidate` kept for creates (NOT NULL check) and a new `beforeUpdate` hook that recomputes the price and adds `finalPrice` to the saved columns. Comment warns that static `Product.update()` skips hooks. Long-term: generated column (migration plan 5.1). |

### 2.3 Step 2 — Backend layering

**#1 Authorization was opt-in per handler** — every controller had to remember `if (!isAdmin(...))`
(38 copies); forgetting one would expose an endpoint. Wrong role returned 401 instead of 403.
- Fix: `requireRole(...roles)` middleware (`authenticate.middleware.ts`), applied at router level:
  `router.use(authenticate, requireRole(Admin))` in `routes/admin/index.ts`; customer-only routers
  (cart, address, order) likewise; reviews per route (GET stays public). All 38 inline checks and
  `isAdmin()` removed. Wrong role → **403**, no/invalid token → 401.

**#2 Error handler misclassified errors** — expired/invalid JWT, malformed input, Sequelize
unique/FK/validation errors, bcrypt type errors and CORS rejections all returned **500** and
leaked internal messages (including SQL constraint names); 500s were never logged. Concurrent
duplicate registrations/categories produced 500s.
- Fix: `errors/AppError.ts` (`BadRequest/Unauthorized/Forbidden/NotFound/Conflict`) and a new
  `errorHandler`: JWT expired/invalid → 401, `ZodError` → 400 with field list, unique → 409,
  FK/validation → 400, body-parser errors keep their status, legacy `throw { status, message }`
  still supported; anything unknown → generic 500 **logged with stack trace**. CORS → 403.
  Duplicate email on register → 409 (was 400/404).

**#3 No input validation / mass assignment** — controllers passed `req.body` straight to the ORM:
a customer could create an address on **another user's account** (`userId` override, verified),
an admin could set `id`, `starReview`, `createdAt`, or activate a product in an inactive category;
no type checks (negative quantities, 6-star reviews, status 99, `javascript:` image URLs).
- Fix: `zod` schemas (`src/validation/*.schemas.ts`) + `validate({ params, body })` middleware on
  every route with a body or `:id`. Strict objects reject unknown fields; server-owned fields are
  never accepted; DECIMAL strings from the admin form are accepted; server-side password rule
  (same as the FE, max 72 chars for bcrypt). `createAddress` lists fields explicitly with `userId`
  from the token; `createProduct` refuses active products in inactive categories.
  The guest-cart merge strips (not rejects) unknown keys because it comes from localStorage.

*#4 (business logic in controllers) was not done as a step; parts of it are now covered by the
services added later: `orders.service`, `outbox.service`, `cartTotals.service`, `token.service`.*

### 2.4 Step 3 — Data model & schema management

| # | Issue | Fix |
|---|---|---|
| 1 | Address mass assignment (cross-account write) | Fixed in 2.3 #3. |
| 2 | `npm run seed` drops all tables (`sync({ force: true })`) in whatever DB `.env` points to — verified: it wiped a "real customer" row with `NODE_ENV=production`. | `src/seed-guard.ts`: prints the target; refuses non-local `DB_HOST` or `NODE_ENV=production` unless `SEED_CONFIRM=<DB_NAME>` is set (e.g. to reset the demo on purpose). |
| 3 | Schema managed by `sync({ alter: true })`: verified it **dropped a column with its data**, added a duplicate unique index on every boot (`code_2`, `code_3`… → "Too many keys" after ~60 deploys), rebuilt FKs on every boot. | **Interim** (real fix = migrations, Section 3.1): `config/schemaSync.ts` keeps automatic updates (new tables/columns/indexes, column changes) but **never drops columns** — it logs `[schema-sync] … NOT dropped (data kept)`. Column-level `unique: true` on `categoryName` / `code` replaced by named indexes with the existing names, so no new duplicates. `DB_SYNC=true` stays the default. |
| 5 | Password hash loaded by every query (latent leak); static `User.update({ password })` and `bulkCreate` without hooks stored **plain-text** passwords (verified). | `User` default scope excludes `password`; `User.scope("withPassword")` only in login / change password; `toJSON()` never serializes it; `beforeBulkCreate` / `beforeBulkUpdate` force the hashing hook. `checkPassword()` fails loudly if the hash wasn't loaded. |

*#4 (User → Order `ON DELETE CASCADE`) needs migrations → Section 3.1.*

### 2.5 Step 4 — Authentication & authorization

**#1 No token revocation** — a stolen token kept working after a password change; a demoted admin
kept admin access until the token expired; logout was client-only.
- Fix (option A): `Users.tokenVersion`, embedded as `tv` in every JWT (`services/token.service.ts`).
  `authenticate` loads `id, role, email, tokenVersion` by PK on each request: revoked tokens → 401,
  and **the role comes from the DB** (demotion is immediate). Password change increments the version
  (revokes all sessions) and returns a fresh token for the current session; FE stores it (storefront
  and admin). FE interceptor now handles **server** 401s: clears session, resets badge, goes to `/vendo`.
  Logout button still logs out only the current device.

**#2 User enumeration on login** — different messages for unknown email vs wrong password, and
timing was fully separable (3.2 ms vs 67.2 ms median).
- Fix: single `401 "Invalid email or password"` and a dummy bcrypt comparison for unknown emails.
  Measured after: 67.3 ms vs 68.1 ms (overlapping).

**#3 No brute-force protection / security headers** — 200 wrong passwords in 13.5 s were never
blocked; the API sent `X-Powered-By: Express` and no security headers.
- Fix: `express-rate-limit` (`middlewares/rateLimit.middleware.ts`): login 10 / 15 min per IP and
  5 **failed** / 15 min per account; register 5 / hour per IP; 429 + `Retry-After`.
  `trust proxy` via `TRUST_PROXY`. `helmet()` on the API.

*#4 (JWT in localStorage, no CSP) was not done → Section 6.*

### 2.6 Step 5 — Cart & frontend state

**#1 Guest cart lost when the merge fails** — `login.component` deleted `localCart` before the merge
request; a network error or one stale product id wiped the guest cart (verified in the browser), and
the user saw an error toast although the login had succeeded.
- Fix: `CartService.mergeGuestCart()` deletes the guest cart only after the server confirms; on
  failure it keeps it, shows an info toast, and `app.component` retries on the next app start.

**#2 Merge endpoint unchecked and all-or-nothing** — merged inactive products and 100 units of a
product with stock 3 (cart total $3,960); one unknown id failed the whole batch; users without a
cart row got 404.
- Fix: `bulkUpdateCart` handles each item in one transaction: unknown / inactive product or
  category → skipped, over stock → capped, duplicates combined, cart created if missing; returns
  `{ message, merged, adjusted, skipped }` shown as a toast. `GET /cart` also creates a missing cart
  (returns an empty cart instead of 404).

**#3 Prices computed in four places** — cart table, checkout panel, `GET /cart` and
`createPaymentIntent` rounded differently: 13 of 630 test carts showed a total 1 cent different from
the Stripe charge, 17 showed lines that did not add up. The checkout panel also read the subtotal
only once, so it showed a **stale total** after a quantity change on the same page.
- Fix: `services/cartTotals.service.ts` → `computeCartTotals()` in **integer cents** (discount rounded
  once, half-up). Used by `GET /cart` (new `totals` field; `totalPrice` kept) and by
  `createPaymentIntent` (Stripe amount and saved order). FE only displays server totals, kept in
  `CartService.totals$` and refreshed after quantity/discount changes; guests (no discounts) use
  `guest-cart-totals.ts` with the same cents arithmetic. Verified: Stripe amount = displayed total =
  saved order total for all previously mismatching carts.

*#4 (unstructured cart state) → Section 3.2.*

### 2.7 Step 7 — Order lifecycle

Decisions taken: Shipped orders can be cancelled (refund **and** restock); sold-out products are not
reactivated automatically; alerts by email to `ADMIN_ALERT_EMAIL`; status history and
`allowedTransitions` included.

**#1 Cancelling a paid order never restocked** (verified: stock stayed 0, product stayed hidden).
- Fix: Paid/Shipped → Cancelled restocks each line in the same transaction. Products stay inactive
  (admin decides).

**#2 Non-atomic transitions** — "ship" and "cancel" sent together both returned 200; the customer got
both emails and a refund.
- Fix: the order row is locked (`SELECT … FOR UPDATE`) and the rule re-checked; the loser gets
  **409 "Order #X is Cancelled and cannot be changed to Shipped. Please refresh."** with no side effects.

**#3 Five paths changed status, each with different side effects; state machine used by one.**
- Fix: `services/orders.service.ts` → `transitionOrder(orderId, to, actor, options)` is the only way
  to change a status. Rule table `ORDER_TRANSITION_RULES` (from → to → admin/customer/system) in
  `enums/order-enums.enum.ts`. Every change writes `OrderStatusHistory` (who, when, reason).
  Side effects: restock, release discount code (when an unpaid order is cancelled), refund and emails
  through the outbox. Admin status change, customer cancel, webhook (succeeded / failed / canceled) and
  reconciliation all use it. Order detail API returns `allowedTransitions` and `statusHistory`; the FE
  copy of the rules was removed; admin drawer shows a History section and the server's 409 message.

**#4 Side effects lost on failure** — refunds and emails were fire-and-forget (`.catch(console.error)`).
- Fix: transactional outbox (`models/outbox.model.ts`, `services/outbox.service.ts`). Rows are inserted
  in the same transaction as the status change; a worker (every 10 s) executes them with retries
  (1 min, 5 min, 30 min, 2 h, 6 h), then marks them `failed` and sends an admin alert. Refunds use
  Stripe idempotency keys (`refund-order-<id>`); `dedupeKey` guarantees each side effect is queued once.

**#5 Reconciliation detected paid-but-stuck orders and never fixed them** (logged "CRITICAL" every
15 min forever).
- Fix: webhook fulfilment extracted to `fulfilOrder()`, shared by webhook and reconciliation;
  reconciliation fulfils the order and alerts the admin. Also: first run 1 min after boot, no
  overlapping runs, 50 orders per run, one instance at a time (`GET_LOCK`).

Side effects on Step 6 (see Section 4): duplicate webhook deliveries no longer decrement stock twice,
fulfilment uses `order.userId`, the out-of-stock refund moved out of the DB transaction and now emails
the customer.

---

## 3. Planned for other sessions

### 3.1 Versioned migrations (umzug) — see `MIGRATIONS-PLAN.md`

The full step-by-step plan is in `MIGRATIONS-PLAN.md`. Summary:

- **Why:** `sync({ alter: true })` cannot be made safe (FK rebuilds on every boot, risky column
  changes, renames lose data, no history/rollback). The interim `schemaSync.ts` only prevents column
  drops and index growth.
- **Phases:** 0 backups + capture prod schema/FKs/indexes → 1 umzug tooling (`migrate`, `migrate:down`,
  `migrate:status`, lock) → 2 baseline from production's real schema, marked as applied → 3 remove
  `DB_SYNC`/`schemaSync.ts`, Railway pre-deploy `npm run migrate`, seed runs migrations →
  4 hygiene (drop duplicate indexes, named FKs with correct delete rules = **Step 3 #4**, `stock NOT NULL`,
  utf8mb4, explicit enum values) → 5 data-model fixes (`finalPrice` generated column,
  `supplyPriceAtPurchase`, drop `DiscountCodes.orderId`, one default address per user, integer cents)
  → 6 tables for later features (`StripeEvents`, refresh tokens, email verification, analytics indexes).
- **Must be in the baseline:** `Users.tokenVersion`, `Outbox`, `OrderStatusHistory` (already created
  by the interim sync).
- **Open decisions:** production schema dump, Railway pre-deploy setup, user deletion policy
  (RESTRICT vs anonymize), demo reseeding.

**Step 3 #4 — User → Order delete rules (done with migrations).** Found locally: `Orders.userId` is
`CASCADE`, but `OrderProducts → Orders`, `Addresses/DiscountCodes/Reviews → Users` are `NO ACTION`
(the code declares CASCADE on both sides inconsistently). Result: no customer can be deleted at all
(every user has a discount code), order history is protected only by accident, and orders without
lines *are* silently deleted with the user. Production may differ — check with the query in
`MIGRATIONS-PLAN.md` Phase 0. Plan: explicit named FKs with RESTRICT for financial data, relations
declared once, anonymization instead of deletion.

### 3.2 Step 5 #4 — Cart state refactor (`CartStore`)

**Problem (verified):** cart state is spread over public RxJS subjects that ~10 files push into.
- The badge (`cartItemsSubject$`) is set from 8 files, often as `value + qty` (manual bookkeeping).
- `cart-table` empties its product list whenever the badge reaches 0 (hidden coupling).
- Drift: a guest adding more than the stock stores the capped quantity but the badge adds the full
  amount (`cart.service.ts` `addToCart`); re-order from the profile adds the *requested* quantities to
  the badge, not what the server stored; stale product ids in `localCart` still count.
- No multi-tab sync for guests (no `storage` listener); duplicate `GET /cart` requests (cart table and
  checkout panel).
- Two code paths behave differently (guest add silently caps at stock, server add rejects).
- Interim piece added this session: `CartService.totals$` (server totals) — to be absorbed.

**Plan:**
- `CartStore` service with private **signals**: `items`, `discount`, `totals` (from the server),
  `status`; `computed` `count`, `hasUnavailable`.
- Methods are the only mutators: `load()`, `add()`, `setQuantity()`, `remove()`, `mergeGuestCart()`,
  `applyDiscount()`, `removeDiscount()`, `clear()` (logout); optimistic update with rollback on error.
- `CartBackend` interface with `LocalCartBackend` (localStorage, `storage` event for multi-tab) and
  `ServerCartBackend` (API); the store switches backend when the session changes.
- Badge = `count()`; remove `cartItemsSubject$`, `discountSubject$`, `unavailableItems$`, `cartSynced$`
  and the badge → cart-table coupling; one `GET /cart` per change.
- Optionally later: server-side anonymous cart (guest token cookie) → a single code path.
- Testable fully offline (same browser scripts as this session).

---

## 4. Step 6 — Checkout & Stripe payments (not done yet)

Status after this session: the building blocks now exist (`transitionOrder()`, `fulfilOrder()`, the
outbox with retries and idempotency keys, `computeCartTotals()`), so most Step 6 fixes become small
changes in one place.

### High priority

| # | Issue | Status | Proposed fix |
|---|---|---|---|
| 1 | **Customer charged with no order and no refund.** Reconciliation, customer cancel and `payment_failed` cancel the *order* but leave the PaymentIntent confirmable; a late confirmation → `succeeded` webhook → order not Pending → ignored. | Open (alerts since Section 9, refund by hand) | Before cancelling a Pending order, `stripe.paymentIntents.cancel()` synchronously; if Stripe says it already succeeded → `fulfilOrder()` instead. In `fulfilOrder()`, `succeeded` for a Cancelled order → queue `refund.order` + admin alert. |
| 2 | **Webhook fulfilment errors return 200** → Stripe never retries → paid order stuck. | Open (kept deliberately, alerts since Section 9) | Return 500 when `fulfilOrder()` throws; retries are now safe (row lock + Pending check). Reconciliation is the safety net. |
| 3 | **Discount reservation leaks when PaymentIntent creation fails** (`used = true` before `paymentIntents.create`, outside the try/catch). | Open | Move PI creation inside the compensating block that releases the code (or reserve the code in the same transaction as the order insert, after the PI exists). |
| 4 | **Duplicate webhook deliveries double-decrement stock.** | **Partly fixed** (3 simultaneous deliveries → stock taken once, via the row lock in `fulfilOrder`). | Add `StripeEvents(id PK, type, receivedAt, processedAt)` and skip already-processed `event.id`s. |
| 5 | **`metadata.userId` used instead of `order.userId`.** | **Fixed** (`fulfilOrder` uses `order.userId`). | Remove the unused `metadata.cartId`. |
| 6 | **Every Pay click creates a new PaymentIntent + order** → discount lost after a decline, one Cancelled order per decline. | Open | One PaymentIntent per checkout (stored on the cart), amount updated on cart changes, client secret reused after a decline, cancelled only on abandonment. |

### Other issues

- Refund on stock shortage ran inside the DB transaction — **fixed** (now queued in the outbox after commit, with idempotency key, and the customer gets a cancellation email).
- Webhook does not verify `amount_received` / `currency` against the order.
- FE shows "Order placed successfully!" before fulfilment; non-final statuses (`processing`) show nothing — show "Processing…" and poll the order status.
- Server cart is cleared asynchronously by the webhook → a second checkout for the same items is possible; the webhook clears the *entire* cart including items added after checkout started.
- Float money math in checkout — **fixed at API level** (`computeCartTotals`, integer cents); DB columns still DECIMAL (migration plan 5.5).
- No idempotency key on `paymentIntents.create` (refunds now have one).
- Unhandled events: `charge.refunded`, `charge.dispute.created` (update order + alert).
- Legacy Card Element → Payment Element; currency hard-coded `usd` while shipping to EU; `hidePostalCode: true`.
- Product rows were locked one by one in unspecified order — **fixed in `fulfilOrder`** (one query, ordered by id).

### Testing offline
Signed webhook events can be generated locally (`stripe.webhooks.generateTestHeaderString` with
`STRIPE_LOCAL_WEBHOOK_SECRET`); outgoing Stripe calls can be stubbed in a harness (Section 7).
Real card confirmation / 3-D Secure needs internet and Stripe test keys.

---

## 5. Step 8 — Email, admin analytics, raw SQL (not touched yet)

### High priority

| # | Issue | Status after this session | Proposed fix |
|---|---|---|---|
| 1 | **Analytics metrics inconsistent:** profit ignores discounts and uses the *current* `supplyPrice`; category revenue (pre-discount lines) doesn't sum to total revenue (post-discount); discount chart has no status filter (includes abandoned/declined checkouts); dashboard category filter mixes order totals and line totals. | Open | Define metrics once: a `paid_order_lines` view/repository with line revenue, allocated discount, cost at purchase, profit; all charts use it. Needs `supplyPriceAtPurchase` (migration plan 5.2). |
| 2 | **Registration not atomic:** user, cart and discount code are created in separate statements; a failure leaves a broken account and retry says "user exists". | Open (missing carts are now created on demand by `GET /cart` and the merge) | Wrap in `sequelize.transaction`; queue the welcome email in the outbox (after commit). |
| 3 | **Welcome-discount abuse / unverified emails:** unlimited accounts = unlimited 10 % codes; welcome mails to addresses never verified; bots can exhaust the Brevo quota. | **Mitigated** (registration rate limit 5/hour/IP) | Email verification before issuing the code (`Users.emailVerifiedAt` + tokens); optionally bind first-order discounts to the card fingerprint. Also fixes the registration enumeration (409 "user exists"). |
| 4 | **Emails silently lost; app can't boot without Brevo.** | **Partly fixed:** order emails (confirmation, shipped, delivered, cancelled) go through the outbox with retries. Still open: the **welcome email** is fire-and-forget; `config/mailer.ts` throws at import without `BREVO_API_KEY`; `fetch` has no timeout. | Welcome email via outbox; `Mailer` interface with `ConsoleMailer` (dev/tests) and `BrevoMailer`; `AbortSignal.timeout(10_000)`. |

### Other issues

- User/admin input (shipping address, product names) interpolated **unescaped** into email HTML — escape or use a template engine / Brevo templates. (Admin alerts added this session are escaped.)
- No plain-text email part; `$` hard-coded; leftover `from: GMAIL_USER`, `transporter` naming, unused `nodemailer` / `@types/nodemailer` dependencies.
- Deliverability: send from an owned, DKIM/SPF/DMARC-authenticated domain.
- Daily analytics buckets use UTC — convert to the shop time zone; empty periods missing from time series (zero-fill).
- Analytics `startDate/endDate` and other query strings not validated (request *bodies/params* are validated since this session; query strings are not — Express 5 `req.query` is read-only, needs a different mechanism).
- `DATE(o.createdAt) BETWEEN …` is non-sargable; no index on `Orders(status, createdAt)`.
- Dashboard category filter loads all order ids into Node → `IN (…)`; queries run sequentially; pool size default 5.
- Storefront search `LIKE '%term%'` on name + TEXT description = full scan; `%`/`_` not escaped.
- Raw SQL with untyped `any[]` results and `parseFloat || 0`; move to typed repositories (or Kysely).
- `createReview` averages ratings in JS (race between concurrent reviews) — use one SQL `AVG/COUNT`.
- Analytics scaling path: indexes → short cache → daily summary tables → read replica.

---

## 6. Remaining open issues (lower priority and findings from this session)

### Step 1 — System shape & deployment (reviewed, not applied)
- **`start-dev.ps1` webhook hint is wrong:** `localhost:3000/order/webhook` → must be `localhost:3000/webhook` (verified: 404 vs 400). Also mention that the `whsec_…` from `stripe listen` goes into `STRIPE_LOCAL_WEBHOOK_SECRET` and `STRIPE_WEBHOOK_SECRET` must be empty locally (it takes precedence).
- **README claims "JWT access + refresh tokens"** — only one 1 h access token exists (now revocable via `tokenVersion`). Fix the wording or implement refresh tokens (Step 4 option B).
- `npm run dev` uses `set NODE_ENV=dev && …` — Windows-only; on Linux/macOS `NODE_ENV` is not set at all (verified). Use `cross-env`.
- Server-side `stripe` package in `FE/package.json` is unused — remove.
- No tests in BE or FE. `start-dev.ps1` is Windows-only.
- No "local setup" section in the README (a fresh clone cannot boot without Stripe/Brevo keys).

### Step 2 — Backend layering
- #4 service layer only partially done (orders, outbox, cart totals, tokens); address/discount/registration logic still in controllers.
- Import-time side effects (`config/stripe.ts`, `config/mailer.ts`, `order.controller.ts` throw on import; `app.ts` connects the DB and starts jobs on import; `listen()` doesn't wait for the DB).
- Manual transactions with early returns (e.g. `createAddress`, `createPaymentIntent`); prefer managed `sequelize.transaction(async t => …)`.
- `strict: false`, many `any`; 56 legacy `throw { status, message }` (still supported; convert to `AppError` gradually).
- Raw SQL scattered in controllers; inconsistent REST naming (`POST /products/create`, `PATCH /cart/updateProduct`); try/catch boilerplate (Express 5 forwards async errors).
- 155 pre-existing ESLint errors (mostly `seed.ts`); all files added this session are lint-clean.

### Step 3 — Data model
- Integer enums depend on declaration order (`OrderStatuses`); give explicit values (migration plan 4.5).
- `finalPrice` should become a generated column (hook bug fixed; migration plan 5.1).
- No `supplyPriceAtPurchase` on order lines (historical profit changes with costs).
- `starReview` / `reviewsCount` computed from different sources, race between concurrent reviews.
- `DiscountCodes.orderId` duplicates `Orders.discountCodeId` (now reset on release; drop in migration plan 5.3).
- Invariants only in app code: one default address per user (we saw a user end up with two defaults before the address fix), bulk product activation skips the inactive-category check.
- `Product.stock` lacks `allowNull: false`; DB charset not set explicitly (seed fails on latin1 databases).
- Money stored as DECIMAL and handled as floats outside the cart/checkout path (integer cents: migration plan 5.5).
- bcrypt cost 10 (consider 12 with rehash-on-login).

### Step 4 — Authentication
- **#4 JWT in localStorage, no CSP** (high priority, not done). Plan: security headers + CSP in `FE/vercel.json`; set `inlineCritical: false` in `angular.json` first (the build uses an inline `onload` handler that a strict CSP blocks → unstyled site). Verify Stripe on a Vercel preview. Later: hybrid token model (refresh token in an HttpOnly cookie) — needs the API on the same site (Vercel rewrite `/api/*` → Railway, or a custom domain); separate admin origin.
- `jwt.verify` without pinned `algorithms` / `issuer` / `audience`; `JWT_SECRET` strength not validated at boot; email in the JWT payload.
- No "log out everywhere" button (password change does it); no MFA / stricter session policy for admins; admins can't preview the storefront.
- Rate-limit counters are in memory (fine for one instance; Redis/MySQL store for several); per-account limit allows a 15-minute lockout of a victim (accepted trade-off).
- Registration still reveals whether an email exists (needs email verification, Step 8 #3).

### Step 5 — Cart
- Lost update in `updateCartProduct` (read → add in JS → save); use an atomic increment.
- Storefront filters live in a subject, not in URL query params (not shareable, Back button doesn't restore them).
- Seed data: 48 of 57 seeded customers have no cart row (now handled by `GET /cart` / merge creating it, but the seed should create them).
- Remaining drift items are covered by the `CartStore` plan (3.2).

### Step 7 — Order lifecycle
- Reconciliation never checks **Paid** orders for refunds/disputes made in the Stripe dashboard.
- "Cancelled" still conflates reasons in the `status` column (the reason is now in `OrderStatusHistory.reason`; optional `cancellationReason` column).
- Payment and fulfilment status share one field (no returns, partial refunds, refund after delivery); Shipped → Cancelled refunds and restocks goods that are still in transit (accepted decision; a proper return step is future work).
- Customers can cancel only Pending orders via the API, and the FE exposes no cancel button.
- Failed outbox rows are only visible in the DB / alerts — no admin UI yet.
- Cancelling a Pending order does not cancel its Stripe PaymentIntent (Step 6 #1).

### Other findings from this session
- **Image fallback infinite loop:** `onImageError` handlers (product card, product page, cart table, profile, admin product form) swap in `https://placehold.co/...`; if that also fails, the `error` event fires again forever (~1 request/s, measured). Fix: local `assets/no-image.svg` + one-shot handler (shared helper/directive). Admin product list falls back to a hotlinked eMAG CDN image.
- **Stripe.js loaded on every page** (in the `CartService` constructor, including admin pages) with an unhandled rejection when it fails (ad blockers). Load it only in the payment step and catch the error.
- Checkout stepper labels look swapped ("Payment" shows the address, "Delivery" the card).
- `api.geocoded.me` (address form dropdowns), Unsplash images, Stripe and Brevo need internet — not testable in this sandbox.

---

## 7. How things were tested (reusable)

- **Database:** local MariaDB 10.11 in the session scratchpad with the credentials from `DB/docker-compose.yml`, database `utf8mb4`. Production uses MySQL 8 — migrations must be tested on MySQL 8.
- **Secrets:** passed as environment variables (placeholder Stripe/Brevo keys); no `.env` written to the repo.
- **API:** `curl` scripts per fix (attack + regression cases). Rate limits: different client IPs simulated with `X-Forwarded-For` (works because `TRUST_PROXY=1`).
- **External services:** a harness loads the real `app` and stubs only `stripe.paymentIntents.create/retrieve`, `stripe.refunds.create` and `mailer.sendMail`, recording what would have been sent (used to prove Stripe amount = displayed total, outbox success path, reconciliation, webhook duplicates). Webhook events signed with `stripe.webhooks.generateTestHeaderString`.
- **Browser:** Playwright + Chromium against `ng serve` (login form, guest-cart merge with the merge request blocked, cart/checkout totals, profile password change, session revocation, admin order drawer incl. the 409 case) and a smoke test over all storefront/admin pages.
- **Timezones:** Sequelize stores UTC; when inserting test rows with SQL use `UTC_TIMESTAMP()`, not `NOW()`.

---

## 8. Files added / changed

**Added**
- `.gitattributes`, `MIGRATIONS-PLAN.md`, `FIXES-AND-NEXT-STEPS.md` (this file)
- BE: `src/errors/AppError.ts`, `src/middlewares/validate.middleware.ts`, `src/middlewares/rateLimit.middleware.ts`, `src/validation/*.schemas.ts` (auth, address, cart, review, product, category, order, common), `src/seed-guard.ts`, `src/config/schemaSync.ts`, `src/services/token.service.ts`, `src/services/cartTotals.service.ts`, `src/services/orders.service.ts`, `src/services/outbox.service.ts`, `src/models/outbox.model.ts`, `src/models/orderStatusHistory.model.ts`
- FE: `src/app/storefront/services/guest-cart-totals.ts`

**Changed**
- BE: `app.ts` (helmet, trust proxy, CORS 403, schema sync, outbox worker), `.env.example` (`DB_SYNC`, `SEED_CONFIRM`, `TRUST_PROXY`, `ADMIN_ALERT_EMAIL`), `package.json` (+ `zod`, `express-rate-limit`, `helmet`), `middlewares/authenticate.middleware.ts`, `middlewares/errorHandler.ts`, all route files, all controllers (role checks removed; auth, user, address, cart, order, admin products/users/orders logic), `models/user|product|category|discountCode|index.ts`, `enums/order-enums.enum.ts`, `jobs/staleOrderReconciliation.ts`, `seed.ts`
- FE: `auth.service.ts`, `auth.interceptor.ts`, `login.component.ts`, `app.component.ts`, `cart.service.ts`, `cart.models.ts`, `cart-table.component.*`, `process-order.component.*`, `admin-users.service.ts`, `admin-orders.service.ts`, `admin-orders.models.ts`, `admin/orders/orders.component.*`
- Not changed by this session: `FE/src/environments/environments.prod.ts` (pre-existing edit), `ARCHITECTURE-REVIEW.md`

---

## 9. Later session: error logging and alerts (2026-12-26)

Design, decisions and limits: `ERROR-LOGGING-PLAN.md`. Operations: `LOGGING.md`.

**Fixed**
- Logs no longer contain SQL, e-mails, password hashes or webhook bodies.
- Reconciliation no longer stops for good after one database error.
- A busy port, an unreachable database at boot or a missing `JWT_SECRET` stops the server with an alert.
- Bad query values, undecodable URLs and crafted tokens no longer give 500. Malformed JSON is not echoed.
- Paid-without-order, failed fulfilment, failed refunds and stuck jobs alert.
- During an API outage the storefront no longer loads forever or shows "cart is empty" / "No orders".

**Still open**
- Step 6 #1 (charged with no order) and #2 (webhook returns 200): they alert now, the behaviour is unchanged.
- Reconciliation takes the 50 oldest orders: 50 that always fail block newer ones (B12).
- Dashboard top 5 is unstable when units sold tie (B10).
- The frontend has about 33 kB left of its 2 MB initial bundle budget.
- `STRIPE_PUBLISHABLE_KEY` in `environments.prod.ts` is still empty (Section 1 #6).
- Before the next deploy: the checklist in `ERROR-LOGGING-PLAN.md` section 8.
