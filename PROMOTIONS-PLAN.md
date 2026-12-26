# Vendo — Promotions (Option 2 MVP): Technical Plan

Status: in progress (see section 10). Scope agreed on 2026-12-25.

## 0. Scope

**In the MVP**
- Promotions managed by admins, with shared codes (`XMAS20`) or personal codes (one per customer).
- The welcome offer becomes a built-in **system promotion**: admins can edit it but not delete it.
- Discount types: percentage (with an optional max-discount cap) or fixed amount (a minimum order is required).
- Conditions: **C1** minimum subtotal, **C2** first order only, **C4** minimum item count,
  **C5** customer group (new / inactive / top spenders).
- Usage limits: total and per customer. Validity: start/end, plus "valid N days after issue" for personal codes.
- One code per order, and the code with the **higher dollar saving** on the current cart wins.
- Codes require login. A guest's code is remembered and applied after login.
- Storefront: code box in the cart and at checkout, clear "why not" messages, a "My discounts" profile tab.
- Campaign banner shown as a hero on the home page and a slim bar on other storefront pages (**B3**).
  Admins write the text and choose a preset background; placeholders fill in the promotion's values.
- Admin: promotions list, create/edit drawer, detail page with stats, margin warning (warning only).
- Welcome edits follow **W1**: codes already issued keep their terms, and new registrations get the new terms.

**Not in the MVP (later):** C3 category restriction, C6 tiers, automatic (code-less) promotions,
campaign emails, marketing consent and unsubscribe, expiry reminders, banner rotation.
The data model must make C3, C6 and emails possible without a rewrite.

---

## 1. What exists today (relevant code)

| Area | Where | Today |
|---|---|---|
| Code model | `BE/src/models/discountCode.model.ts` | `code` (unique), `userId` (required), `discountPercentage`, `expirationDate`, `used`, `orderId` |
| Welcome code | `BE/src/controllers/shared/auth.controller.ts` `registerUser` | Hard-coded: `WELCOME-XXXXXXXX`, 10%, 30 days |
| Money | `BE/src/services/cartTotals.service.ts` | `computeCartTotals(lines, percentage)`, integer cents, the **single source of truth** |
| Apply / remove | `BE/src/controllers/storefront/cart.controller.ts` | `POST /cart/validate-discount`, `DELETE /cart/discount`, `Cart.discountCodeId` |
| Checkout | `BE/src/controllers/storefront/order.controller.ts` `createPaymentIntent` | Atomic `used=false → true` reservation **before** the Stripe call, then the Order is created in a transaction. On failure the reservation is released and the PaymentIntent cancelled |
| Consume | `BE/src/services/orders.service.ts` `fulfilOrder` | `used=true, orderId` set in the webhook transaction |
| Release | `orders.service.ts` `applySideEffects` (Pending → Cancelled) | `used=false, orderId=null`. Also covers the reconciliation job |
| Admin | `admin-orders.controller.ts` (order drawer shows code), `admin-analytics.controller.ts` (used/active/expired tile) | No management UI |
| FE | `process-order` (code box at checkout only), `cart.service.ts` (`validateDiscountCode`, `discountSubject$`), `profile` (tabs: orders/addresses/security), `layout` | — |
| Schema | `BE/src/config/schemaSync.ts` (`DB_SYNC=true`) | No migrations yet (`MIGRATIONS-PLAN.md`) |
| Seed | `BE/src/seed.ts` ~line 3942 | Creates welcome codes for seeded users |

---

## 2. Architectural decisions

| # | Decision | Why |
|---|---|---|
| AD1 | **Two levels: `Promotion` (the rule) → `DiscountCode` (the string).** A shared promotion has 1 code with `userId = NULL`; a personal one has N codes, each with a `userId`. | The admin panel lists promotions, not thousands of welcome codes. `Cart.discountCodeId` and `Order.discountCodeId` keep working unchanged. |
| AD2 | **W1 by snapshotting terms onto personal codes.** When a personal code is issued, its money terms (type, value, cap, min subtotal, min items, expiry) are copied to the code row. Shared codes read terms from the promotion. Eligibility rules that are "live" (paused/archived, total limit, first-order, group) always come from the promotion. | An email/"My discounts" promise cannot change under the customer. The existing `discountPercentage` / `expirationDate` columns already are such a snapshot. Pausing the welcome promotion still stops all its codes. |
| AD3 | **`DiscountRedemptions` table as the usage record** (`reserved` → `consumed` / `released`), one row per order. `DiscountCodes.used` / `orderId` are kept in sync during the MVP for compatibility and dropped later (migration plan 5.3). | Shared codes need counts (total and per customer), not one boolean. A status per order gives a clear record for stats and cancellations. |
| AD4 | **New money columns in integer cents; percentages in basis points (INT).** | Matches `cartTotals.service.ts` and migration plan 5.5; no float errors in limits or caps. |
| AD5 | **Concurrency: lock the `Promotions` row (`SELECT … FOR UPDATE`)** in the order-creation transaction, re-count redemptions, insert `reserved`. | Serialises redemptions per promotion, so "first 100 customers" can never give 101. Low contention (only checkouts using that promotion wait). Same locking style as `orders.service.ts`. |
| AD6 | **One pure function evaluates a code** (`evaluateDiscount(terms, cart, customer, now)` → `{ eligible, discountCents, reason }`) and is used by apply, `GET /cart` and `createPaymentIntent`. | Displayed total always equals charged total (the guarantee that already exists for percentage codes). Unit-testable without a DB. |
| AD7 | **Expected-total guard:** the FE sends `expectedTotalCents` to `create-payment-intent`. If the server computes a different total (e.g. promotion paused or used up between page load and Pay), it returns `409 TOTAL_CHANGED` and the FE reloads the cart. | The customer is never charged an amount they were not shown. |
| AD8 | **Status is derived, not stored** (`draft / scheduled / active / paused / expired / exhausted / archived` from dates, flags and counts). Only `isPaused`, `archivedAt`, `publishedAt` are stored. | No cron job needed; status can never be stale. |
| AD9 | **Codes are stored uppercase and matched case-insensitively**; a unique index on `code` covers all promotions. | `xmas20` = `XMAS20`. |
| AD10 | **Schema via the current `DB_SYNC` + an idempotent bootstrap** (`ensureSystemPromotions()` on boot) and an idempotent **backfill script** (`npm run promo:backfill`). Each table gets an entry in `MIGRATIONS-PLAN.md` Phase 6. | Migrations aren't in place yet; the backfill must be safe to run twice. |
| AD11 | **Banners: background presets live in the FE** (CSS classes/assets with tested text contrast). The BE only validates `backgroundKey` against a shared list. **Placeholders** (`{code}`, `{value}`, `{minOrder}`, `{endsAt}`) are filled on the server in the public endpoint. | No image uploads needed; text stays correct when the promotion changes. |
| AD12 | **Banners can only link to shared, published promotions**, and the public endpoint never exposes personal codes or internal names. | No data leaks. |
| AD13 | **Unit tests with `vitest` (BE dev dependency) for the pure engine only**; API/UI tested as in the last session (curl scripts, Stripe-stub harness, Playwright). | Nothing is tested today; the money logic is where tests matter most. |

---

## 3. Data model

### 3.1 `Promotions` (new)

| Column | Type | Notes |
|---|---|---|
| id | INT UNSIGNED PK | |
| systemKey | VARCHAR(32) NULL, UNIQUE | `'welcome'` for the built-in promotion; NULL otherwise. System promotions can't be deleted/archived or change `codeKind`. |
| name | VARCHAR(120) | Internal (admin) name |
| description | VARCHAR(255) | Customer-facing text |
| codeKind | ENUM('shared','personal') | Locked after the first redemption |
| codePrefix | VARCHAR(20) NULL | Personal codes: `WELCOME-`, `VIP-` |
| discountType | ENUM('percent','fixed') | Locked after the first redemption |
| percentBp | INT UNSIGNED NULL | 100–9000 (1%–90%) when percent |
| amountOffCents | INT UNSIGNED NULL | When fixed |
| maxDiscountCents | INT UNSIGNED NULL | Optional cap (percent only) |
| minSubtotalCents | INT UNSIGNED NULL | **C1**. Required and > `amountOffCents` when fixed |
| minItems | SMALLINT UNSIGNED NULL | **C4**. Counts units (sum of quantities) of active lines |
| firstOrderOnly | BOOLEAN default false | **C2** |
| audience | ENUM('all','new','inactive','top_spenders') default 'all' | **C5** |
| audienceDays | SMALLINT UNSIGNED NULL | new: registered ≤ N days ago; inactive: last completed order > N days ago |
| audienceMinSpentCents | INT UNSIGNED NULL | top_spenders: lifetime completed spend ≥ X |
| totalLimit | INT UNSIGNED NULL | NULL = unlimited |
| perCustomerLimit | SMALLINT UNSIGNED default 1 | |
| startsAt | DATETIME NULL | NULL = immediately once published |
| endsAt | DATETIME NULL | NULL = no end |
| validityDays | SMALLINT UNSIGNED NULL | Personal codes: expiry = issue + N days (welcome = 30) |
| showInMyDiscounts | BOOLEAN default false | Shared codes: list in every eligible customer's "My discounts" |
| publishedAt | DATETIME NULL | NULL = draft |
| isPaused | BOOLEAN default false | |
| archivedAt | DATETIME NULL | |
| createdBy / updatedBy | INT UNSIGNED NULL | Admin user ids |
| createdAt / updatedAt | | |

Extension points (not built now): C3 → `PromotionCategories(promotionId, categoryId)`; C6 → `PromotionTiers(promotionId, minSubtotalCents, amount/percent)`.

"Completed order" (for C2/C5) = status Paid, Shipped or Delivered. A first-order check also counts the
customer's other **Pending** orders that hold a reservation, so two parallel first orders can't both use it.

### 3.2 `DiscountCodes` (extended)

| Change | Notes |
|---|---|
| + `promotionId` INT UNSIGNED NOT NULL (after backfill), FK, index | |
| `userId` → NULL allowed | NULL for shared codes |
| `discountPercentage` → NULL allowed | Snapshot (legacy column, kept) |
| + `discountType`, `amountOffCents`, `maxDiscountCents`, `minSubtotalCents`, `minItems` (NULL) | Snapshot for personal codes (AD2); NULL for shared codes |
| `expirationDate` → NULL allowed | Personal: issue + validityDays (and ≤ promotion endsAt). Shared: NULL (promotion dates apply) |
| `used`, `orderId` | Legacy, kept in sync until migration plan 5.3 |

### 3.3 `DiscountRedemptions` (new)

| Column | Type | Notes |
|---|---|---|
| id | INT UNSIGNED PK | |
| promotionId | FK | Counts per promotion |
| discountCodeId | FK | |
| userId | FK | Per-customer limit |
| orderId | FK, **UNIQUE** | One redemption per order |
| status | ENUM('reserved','consumed','released') | |
| discountCents | INT UNSIGNED | What it saved on that order |
| createdAt / updatedAt | | |
| Index | (promotionId, status), (promotionId, userId, status) | |

Used count = rows with status `reserved` or `consumed`.

### 3.4 `Banners` (new)

| Column | Type | Notes |
|---|---|---|
| id | PK | |
| name | VARCHAR(120) | Internal |
| headline | VARCHAR(120) | Supports placeholders |
| subtext | VARCHAR(200) NULL | Supports placeholders |
| backgroundKey | VARCHAR(32) | One of the FE presets |
| promotionId | FK NULL | Shared + published only |
| ctaLabel / ctaCategoryId | NULL | Button → storefront filtered by category |
| showCountdown | BOOLEAN | Requires an end date (own or promotion's) |
| startsAt / endsAt | DATETIME NULL | NULL = follow the linked promotion |
| isEnabled | BOOLEAN | |
| timestamps | | |

**Current banner** = enabled, now within its window (and the linked promotion is active), and the latest
`startsAt` wins. The admin UI warns about overlapping banners.

---

## 4. Core logic (BE)

### 4.1 `services/promotions/discountEngine.ts` (pure, no DB)
- `type DiscountTerms = { type, percentBp, amountOffCents, maxDiscountCents, minSubtotalCents, minItems }`
- `effectiveTerms(promotion, code)`: the code's snapshot if present, else the promotion's.
- `evaluateDiscount(terms, rules, cart, customer, now)` → `{ eligible: true, discountCents } | { eligible: false, reason, data }`
  - Reasons: `NOT_FOUND`, `NOT_YOURS`, `NOT_STARTED`, `EXPIRED`, `PAUSED`, `EXHAUSTED`, `ALREADY_USED`,
    `MIN_SUBTOTAL` (`data.missingCents`), `MIN_ITEMS` (`data.missingItems`), `FIRST_ORDER_ONLY`, `NOT_IN_AUDIENCE`.
  - Percent: `floor((subtotal * bp + 5000) / 10000)`, then capped by `maxDiscountCents`. Fixed: `min(amountOff, subtotal)`.
- `pickBetter(a, b)`: the higher `discountCents` wins; a tie keeps the current code.
- `computeCartTotals(lines, discount)` is changed to take `discountCents` (or terms) instead of a percentage. The output keeps
  `discountPercentage` for percent codes so the current FE keeps working.

### 4.2 `services/promotions/promotion.service.ts` (DB)
- `loadCustomerContext(userId, t?)`: registeredAt, completed-order count, last completed order date, lifetime spend, pending reservations.
- `findCodeForCustomer(code, userId)`, `usageCounts(promotionId, userId, t)`.
- `evaluateCartDiscount(userId, cartLines, codeRow)`: used by `GET /cart`, apply and payment.
- `reserveRedemption(order, codeRow, discountCents, t)`: locks the Promotion row (AD5), re-checks limits, inserts `reserved`, sets the legacy `used` for personal codes.
- `consumeRedemption(orderId, t)` / `releaseRedemption(orderId, t)`.
- `issuePersonalCode(promotionId, userId, t?)`: generates `prefix + 8 random chars`, retries on unique conflicts, snapshots the terms.
- `derivePromotionStatus(promotion, counts, now)`.
- `ensureSystemPromotions()`: creates the Welcome promotion if missing (10%, 30 days, first order only, personal, `WELCOME-`).

### 4.3 Checkout flow (changed `createPaymentIntent`)
1. Load the cart and code; evaluate (pre-check). If not eligible, the order goes ahead **without** a discount only if the
   FE expected that total (AD7); otherwise `409 TOTAL_CHANGED` with the reason.
2. Compare `expectedTotalCents`; on a mismatch return `409`.
3. Create the Stripe PaymentIntent (as today).
4. Transaction: create the Order and lines → `reserveRedemption` (lock promotion, re-count). If the limit was hit in the
   meantime → rollback, cancel the PaymentIntent (as today), `409 EXHAUSTED`.
   The reservation now happens **inside** the order transaction, which removes today's separate release step.
5. `fulfilOrder` → `consumeRedemption`. Pending→Cancelled (customer, reconciliation, no stock) → `releaseRedemption`.
   Paid/Shipped→Cancelled by an admin: the redemption stays `consumed` (current behaviour: the code isn't returned after payment).

---

## 5. API

### Storefront (customer-only unless noted)
| Method | Path | Notes |
|---|---|---|
| POST | `/cart/discount` | `{ code }` → applies using better-wins; returns `{ applied, kept, code, description, discountCents, reason?, message }`. `POST /cart/validate-discount` stays as an alias until the FE switches |
| DELETE | `/cart/discount` | Unchanged |
| GET | `/cart` | `discount` becomes `{ code, description, type, applied, reason?, data?, message?, percentage? }` (the `percentage` field is kept) |
| POST | `/orders/create-payment-intent` | + `expectedTotalCents`; new 409 responses |
| GET | `/me/discounts` | Personal codes + shared `showInMyDiscounts` promotions the customer is eligible for; active and history |
| GET | `/banners/current` | **Public**, cacheable (60 s): resolved text, background key, code (shared only), endsAt, CTA |

### Admin
| Method | Path | Notes |
|---|---|---|
| GET | `/admin/promotions` | Filters: status, type, kind, search; paging; usage counts + revenue per row |
| POST | `/admin/promotions` | Validation (6.1); draft or publish |
| GET | `/admin/promotions/:id` | Detail + locked-field flags |
| PATCH | `/admin/promotions/:id` | Enforces the edit rules (6.2) |
| POST | `/admin/promotions/:id/pause` · `/resume` · `/archive` · `/duplicate` | |
| GET | `/admin/promotions/:id/codes` | Personal codes, paged and searchable (code, customer, issued, expires, used on order) |
| POST | `/admin/promotions/:id/codes` | Issue personal codes to selected customers (`userIds[]`). They appear in "My discounts" (the delivery channel until emails exist) |
| GET | `/admin/promotions/:id/stats` | Orders, revenue, discount given, AOV with vs. without, new vs. returning, uses per day |
| POST | `/admin/promotions/margin-impact` | Draft terms → products that would sell below cost (6.3) |
| GET/POST/PATCH/DELETE | `/admin/banners` | + validation of background key and linked promotion |

---

## 6. Rules

### 6.1 Create validation (zod, also mirrored in the FE form)
- percent: 1% ≤ value ≤ 90%; cap optional and > 0.
- fixed: amount > 0; **minSubtotal required and > amount**; warn (not block) if amount > 50% of minSubtotal.
- endsAt > startsAt; audience `new`/`inactive` need `audienceDays`; `top_spenders` needs `audienceMinSpentCents`.
- shared: code 3–32 chars `[A-Z0-9-]`, unique. personal: prefix ≤ 20 chars, `validityDays` required.
- perCustomerLimit ≥ 1; totalLimit ≥ 1 or empty.

### 6.2 Edit rules after the first redemption
- Free: name, description, endsAt, limits (not below the current count), pause/resume, showInMyDiscounts.
- With a warning: value, cap, min subtotal, min items, first-order, audience. Paid orders keep their stored `discountAmount`;
  carts holding the code are re-evaluated on their next load. For personal promotions these changes apply to **newly issued** codes only (W1).
- Locked: code, codeKind, discountType, systemKey.

### 6.3 Margin warning
- percent: products where `finalPrice × (1 − pct)` (with the cap considered) < `supplyPrice`.
- fixed: worst case at the minimum order; effective pct = amount / minSubtotal, then the same check.
- Shows the count and the top products; never blocks saving.

---

## 7. Frontend

### Storefront
- `shared/components/discount-box`: code input + applied/not-applied state + reason messages (from the `reason` + `data` map,
  e.g. `MIN_SUBTOTAL` → "Add $12.40 more to use XMAS20"). Used in **cart** and **process-order**.
- `cart.service.ts`: `applyDiscount()`; `discountSubject$` gets the new shape; `expectedTotalCents` sent with payment.
- Guest applies a code → the code is saved in `sessionStorage` (`vendo.pendingCode`) → login dialog/redirect → after the guest-cart
  merge the code is applied automatically and the result shown as a toast.
- Profile: new **"My discounts"** tab (cards with description, conditions, expiry countdown, Copy, Apply to cart; a History section).
- `shared/components/promo-banner` with `variant: 'hero' | 'slim'`: hero in `home-page`, slim in `layout` on the other storefront
  routes; can be closed (per banner id in `localStorage`); countdown; "Copy code" / "Apply to cart".
- `shared/constants/banner-backgrounds.ts`: preset keys → CSS class + text colour (6–8 presets; contrast checked).

### Admin
- Menu: **Promotions** and **Banners**.
- `admin/promotions`: PrimeNG table with status chips, usage `124 / 200`, revenue, discount given, actions.
- Promotion form drawer (same pattern as `product-form`, including the dirty-state guard): fields shown per type and kind,
  fixed-amount minimum highlighted as required, live margin warning (debounced `margin-impact` call), locked fields disabled with a tooltip.
- `admin/promotions/:id`: KPIs, uses-per-day chart (Chart.js, as in analytics), orders using it, personal codes table + "Issue to customers" dialog.
- `admin/banners`: list + form with **live preview** (hero/slim × desktop/mobile) using the same `promo-banner` component.
- Existing: the order drawer shows promotion name + code; the analytics discount tile reads from redemptions.

---

## 8. Development stages (each ends in a testable state)

Every stage keeps the app fully working. Test setup as in `FIXES-AND-NEXT-STEPS.md` section 7 (local MariaDB,
Stripe/Brevo stubs, curl, Playwright).

### Stage 0 — Setup
- Branch `feature/promotions` from `BYO-project`. Local DB + seed; record a baseline checkout with a welcome code (totals, Stripe amount).
- Add `vitest` to BE dev dependencies + `npm test`.
- **Test:** baseline flows pass on the unchanged code.

### Stage 1 — Data model + backfill (no behaviour change)
- Models `Promotion`, `DiscountRedemption`; extend `DiscountCode`; associations in `models/index.ts`.
- `ensureSystemPromotions()` on boot; `npm run promo:backfill`: links all `WELCOME-%` codes to the Welcome promotion,
  creates `consumed` redemptions for used codes with an order and `reserved` ones for Pending orders. Idempotent.
- Seed creates the Welcome promotion + a few demo promotions.
- **Test:** boot with `DB_SYNC=true` on a copy of seeded data → row counts match; running the backfill twice gives no duplicates;
  the **old** checkout with a welcome code still works unchanged.

### Stage 2 — Discount engine (pure)
- `discountEngine.ts` + new `computeCartTotals` signature (old callers adapted, same results).
- **Test (vitest):** percent rounding matches the current function for the same inputs; cap; fixed ≤ subtotal; every reason code;
  boundaries (exactly the minimum, start/end instants); `pickBetter` incl. percent vs. fixed.

### Stage 3 — Storefront API on the new engine
- `promotion.service.ts`; `POST /cart/discount` (alias kept), `GET /cart` new shape, `GET /me/discounts`.
- `createPaymentIntent`: evaluation, expected-total guard, reservation in the transaction with promotion lock.
- `fulfilOrder` / cancel → consume / release. Registration issues the welcome code via `issuePersonalCode`.
- **Test (curl + Stripe-stub harness):**
  - every rejection reason returns the right message;
  - better-wins (percent vs. fixed on different carts);
  - **concurrency:** a promotion with `totalLimit=1`, 5 parallel checkouts → exactly 1 reservation, 4 × 409, PaymentIntents cancelled;
  - per-customer limit; first-order with a parallel Pending order;
  - cancel / reconciliation releases; webhook consumes; duplicate webhook is harmless;
  - Stripe amount = `GET /cart` total in every case; pausing a promotion between cart load and payment → 409.

### Stage 4 — Storefront UI for codes
- Discount box in cart + checkout, not-applied state, guest → login → auto-apply, "My discounts" tab, `expectedTotalCents`.
- **Test (Playwright):** apply/remove/replace in cart and checkout; below-minimum message updates as quantities change;
  guest flow; My discounts Copy/Apply; mobile viewport.

### Stage 5 — Admin promotions API
- CRUD, validation, edit rules, pause/resume/archive/duplicate, codes list, issue to customers, stats, margin impact.
- **Test (curl):** validation matrix (fixed without minimum → 400, etc.); locked fields after a redemption; the Welcome promotion
  can't be deleted; edit welcome 10%→15% → new registration gets 15%, existing code keeps 10% (**W1**);
  non-admin → 403; stats match a hand-checked SQL query.

### Stage 6 — Admin promotions UI
- List, drawer form, detail page, issue-codes dialog, margin warning; order drawer + analytics tile updates.
- **Test (Playwright):** create shared % and fixed promotions end-to-end, then use them as a customer; pause → storefront
  message; welcome promotion edit; margin warning appears for a deep discount.

### Stage 7 — Banners
- Model + admin API + public `GET /banners/current`; `promo-banner` component (hero/slim), presets, placeholders, countdown,
  close, Apply to cart; admin banner manager with live preview.
- **Test:** curl (placeholder resolution, personal promotion can't be linked, scheduling picks the right banner,
  public response has no internal fields); Playwright (hero on home, slim elsewhere, close persists, mobile layout,
  banner disappears when the promotion is paused or ended).

### Stage 8 — Finish
- Regression smoke over all storefront/admin pages; lint clean for new files.
- Docs: README features, `MIGRATIONS-PLAN.md` Phase 6 entries (Promotions, DiscountRedemptions, DiscountCodes changes, Banners),
  deploy notes (`DB_SYNC=true` once + `npm run promo:backfill`), `FIXES-AND-NEXT-STEPS.md` update.

### Stage 9 — Later (optional this session)
- Marketing consent (+ unsubscribe), campaign emails through the outbox, expiry reminders.

---

## 9. Risks

| Risk | Mitigation |
|---|---|
| Checkout change breaks payments | Stage 3 harness asserts Stripe amount = displayed total; expected-total guard; the old path is kept until Stage 3 passes |
| Backfill on production data | Idempotent script, run on a DB copy first, counts printed before/after |
| `sync({ alter: true })` on changed `DiscountCodes` columns | Only additive/nullable changes; tested on a seeded copy; documented for migrations |
| Promotion row lock contention | Only checkouts using the same promotion wait; the transaction holds it briefly |
| Timezones for start/end | Stored UTC; the admin UI shows and enters local time and converts it |

---

## 10. Progress log

### Stage 0 — done (2026-12-25)
- Working directly on `BYO-project` (no feature branch, per decision).
- Local MariaDB 10.11 on port 3307 (scratchpad), BE on port 3101. Baseline: welcome-code checkout,
  Stripe amount = displayed total for 6 carts. `tsc` clean; ESLint 145 errors (existing).
- Vitest approved (dev dependency only).

### Stage 1 — done (2026-12-25)
Files: `models/promotion.model.ts`, `models/discountRedemption.model.ts`, `models/discountCode.model.ts` (extended),
`models/index.ts`, `services/promotions/codes.ts`, `services/promotions/bootstrap.ts`, `scripts/promo-backfill.ts`,
`config/schemaSync.ts`, `app.ts`, `controllers/shared/auth.controller.ts`, `seed.ts`, `package.json` (`promo:backfill`).

Changes from the plan (and why):
- `DiscountCodes.promotionId` is **nullable** in the schema: `sync({ alter: true })` cannot add a NOT NULL FK to a table
  with rows. The app always sets it; make it NOT NULL in the baseline migration.
- The backfill also **runs on every boot** (`initPromotions()` in `app.ts`), not only via `npm run promo:backfill`:
  otherwise an order placed between deploy and a manual backfill would have no usage row and its code could be used again.
- The Welcome promotion starts with **`firstOrderOnly = false`**: today's welcome codes work on any order, so enabling it
  would silently change behaviour for existing users. Admins can switch it on.
- Status columns (`codeKind`, `discountType`, `audience`, redemption `status`) are `STRING` + TypeScript unions, like `Outbox.status`,
  not MySQL ENUMs (safer with `alter`).
- Two `sync({ alter: true })` problems found and fixed:
  1. `DiscountCode.belongsTo(User)` needs an explicit `onDelete: "CASCADE"`: with a nullable `userId` the default `SET NULL`
     rule is re-added **before** the column becomes nullable, which MariaDB/MySQL reject (errno 150, boot fails).
  2. `alter` never changes NULL/NOT NULL of a column that has a foreign key. `schemaSync.ts` now has `applyColumnFixups()`
     (idempotent, checks `INFORMATION_SCHEMA`) that makes `DiscountCodes.userId` nullable. Move it into the baseline migration.
- Redemption FK to `DiscountCodes` is CASCADE (users are never deleted, but User → codes is CASCADE and a RESTRICT here
  would block that chain); the FK to `Promotions` is RESTRICT (protects history).

Tests run:
- Upgrade path: old-schema dump with orders covering every case (Delivered / cancelled after payment / cancelled while
  Pending / 6 Pending) → boot with `DB_SYNC=true` → 12 codes linked + snapshotted, 9 usage rows with the expected
  statuses (consumed, consumed, released, 6 × reserved), `userId` nullable, FK rules as intended.
  Second boot: no changes (idempotent), no duplicate indexes.
- Fresh install: `npm run seed` creates the Welcome promotion (12 personal codes, snapshotted) and 4 demo promotions
  (HOLIDAY20 fixed $20 / $100+, BUNDLE10 10% / 3+ items, SPRING15 scheduled 15% capped at $40, a draft personal promotion).
- Registration via API issues `WELCOME-XXXXXXXX` linked to the Welcome promotion (10%, 30 days).
- Old checkout unchanged: 6 carts with a welcome code, Stripe amount = displayed total = order row.
- `tsc` clean; ESLint 144 errors (one fewer), new files lint-clean.

Known, left for later stages:
- The welcome email text still says "10%" (hard-coded template): use the promotion's description in Stage 5,
  when admins can edit it. Also skip issuing welcome codes while the Welcome promotion is paused (Stage 5).
- Checkout still uses the legacy `used` flag; new orders get usage rows only via the boot backfill until Stage 3.

### Stage 2 — done (2026-12-25)
Files: `services/promotions/discountEngine.ts` (new), `services/promotions/discountEngine.test.ts` (new),
`services/cartTotals.service.ts` (takes `DiscountTerms | null` instead of a percentage; adds `cartSubtotalCents`, `cartItemCount`),
`controllers/storefront/cart.controller.ts` + `order.controller.ts` (pass `percentTerms(...)`, same results),
`package.json` (`vitest` dev dependency, `npm test`, `npm run test:watch`), `tsconfig.json` (test files excluded from the build).

Engine API:
- `discountAmountCents(terms, subtotal)`: percent (half-up, optional cap) or fixed, never more than the subtotal.
- `evaluateDiscount({ terms, rules, code, cart, customer, usage, now })` → eligible + `discountCents`, or a reason + data.
  Order of checks: code usable at all (owner, draft, expired/archived, not started, paused) → customer (limits, first order,
  group) → cart (minimum subtotal, minimum items). Someone else's personal code and drafts report `NOT_FOUND`.
  End dates are exclusive; "new" (registered ≤ N days) is inclusive; "inactive" = ordered before and last order > N days ago.
- `decideApply(current, candidate)` → `replace | keep | reject`: higher dollar saving wins, ties keep the current code.
  A code that only misses a cart condition (`MIN_SUBTOTAL`, `MIN_ITEMS`) can be attached ("Add $12.40 more…")
  and replaces a current code that does not apply either; it never replaces a code that applies.
- `reasonMessage(code, reason, data)`: customer-facing text for every reason.

Tests: 50 unit tests (`npm test`, < 1 s): rounding, cap, fixed ≤ subtotal, every reason, boundaries (start/end instant,
exact minimum, audience day limits), order of checks, percent vs. fixed comparison, messages, plus a regression test
that runs the pre-Stage-2 `computeCartTotals` and the new one on 5,000 random carts (identical results).
Checked that the tests fail when the rounding is broken on purpose. Checkout harness: Stripe amount = displayed total
(6 carts). Build excludes test files. `tsc` clean, ESLint unchanged (144; new files clean).

### Found for Stage 3: declined card blocks the code (existing bug)
Every "Pay" click creates a new PaymentIntent and Pending order (`process-order.component.ts handlePayment`).
After a declined card, the retry fails with "This discount code has already been used", because the first Pending
order still holds the reservation; the code comes back only when the reconciliation job cancels that order
(30–45 minutes). With usage limits this would affect every promotion.
Fix in Stage 3: when a customer starts a new payment, their earlier Pending orders are superseded: cancel the old
PaymentIntent at Stripe; if that works, cancel the order (releases the code, restocks nothing because stock is only
taken when paid). If the old PaymentIntent already succeeded (payment went through), keep it — the webhook fulfils
it and the code counts as used.
- Not tested on MySQL 8 (only MariaDB 10.11 locally): test the upgrade on a MySQL 8 copy before deploying.

### Stage 3 — done (2026-12-25)
Files: `services/promotions/promotion.service.ts` (new), `services/cartView.service.ts` (new, cart view shared by
`GET /cart` and My discounts), `controllers/storefront/discounts.controller.ts` + `routes/storefront/discounts.routes.ts` (new),
`controllers/storefront/cart.controller.ts`, `controllers/storefront/order.controller.ts`, `services/orders.service.ts`,
`errors/AppError.ts` + `middlewares/errorHandler.ts` (optional `details` in error bodies), `middlewares/rateLimit.middleware.ts`,
`validation/cart.schemas.ts`, `routes/storefront/cart.routes.ts`, `routes/storefront/index.ts`.

API (storefront, customer-only):
- `POST /app/cart/discount` `{ code }` (alias `POST /app/cart/validate-discount` for cached old frontends): higher saving wins.
  200 `{ decision: replace|keep|already_applied, message, discount, totals, valid, code, discountPercentage }`;
  400 `{ reason, message }` for codes that cannot be used. Rate limit: 20 attempts / 15 min per customer (429 after).
- `GET /app/cart`: `discount` = `{ code, description, type, percentage, amountOff, minSubtotal, minItems, maxDiscount,
  applied, savings, reason, message, missing?, missingItems? }` (`code` and `percentage` kept for the old frontend).
- `POST /app/cart/create-payment-intent` `{ addressId, expectedTotalCents? }`:
  409 `{ code: "TOTAL_CHANGED", total, discount }` if the total differs from the one shown (nothing sent to Stripe);
  409 `{ code: "DISCOUNT_UNAVAILABLE", reason }` if the code ran out under the lock (PaymentIntent cancelled), or if an old
  frontend (no `expectedTotalCents`) checks out with a code that no longer applies.
- `GET /app/discounts`: `{ available: [...], history: [...] }` with `status` available|upcoming|used|expired|unavailable,
  `kind`, `startsAt`, `expiresAt`, `usedAt`, `inCart`, plus the discount fields above.

Behaviour:
- Checkout supersedes the customer's earlier Pending orders (PaymentIntent not succeeded/processing → cancelled at Stripe,
  order cancelled with reason `superseded_by_new_checkout`, code released). Fixes the declined-card retry.
- What the customer sees (cart, apply, My discounts) does not count their own unpaid reservations; checkout counts
  everything after superseding. If an earlier payment really succeeded (webhook pending), the retry gets 409 TOTAL_CHANGED
  (reason ALREADY_USED) before anything is charged.
- A code below its minimum stays attached and is shown as not applied; checkout then charges without it (no order link,
  no usage row) — the total the customer saw.
- Reservation: READ COMMITTED transaction, promotion row `FOR UPDATE`, re-evaluate, create order + usage row.
  Pending → Cancelled releases; paid consumes; Paid/Shipped → Cancelled keeps it consumed (as before).
- Legacy `DiscountCodes.used` / `orderId` kept in sync for personal codes (admin drawer/analytics until Stage 6).

Tests — harness with a fake Stripe (in-memory PaymentIntents with Stripe's states; cancel of a succeeded/cancelled PI throws
like Stripe) and signed webhooks sent over HTTP (the app's real signature check), 25+ scenarios, **151 checks, 3 runs in a row
all passing** on fresh seeds. Covered: welcome code end to end, duplicate webhook, every rejection reason, lowercase codes,
minimum subtotal/items (attach, then apply), cap, better-code-wins both ways, first order, all customer groups, per-customer
limit, 5-way race for the last use, 12-way race for 3 uses, double-click Pay, expected-total guard (promotion paused
mid-checkout), declined card with and without webhook, paid-in-another-tab, customer cancel, reconciliation (abandoned and
missed webhook), out of stock at payment (refund sent), admin cancelling a paid order, My discounts, old-frontend path,
rate limit, and database-wide consistency checks (no limit exceeded, every discounted order has its usage row, usage status
matches order status, legacy flag, order discount = recorded discount). Every checkout asserts Stripe amount = order total =
shown total.
Mutation checks (to prove the tests can fail): without the promotion lock 2 customers got the last use and 6 got a 3-use code;
with the lock but REPEATABLE READ 7 got a 3-use code and a double-click used one welcome code twice. Both restored.
Unit tests 50/50, `tsc` clean, ESLint 144 (unchanged, none in changed files).
Harness: `harness/stage3.js` in the session scratchpad (not in the repo).

Left for Stage 4 (frontend): the current UI still works (legacy fields), but shows fixed-amount codes as "null% off",
does not send `expectedTotalCents`, and only recognises the old expired-code message.

### Stage 4 — done (2026-12-25)
Files (FE): `storefront/discount-box/*` (new, shared code box), `storefront/my-discounts/*` (new, profile tab),
`shared/utils/discount.utils.ts` (new, labels), `storefront/models/cart.models.ts`, `storefront/services/cart.service.ts`,
`storefront/process-order/*`, `storefront/cart/*` (guest panel), `storefront/cart-table/*`, `storefront/profile/*`,
`auth/login/login.component.ts`, `admin/orders/orders.component.html` (no "(null% off)" for fixed-amount codes).

UI:
- Code box (checkout panel): green chip when applied (code, value, saving), amber chip when attached but not applied yet
  with what is missing; input stays visible ("Have another code?"); messages for kept/replaced/already applied/errors.
- Summaries (cart table + checkout): "Discount (10%)" for percent codes, "Discount (HOLIDAY20)" for fixed amounts.
- Payment step: "Total to pay" line; sends `expectedTotalCents`; on 409 refreshes the totals and explains
  ("Your total has changed: … Nothing was charged. Please check the new total and press Pay Now again.").
- Guest panel on the cart page: Login / Register buttons + code box; Apply saves the code (sessionStorage) and opens the
  login dialog; after login the guest cart is merged, the code applied, and one toast reports both.
- Profile → My Discounts: cards (value, description, conditions, expiry, Copy, Apply to cart / Go to cart, "In your cart"),
  History (used / expired).

Tests: Angular build clean. Browser tests (Playwright + Chromium, `harness/e2e-ui.js`): real UI against the API with the
fake Stripe; a fake Stripe.js in the browser (card 4242… pays, 4000 0000 0000 0002 is declined, signed webhooks sent) —
**32 checks passing**: guest → login → code applied, amber/green states, summaries, better code kept, error messages,
declined card then successful retry (DB: declined order cancelled + code released, paid order consumed), My Discounts
(cards, history, Apply to cart, In your cart), promotion paused on the payment step (409 → new total, nothing charged,
second Pay charges the new total), mobile 390×844 (no horizontal overflow). Screenshots reviewed; fixed: code/button
wrapping on the My Discounts card, history tag stretching on mobile, guest-panel icon rule that would have enlarged every
icon inside the panel. Manual test build: `fe-manual` on :4201 (API URL patched to :3101, fake Stripe.js injected; scratchpad
only, nothing in the repo). Smoke-tested customer checkout + admin order drawer on it.

Found, not fixed (existing, unrelated): the checkout stepper labels are swapped — step 1 (address + code) is labelled
"Payment", step 2 (card) "Delivery".

### Stage 4 addition — pick a code from a list (2026-12-25, requested after Stage 4)
- Checkout code field (customers) is a PrimeNG AutoComplete: type any code (Apply / Enter), or open the list of the
  customer's own usable codes (My Discounts data, evaluated against the current cart). Each entry shows code, value and
  "Saves $X on this cart" or what is missing ("Add $46.00 more…"); the top one is tagged "Best value" when it beats the
  applied code. Picking an entry applies it. Codes already in the cart and not-started ones are not listed. Typing filters
  the list; a typed code not in the list shows no "No results" (it may still be a valid shared code). Guests keep the plain input.
- The list is reloaded after every cart/code change (savings depend on the cart) but never pops open by itself:
  suggestions are only set when the customer opens the list or types; search delay 0 and the panel is closed on apply
  (a delayed search used to reopen it over the "kept" message — found by the browser test).
- Applied code: the small × became a visible "Remove" button; the field has its own × to clear typed text.
- Placeholder: "Enter or pick a code (N)" (fits on 390 px).
- Browser tests: 43 checks passing (new: list content and order, Best value, pick applies, field cleared, list excludes the
  applied code, filtering, no "No results", Remove button, list does not cover the message).

### Stage 5 — done (2026-12-25)
Files: `validation/promotion.schemas.ts`, `services/promotions/adminPromotions.service.ts`,
`controllers/admin/admin-promotions.controller.ts`, `routes/admin/admin-promotions.routes.ts` (new);
`routes/admin/index.ts`, `middlewares/validate.middleware.ts` (query validation → `res.locals.query`),
`utils/sqlDate.ts` (new), `controllers/shared/auth.controller.ts`, `services/email.service.ts`.

API (`/app/admin/promotions`, admin only). Dollars and percentages in, dollars and percentages out (stored as cents / bp):
| Method | Path | Notes |
|---|---|---|
| GET | `/` | `status` (all = not archived), `kind`, `type`, `search` (name/code/prefix), `sortBy` (createdAt, name, used, revenue, endsAt), `sortDir`, paging. Welcome first. `meta.statusCounts` for filter chips |
| POST | `/` | `publish: true` = live, otherwise draft. → `{ promotion, warnings }` |
| GET | `/:id` | + `usage { used, totalLimit, paidOrders, revenue, discountGiven }`, `locked { code, codeKind, discountType }` |
| PATCH | `/:id` | any subset; → `{ promotion, warnings }` |
| DELETE | `/:id` | only never-used, non-system promotions (204) |
| POST | `/:id/publish` · `/pause` · `/resume` · `/archive` · `/duplicate` | duplicate = draft "Copy of …" with a free code `ORIGINAL-XXXX` |
| GET | `/:id/codes` | codes with customer e-mail, issued/expires, uses, status (available/used/expired), issued terms; `search`, `status`, paging |
| POST | `/:id/codes` | `{ userIds }` → `{ issued, skipped }` (personal only; skips admins, unknown ids, customers holding a usable code) |
| GET | `/:id/stats` | `from`/`to`: orders, revenue, discount given, AOV vs. other orders, new vs. returning, per day, last 20 orders. Refunded (cancelled) orders excluded |
| POST | `/margin-impact` | terms → active products that would sell below supply cost (percent: per product with cap; fixed: worst case at the minimum) |

Rules: 6.1 validation (fixed needs minimum > amount, warning above 50 %; percent 1–90; shared needs a code 3–32 chars
[A-Z0-9-], unique in any case; personal needs validity days; end after start; customer groups need their parameter).
Fields that do not apply are cleared (e.g. the cap when switching to fixed). 6.2 locks after the first use (code, kind,
type; kind also for the Welcome promotion); limits cannot drop below uses so far; value/conditions changes after use give
a warning; personal promotions warn that issued codes keep their terms (W1) as soon as codes exist. Archived promotions
cannot be edited/paused/published; the Welcome promotion cannot be archived or deleted (pause it instead).
Welcome: no code is issued while the promotion is not live; the welcome e-mail shows the promotion's description +
validity (HTML-escaped) instead of the hard-coded "10% off your first order — valid for 30 days".

Bug found and fixed: Sequelize formats a Date passed as a raw-query replacement in the server's local time zone
(12:00Z → '14:00' on EET), while model dates are stored in UTC, so date filters in raw SQL were shifted by the UTC offset
(stats returned nothing). `toSqlUtc()` is used for raw-query dates. Existing, not changed: the dashboard / category
analytics pass `getStartDate()` Dates the same way, so their "last N days" window is shifted by the server's UTC offset
(no effect on a UTC server such as Railway; 2 h on an EET dev machine).

Tests: `harness/stage5.js` — **100 checks passing** (access 401/403; list statuses, usage, filters, search, paging;
11-case validation matrix; duplicate code in any case; draft → publish; cents/bp storage; type switch clears stale
fields; edit rules before/after use; W1 on the Welcome promotion incl. e-mail text and escaping; paused Welcome = no code
and no discount block; pause/resume/archive/duplicate/delete; personal codes issue/skip/search/used filter + customer sees
and uses them; stats incl. new vs. returning and a refunded order; margin check against SQL; consistency).
Regression: unit 50/50, Stage 3 harness 151/151, storefront browser tests 43/43. ESLint 144 (unchanged, new files clean).

### Stage 6 — done (2026-12-25)
Files (FE): `admin/models/admin-promotions.models.ts`, `admin/services/admin-promotions.service.ts`,
`admin/promotions/promotions.component.*` (list), `admin/promotions/promotion-form/*` (create/edit drawer),
`admin/promotions/promotion-detail/*` (detail page), `admin/promotions/promotion-format.ts` (new);
`admin/admin.routes.ts` (`promotions`, `promotions/:id`), `admin/admin-layout/admin-layout.component.html` (menu entry).
BE: `controllers/admin/admin-analytics.controller.ts` — the "Discount Code Status" chart now reads DiscountRedemptions:
Redeemed = paid uses of any code in the period (shared codes were counted as 0 before, the legacy flag is per code),
Active / Expired unused = personal codes issued in the period.

UI:
- List: status chips with counts (All hides archived), search (name/code), type/kind filters, sort; columns promotion
  (+ Built-in tag), code (or prefix + personal codes issued), discount + conditions, status, uses (bar when limited),
  revenue, discount given, validity; row click → detail; ⋮ menu shows only valid actions (publish for drafts,
  pause/resume, duplicate, archive if not built-in, delete only if never used); pause/archive/delete ask for confirmation.
- Drawer: Basics · Code (shared/personal, Generate) · Discount (percent + cap / fixed + required minimum, "more than half"
  warning) · live margin warning (hidden while the terms change or are invalid) · Conditions · Limits (minimum = uses so far)
  · Schedule (local time) · Visibility. Locked fields disabled with an explanation; banner when the promotion was used or
  personal codes were issued (W1); server field errors shown under the field; warnings from the API shown in the toast;
  dirty-state guard; create → "Save as draft" / "Create & publish" → opens the detail page.
- Detail: KPIs (paid orders, revenue, discount given, AOV vs. orders without it, new/returning), uses-per-day chart,
  terms, personal codes table (search, status filter, paging) with "Issue codes" (customer search by e-mail, multi-select,
  result with issued codes and skip reasons), recent orders; header actions.

Tests: `harness/e2e-admin.js` (Playwright) — **46 checks, 3 runs in a row passing**: menu → list, rows/chips/filters/
search, create validation (required, min ≤ amount, half warning, margin result vs. SQL, no result for invalid terms,
duplicate-code server error under the field, Generate), publish → detail, stored cents, KPIs/chart/recent orders with a
real fake-Stripe order, locked fields + warning toast after use (paid order keeps its discount), pause/resume
(customers get PAUSED), publish + issue personal codes (skip on repeat, codes table, customer sees the code), Welcome
offer rules (no archive, W1 toast), duplicate/delete/archive via the row menu (no Delete for used), analytics breakdown
counts shared-code uses, analytics page without browser errors. Screenshots reviewed; fixed: Uses column wrapping, the
highlighted minimum-order field overflowing the drawer, issue-dialog note layout, one-day chart bar width, row menu
clipped at 1440 px, stale margin result (showed 100 % from intermediate invalid terms).
Regression: unit 50/50, Stage 3 151/151, Stage 5 100/100, storefront browser 43/43; `tsc` clean; ESLint 144 (unchanged).

### Fix after Stage 6 — 403 on /admin/promotions, "Create" doing nothing (2026-12-25)
Reported: the promotions list returned 403 and "Create & publish" in the drawer appeared to do nothing.
Cause: a login token from before a re-seed. The seed creates users in a non-deterministic order (bulkCreate with
async password hooks), so ids change on every seed, and every tokenVersion is 0 again. `verifyToken` looked the user up
by id only, so the old token (payload: admin) resolved to whichever account now has that id (a customer) → the
frontend showed the admin panel (role from the token), the API answered 403 (role from the database); the drawer's
create request got 403 too (only a red toast). Reproduced in a browser with a token built the same way.
This is also a security issue outside testing: after a demo-database reset (`SEED_CONFIRM`), an old token acts as a
different account — a customer's old token landing on the admin's id had admin access (verified: 200).
Fix: `services/token.service.ts verifyToken()` also requires the token's e-mail to match the account → 401, and the
existing auth interceptor logs the user out and redirects to the storefront. Verified: stale admin token → 401 + logout;
customer token on the admin's id → 401; fresh logins unaffected. Regression: unit 50, Stage 3 151, Stage 5 100,
storefront browser 43, admin browser 46 — all passing.
Optional follow-up: make the seed create users in a fixed order (stable ids across seeds).
Test-setup note: two test-server restarts had silently failed (stale PID file, port in use), so one browser-test round ran
against a server started at 16:56; all backend changes except this fix predate it, so those results stand.

### Fix 2 after Stage 6 — "Create & publish" still appeared to do nothing (2026-12-25)
Probed in a browser with human-like input (typed, Generate, personal codes, fixed ↔ percent, dates, customer groups,
Escape / click outside, date picker): every complete form saved. The button failed silently when the form was invalid
in a way the admin could not see:
1. the error was out of view — the button is at the bottom of a long drawer, "Internal name" / "Code" at the top
   (no request, no toast, the "Required" message scrolled away);
2. an invalid field that is no longer shown blocked saving (e.g. a 2-letter code typed, then "Personal codes" chosen).
(The user's own "test123" promotion in the test DB shows that a complete form did save.)
Fix (`promotion-form.component.ts`): fields hidden for the current kind/type/customer group are not validated (they are
not sent either); an invalid click shows a toast naming the fields ("Please check: Internal name.") and scrolls the drawer
to the first error with the cursor in that field; server-side field errors (e.g. "Already exists") are scrolled into view
the same way (waits for the message to render). Admin browser tests: +4 checks (50/50, twice); storefront 43/43.

### Stage 7 — done (2026-12-25)
Files (BE): `models/banner.model.ts`, `services/banners.service.ts`, `validation/banner.schemas.ts`,
`controllers/admin/admin-banners.controller.ts`, `routes/admin/admin-banners.routes.ts`, `routes/storefront/banners.routes.ts` (new);
`models/index.ts` (Banner → Promotion / ProductCategory, ON DELETE SET NULL), `routes/admin/index.ts`, `routes/storefront/index.ts`,
`services/promotions/adminPromotions.service.ts` (`promotionStatuses()`), `seed.ts` (demo banner linked to HOLIDAY20).
Files (FE): `shared/constants/banner-backgrounds.ts`, `storefront/models/banner.models.ts`, `storefront/services/banner.service.ts`,
`storefront/promo-banner/*`, `admin/models/admin-banners.models.ts`, `admin/services/admin-banners.service.ts`, `admin/banners/*` (new);
`storefront/layout/*` (slim bar), `storefront/home-page/*` (hero), `shared/interceptors/auth.interceptor.ts` (`/banners` is public),
`admin/admin.routes.ts`, `admin/admin-layout/admin-layout.component.html` (menu).

API: `GET /app/banners/current` (public, `Cache-Control: public, max-age=30`) → `{ banner: { id, version, headline, subtext,
backgroundKey, code, cta, endsAt, showCountdown } | null }`, texts already filled. Admin `/app/admin/banners`: GET list (status
live / hidden / scheduled / ended / disabled / promotion_not_live, effective window, overlaps, rendered), GET/:id, POST, PATCH/:id,
DELETE/:id, POST /preview (`{ banner, errors }` for unsaved values).
Rules: one banner at a time — enabled, inside its window (own dates, else the linked promotion's), linked promotion active; latest
effective start wins (no start = its creation time). Placeholders `{value} {code} {minOrder} {endsAt} {description}`; unknown ones and
ones the promotion cannot fill are rejected on save (preview shows them as typed + the errors); shared-code promotions only, not
archived; button needs label + category; countdown needs an end date; end after start. A deleted promotion unlinks its banner, which
then is not shown ({code} can no longer be filled). Texts are rendered as text (no HTML).
Backgrounds: 8 presets; headline, subtext and button reach WCAG AA (>= 4.5:1) against every gradient stop (script reads the real
constants file; lowest 5.02). Christmas changed to an all-green gradient (the green→red mix looked muddy).
Storefront: hero at the top of the home page; slim bar under the navigation on the other storefront pages; countdown (refetches when
it reaches zero); Copy; Apply to cart (customer: applies, one-code rule applies; guest: code kept, applied right after login); button →
storefront filtered by the category; close remembered per banner version (an edit shows it again). Layout uses container queries, so
the admin's phone preview behaves like a phone.
Admin: Banners page (live banner highlighted, storefront look of each banner, promotion link, schedule incl. "follows the promotion",
overlap warnings, enable toggle, edit, delete); drawer with a sticky live preview (hero / slim × desktop / phone) from the backend preview,
placeholder chips, background swatches, promotion/category pickers, schedule, countdown, enabled.

Bug found and fixed: placeholder chips took keyboard focus and put the cursor back into the text field only a moment later; typing
right after a click went to the chip, and every space "clicked" it again (headline became "{value}{value}…{code}"). The chips no longer
take focus (mousedown prevented) and insert at the cursor at once.
Test notes: browser suites must run on a freshly restarted test backend — the in-memory login rate limit (10 per 15 min per IP) is
shared by all browser logins from localhost and returned 429 after many runs (working as designed).

Tests: `harness/stage7.js` (API) **42 checks**; `harness/e2e-banners.js` (Playwright) **40 checks, 3 runs in a row** — storefront hero
(texts, countdown, preset colours, Copy, Apply → $20 saved, category button), slim bar on the cart/product pages, close remembered after a
reload, guest Apply → login → applied, mobile hero/slim (no overflow, stacked actions, countdown hidden at narrow width), admin list (live,
follows the promotion, overlap), create with preview (chips insert at the cursor, placeholders filled, background switch, {endsAt} /
countdown errors, phone width stacks, slim variant), new banner live / old hidden, disable → old back, promotion paused → no banner,
edit, delete, no browser errors. Regression: unit 50, Stage 3 151, Stage 5 100, storefront 43, admin 50 — all passing. ESLint 144 (unchanged).
