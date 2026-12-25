# Vendo — Architecture Review: Issues & Fix Proposals

Each section lists the **high-priority** issues first, each with a proposed fix,
followed by the **other issues** found in that area.

Legend: 🔴 critical (money / security / data loss) · 🟠 high · 🟡 medium

---

## Step 1 — System Shape & Deployment

### High priority

1. 🟠 **Documentation / tooling mismatches**
   - README says "JWT access + refresh tokens", but only a 1h access token exists.
   - `start-dev.ps1` tells you to forward Stripe webhooks to `localhost:3000/order/webhook`;
     the real route is `/webhook`. Local webhooks never arrive → orders stay Pending,
     discount codes stay reserved, checkout bugs appear that don't exist in prod.
   - **Fix:** correct the `stripe listen --forward-to localhost:3000/webhook` hint; update the
     README (or implement refresh tokens — see Step 4).

### Other issues
- `npm run dev` uses `set NODE_ENV=dev && …` — Windows-only, and on cmd it sets `"dev "` (trailing
  space), so `NODE_ENV === "dev"` checks may never match. Use `cross-env NODE_ENV=dev`.
- Server-side `stripe` package is listed in `FE/package.json` (unused). Remove it.
- No tests in BE or FE.

---

## Step 2 — Backend Layering (routes → controllers → models)

### High priority

1. 🔴 **Authorization is opt-in per handler**
   - `authenticate` only verifies the token; every admin controller must remember
     `if (!isAdmin(req.user))`. One forgotten line exposes an admin endpoint to customers.
   - **Fix:** `requireRole(...roles)` middleware applied at router level:
     `router.use(authenticate, requireRole(UserRoles.Admin))` in `routes/admin/index.ts`
     (and `requireRole(UserRoles.User)` for customer routers). Remove per-controller checks.

2. 🟠 **Error handler misclassifies errors**
   - Expired/invalid JWT → 500 (jsonwebtoken errors have no `.status`).
   - Sequelize `UniqueConstraintError` / `ValidationError` → 500.
   - Plain-object throws carry no stack trace; `details: err` leaks internals in dev.
   - **Fix:** `AppError` class hierarchy (`NotFoundError`, `ForbiddenError`, `ConflictError`…),
     and an `errorHandler` that maps JWT errors → 401, unique constraint → 409, validation → 400,
     logs unknown errors with stack, and never returns internal details.

3. 🟠 **No input validation layer / mass assignment**
   - `Product.create({ ...body })` lets clients set `isActive`, `starReview`, `id`.
   - `createAddress` spreads `...body` after `userId` (see Step 3 — cross-account write).
   - **Fix:** zod schemas + `validate({ body, query, params })` middleware, `.strict()` to reject
     unknown fields; controllers use the parsed, typed data only.

4. 🟠 **Business logic in controllers, duplicated rules**
   - "Cancel order + release discount" exists in 4 places; "refund" in 2; cart total in 2;
     role checks everywhere.
   - **Fix:** service layer (`checkout.service`, `orders.service`, `discount.service`,
     `cart.service`) that owns each rule once; thin controllers. Wrap Stripe and email in
     `integrations/` adapters so they can be faked in tests.

### Other issues
- Import-time side effects: `config/stripe.ts`, `config/mailer.ts`, `order.controller.ts` throw on
  import if env vars missing; `app.ts` connects DB and starts the background job on import;
  `server.listen()` doesn't wait for the DB. **Fix:** `config/env.ts` (zod-validated env),
  `createApp(deps)` without side effects, `server.ts` bootstrap: env → DB → listen → jobs.
- Manual transaction handling with many early-return branches (rollback on an already-committed
  transaction possible). Prefer managed `sequelize.transaction(async t => …)`.
- `strict: false`, `noImplicitAny: false`, lots of `any`; enable strict mode module by module.
- Raw SQL scattered inside controllers; move into `*.repository.ts` with typed rows.
- Inconsistent REST naming (`POST /products/create`, `DELETE /delete/:id`, `PATCH /cart/updateProduct`).
- Express 5 forwards async errors automatically — `try/catch + next(error)` boilerplate can go.

---

## Step 3 — Data Model, Schema Management, Password Hashing

### High priority

1. 🔴 **Address mass assignment — cross-account write**
   - `Address.create({ userId: user.id, ...body })` — a client can send `"userId": <other>` and
     create an address on another account.
   - **Fix:** whitelist fields (zod) and put `userId: req.user.id` last.

2. 🔴 **Seed can wipe production**
   - `seed.ts` runs `sequelize.sync({ force: true })` (drops all tables) using whatever `.env`
     points to.
   - **Fix:** refuse to run when `NODE_ENV === "production"` or `DB_HOST` isn't local; seed
     after migrations instead of `force: true`.

3. 🔴 **Schema managed by `sync({ alter: true })`**
   - Drops columns removed from models (data loss), renames = drop+add, unreviewed SQL runs at
     boot, no history/rollback, can't express data migrations, runs concurrently on multiple
     instances, server accepts traffic before it finishes. `.env.example` defaults `DB_SYNC=true`.
     Known Sequelize+MySQL issue: duplicate unique indexes (`code_2`, `code_3`…) until
     "Too many keys".
   - **Fix:** versioned migrations with umzug:
     1. `mysqldump --no-data` prod → baseline migration; mark it applied in prod's `SequelizeMeta`.
     2. All future changes as migration files (QueryInterface / raw SQL, never models).
     3. Run `migrate up` as a Railway pre-deploy step; remove `sync` from `app.ts`.
     4. Name constraints/indexes explicitly. Keep MySQL migrations small (DDL is not transactional).
     5. Use expand/contract for renames, drops, NOT NULL changes.

4. 🟠 **User → Order is `ON DELETE CASCADE`**
   - Deleting a user wipes their orders & order lines (financial history), contradicting the
     snapshot design.
   - **Fix:** migration to `RESTRICT` (or soft-delete/anonymize users). Verify real constraints
     with `SHOW CREATE TABLE` — association options are declared inconsistently on both sides.

5. 🟠 **Password hash exposure & hook bypass**
   - `password` column is loaded by every `User.find*`; responses strip it manually.
   - Static `User.update({ password })` / `bulkCreate` without `individualHooks` would store
     plaintext.
   - **Fix:** `defaultScope: { attributes: { exclude: ["password"] } }` + `withPassword` scope;
     `beforeBulkUpdate` guard that throws if `password` is in the fields (or an explicit
     `setPassword()` method).

### Other issues
- Integer enums depend on declaration order; raw SQL hard-codes `status NOT IN (0, 4)`.
  Give explicit values and a "never reorder" comment, or use string enums.
- `finalPrice` computed in `beforeValidate` — skipped by static `Product.update`. Use a MySQL
  generated column.
- No `supplyPriceAtPurchase` on OrderProduct — historical profit changes when costs change.
- Denormalized `starReview`/`reviewsCount` computed from different sources; race between
  concurrent reviews. Compute both with one `AVG/COUNT` statement.
- `DiscountCode.orderId` duplicates `Order.discountCodeId` (no FK), can drift
  (`cancelOrder` resets `used` but not `orderId`).
- Invariants only in app code: one default address per user; active product in inactive
  category (bulk activation skips the check).
- `Product.stock` lacks `allowNull: false`.
- Money arithmetic in JS floats; mysql2 returns DECIMAL as strings. Use integer cents.
- Customer registration / change-password have no server-side password rules; bcrypt ignores
  >72 bytes — add a max length.
- Cost factor 10 is acceptable; consider 12 with rehash-on-login.

---

## Step 4 — Authentication & Authorization

### High priority

1. 🟠 **No revocation / no refresh token**
   - Logout is client-only; a stolen token works for its full hour. Password change, role change
     or user deletion don't invalidate tokens. Hard 1h expiry interrupts active sessions.
   - **Fix (recommended):** short access token (10 min) kept in memory + refresh token in an
     `HttpOnly; Secure; SameSite=Strict` cookie scoped to `/app/auth/refresh`, stored hashed in a
     `RefreshTokens` table, rotated on each use with reuse detection; logout / password change
     delete the user's refresh tokens. Requires FE & API under one site (`vendo.com` /
     `api.vendo.com`).
     **Minimal alternative:** `tokenVersion` column on User, included in JWT and checked per request.

2. 🟠 **User enumeration + timing side channel on login**
   - Different messages for unknown email vs wrong password; unknown email returns faster (no bcrypt).
   - **Fix:** single `401 "Invalid email or password"` and always run `bcrypt.compare` (dummy hash
     when the user doesn't exist).

3. 🟠 **No brute-force protection / security headers**
   - **Fix:** `express-rate-limit` on `/auth/login` and `/auth/register` (per IP + per email);
     `helmet()` globally.

4. 🟠 **JWT in localStorage with no CSP**
   - Any XSS or malicious script can exfiltrate the token (admin tokens share the storefront origin).
   - **Fix:** add a Content-Security-Policy via `vercel.json` headers
     (e.g. `script-src 'self' https://js.stripe.com`); move to the hybrid token model above;
     long-term, separate admin origin.

### Other issues
- Login/register lack input validation (`email: undefined` → Sequelize throws → 500).
- Wrong status codes: bad credentials 400 (→401), non-admin on admin route 401 (→403),
  `registerAdmin` duplicate email 404 (→409), expired token 500 (→401).
- FE interceptor never reacts to server 401s (clock skew, rotated secret) — add `catchError`
  → refresh or logout; reset `loggedUserSubject` when dropping an expired token.
- `jwt.verify` without pinned `algorithms`, `issuer`, `audience`; `JWT_SECRET` strength not
  validated at boot.
- JWT payload contains email (readable by anything with the token).
- Admin/customer separation: admins can't preview the storefront (`nonAdminGuard` redirects);
  binary roles (no granular permissions); same session policy and no MFA for admins; admin
  bundle is public and shares origin/storage with storefront.

---

## Step 5 — Cart (Guest vs. Signed-in) & FE State

### High priority

1. 🔴 **Guest cart lost when merge fails**
   - `login.component` removes `localCart` *before* `PATCH /cart/updateCart` succeeds.
   - **Fix:** clear `localCart` only in the success handler; keep it for retry on failure.

2. 🟠 **Merge endpoint has no validation and fails all-or-nothing**
   - No existence / `isActive` / stock checks; negative quantities bypass `min: 1` via raw
     `increment`; one stale product ID → FK error → whole transaction rolls back (→ with #1,
     cart lost).
   - **Fix:** validate with zod (`productQuantity: int > 0`), process items independently,
     clamp to stock, skip inactive/missing, return a merge report
     `{ merged, adjusted, skipped }` for the UI.

3. 🟠 **Prices computed in four places**
   - cart-table getters, process-order getters, `GET /cart`, `createPaymentIntent` — different
     rounding; displayed total can differ from charged amount by a cent.
   - **Fix:** server computes `subtotal / discount / total` in integer cents; FE only displays.

4. 🟡 **Unstructured shared state (badge, cart copies)**
   - Public subjects `.next()`-ed from ~10 files; badge maintained by hand (`value + qty`);
     `cart-table` clears its list when badge hits 0 (hidden coupling); duplicate fetches.
   - **Fix:** signal-based `SessionStore` + `CartStore` (private signals, `computed` count /
     totals / hasUnavailable, methods as only mutators, optimistic update with rollback,
     reacts to session changes). Hide guest vs. server behind a `CartBackend` interface
     (`LocalCartBackend` / `ServerCartBackend`). No NgRx needed.

### Other issues
- Two code paths behave differently: guest add silently caps at stock vs. server rejects;
  guest "available" checks product+category, server only product; guest badge drifts when capped.
- No multi-tab sync for guests (no `storage` event listener).
- Stale product IDs stay in `localCart` and count toward the badge.
- Lost update in `updateCartProduct` (read → add in JS → save); use atomic `increment`.
- Re-order adds requested quantities to the badge, not what the server actually stored.
- Storefront filters live in `filtersSubject`, not URL query params (not shareable, Back button
  doesn't restore them).
- Long-term option: server-side anonymous cart (guest token cookie) → one code path,
  abandoned-cart data, guest checkout possible.

---

## Step 6 — Checkout & Stripe Payments

### High priority

1. 🔴 **Customer charged with no order and no refund**
   - Reconciliation, customer `cancelOrder`, and `payment_failed` cancel the *order* but leave the
     PaymentIntent confirmable. A late confirmation → `succeeded` webhook → "not Pending" →
     ignored with 200.
   - **Fix:** always `stripe.paymentIntents.cancel()` *before* cancelling an order; if Stripe
     refuses (already succeeded) → fulfil instead. In the webhook, `succeeded` on a non-Pending
     order → refund + alert.

2. 🔴 **Webhook fulfilment errors return 200**
   - Catch block rolls back then falls through to 200 → Stripe never retries → paid order stuck
     Pending.
   - **Fix:** return 500 on failure (Pending check makes retries safe).

3. 🔴 **Discount reservation leaks when PI creation fails**
   - Code reserved (`used = true`) before `paymentIntents.create`; if that throws, nothing
     releases it and no order exists for reconciliation to find.
   - **Fix:** include PI creation in the compensating try/catch that releases the code.

4. 🔴 **Duplicate webhook deliveries can double-decrement stock**
   - Order read without lock; concurrent redeliveries both see Pending.
   - **Fix:** claim atomically — `UPDATE Orders SET status=Paid WHERE id=? AND status=Pending`
     and check affected rows (or `FOR UPDATE`); store processed `event.id`s in a `StripeEvents`
     table with unique constraint.

5. 🟠 **`metadata.userId` used instead of `order.userId`**
   - NaN check happens after stock was decremented → rollback + 200 → paid order unfulfillable.
   - **Fix:** use `order.userId`; drop unused `metadata.cartId`.

6. 🟠 **Every Pay click creates a new PI + order → lost discount after a decline**
   - Decline → retry before the `payment_failed` webhook releases the code → "already used",
     discount removed from cart. Each decline leaves a Cancelled order.
   - **Fix:** one PaymentIntent per checkout stored on the cart/checkout session; update its amount
     on cart changes; reuse the same client secret after a decline; cancel only on abandonment.

### Other issues
- Refund on stock-shortage runs inside the DB transaction while holding row locks; if refund
  fails the order is still marked Cancelled (charged, cancelled); if commit fails after refund,
  reconciliation logs CRITICAL forever. Refund after commit, via outbox, with idempotency key.
- Webhook doesn't verify `amount_received` / `currency` against the order.
- Stock-shortage auto-refund sends no email; FE already showed "Order placed successfully!".
  FE should show "Processing…" and poll order status.
- Race: server cart cleared by webhook asynchronously → user can start a second checkout for the
  same items.
- Webhook clears the *entire* cart, including items added after checkout started.
- Non-final PI statuses (`processing`) show nothing in the FE.
- Float money math (`Math.round(total*100)`); use integer cents end-to-end.
- No idempotency keys on `paymentIntents.create` / `refunds.create`.
- Unhandled events: `charge.refunded`, `charge.dispute.created`.
- Legacy Card Element — migrate to Payment Element (wallets, local methods); currency hard-coded
  `usd` while shipping to EU; `hidePostalCode: true` weakens fraud signals.
- Product rows locked one-by-one (N+1) in unspecified order — lock with one query ordered by id
  to avoid deadlocks.

---

## Step 7 — Order Lifecycle, State Machine, Reconciliation

### High priority

1. 🔴 **Cancelling a paid order never restocks**
   - Stock decremented at payment is never restored; products that hit 0 stay deactivated.
   - **Fix:** restock (`increment`) in the same transaction as the Paid/Shipped → Cancelled
     transition.

2. 🟠 **Non-atomic status transitions (last write wins)**
   - Read → `canTransitionTo` → save. Two admins (ship vs. cancel) both pass → double emails,
     refund on a shipped order.
   - **Fix:** `UPDATE … WHERE id=? AND status=:from`, check row count → 409 on conflict
     (or `SELECT … FOR UPDATE`).

3. 🟠 **State machine covers only 1 of 5 status-changing paths; side effects inconsistent**
   - Webhook, customer cancel, reconciliation write `status` directly; each cancel path does a
     different subset of {cancel PI, release code, refund, restock, email}.
   - **Fix:** one `transition(orderId, to, actor, reason)` function with an actor-aware rule table
     (`from → to → allowed actors`), row lock, status history insert, DB side effects in the same
     transaction, external side effects via outbox. All paths call it.

4. 🟠 **Side effects lost on failure (refunds/emails fire-and-forget)**
   - **Fix:** transactional outbox — insert `Outbox` rows in the same transaction as the status
     change; a worker executes them (Stripe with idempotency keys, Brevo) with retries/backoff.

5. 🟠 **Reconciliation detects missed payments but never fixes them**
   - Logs "CRITICAL" every 15 min forever; nobody is alerted.
   - **Fix:** call the same `fulfilOrder()` used by the webhook; alert an admin (email / Slack /
     Sentry).

### Other issues
- Reconciliation runs in every instance (`setInterval`) — add `GET_LOCK` leader lock or run as a
  separate cron/worker process.
- Runs can overlap (no running flag); first run only 15 min after boot (deploys reset it); no
  `LIMIT`/batching; never checks Paid orders for dashboard refunds/disputes; silently never
  starts if DB startup fails.
- "Cancelled" conflates 5 reasons — add `cancellationReason`.
- Payment and fulfilment status mixed in one field — can't model returns, refunds after delivery,
  partial refunds; Shipped → Cancelled refunds goods in transit with no return step.
- No status history / timestamps (`paidAt`, `shippedAt`, `deliveredAt`) — add
  `OrderStatusHistory(orderId, from, to, actorType, actorId, reason, createdAt)`.
- Transition map duplicated in FE — return `allowedTransitions` from the order-detail API.
- Customer can only cancel Pending orders (and the FE doesn't expose it); consider "cancel until
  shipped".

---

## Step 8 — Email, Admin Analytics, Raw SQL vs ORM

### High priority

1. 🟠 **Analytics metrics are inconsistent / wrong**
   - Profit ignores discounts (overstated by the discount amount); uses current `supplyPrice`.
   - Category revenue (pre-discount line totals) doesn't sum to total revenue (post-discount
     `totalAmount`).
   - Discount chart has no `status NOT IN (0, 4)` filter — includes abandoned/declined checkouts.
   - Dashboard category filter: revenue = full totals of orders containing the category, profit /
     top products = category lines only.
   - **Fix:** define metrics once — a `paid_order_lines` view (or repository function) with line
     revenue, allocated discount, cost at purchase and profit; all charts query it. Add
     `supplyPriceAtPurchase` to OrderProduct.

2. 🟠 **Registration not atomic**
   - User, cart, discount code created in separate statements; failure leaves a broken account
     (no cart) and retry says "user exists".
   - **Fix:** wrap in `sequelize.transaction`, send welcome email after commit.

3. 🟠 **Welcome-discount abuse / unverified emails**
   - No email verification → unlimited accounts = unlimited 10% codes; welcome mails to addresses
     the owner never registered; bots can exhaust Brevo daily quota (blocking order emails).
   - **Fix:** email verification before issuing the code; rate-limit registration; optionally
     bind first-order discounts to the Stripe card fingerprint.

4. 🟠 **Emails silently lost; app can't boot without Brevo**
   - Fire-and-forget with no retry; `mailer.ts` throws at import without `BREVO_API_KEY`.
   - **Fix:** `Mailer` interface with `ConsoleMailer` (dev/tests) and `BrevoMailer` (prod);
     send through the outbox worker; `fetch` with `AbortSignal.timeout(10_000)`.

### Other issues
- User/admin input (shippingAddress, product names) interpolated unescaped into email HTML —
  escape or use an escaping template engine (Handlebars/Eta, MJML, React Email, or Brevo
  templates).
- No plain-text email part; `$` hard-coded; leftover `from: GMAIL_USER`, `transporter` naming,
  unused `nodemailer` deps.
- Deliverability: send from an owned, DKIM/SPF/DMARC-authenticated domain, not a gmail address.
- Daily buckets use UTC (`DATE(createdAt)`) — convert to shop time zone.
- Empty periods missing from timeseries — zero-fill via calendar CTE or in JS.
- Analytics `startDate/endDate` not validated (invalid → silent empty charts).
- `DATE(o.createdAt) BETWEEN …` is non-sargable; no index on `Orders.status` / `createdAt` —
  use `createdAt >= :start AND createdAt < :endPlus1` + index `Orders(status, createdAt)`.
- Dashboard category filter loads all order IDs into Node → `IN (…)`; use JOIN/EXISTS.
- Dashboard queries run sequentially; Sequelize pool default is 5 — size it deliberately.
- Storefront search `LIKE '%term%'` on name + TEXT description = full scan; `%`/`_` not escaped.
  Consider FULLTEXT index or a search engine at scale.
- Raw SQL: untyped `any[]` results with `parseFloat || 0` (typos become silent zeros), no schema
  coupling, duplicated fragments, string-built WHERE clauses. Move to typed repositories + shared
  fragments + integration tests; consider Kysely for type-checked SQL.
- Webhook locks products N+1 and unordered; `createReview` averages in JS instead of SQL `AVG`.
- Analytics scaling path: indexes → short cache → daily summary tables → read replica.

---

## Suggested Order of Work (cross-cutting)

1. Quick security/data fixes: Address `userId` override, guest cart loss on merge, seed guard,
   `DB_SYNC=false` default, webhook → 500 on failure, use `order.userId`.
2. Router-level `requireRole`, `AppError` + error handler, zod validation, generic login error,
   rate limiting, helmet, CSP.
3. Payments correctness: cancel PI before cancelling orders, refund-on-late-success, atomic
   order claim + `StripeEvents`, discount release on PI failure, restock on cancel.
4. Migrations (umzug baseline, pre-deploy step), then schema fixes via migrations
   (User→Order RESTRICT, indexes, `supplyPriceAtPurchase`, explicit enum values).
5. Service layer: `transition()` lifecycle, discount/checkout/cart services, outbox worker
   (refunds + emails), reconciliation fixes.
6. FE: `SessionStore` + `CartStore` (signals), server-computed totals in cents, 401 handling,
   filters in URL.
7. Token model (refresh tokens / revocation), analytics metric layer, Payment Element.
