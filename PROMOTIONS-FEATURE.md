# Vendo — Promotions & Campaigns: Feature Summary, Remaining Work and Manual Test Plan

Session date: 2026-12-25 · Branch: `BYO-project` · **Nothing is committed yet.**

Related documents:
- `PROMOTIONS-PLAN.md` — the technical plan and a stage-by-stage progress log (API tables, rules, test results).
- `FIXES-AND-NEXT-STEPS.md`, `ARCHITECTURE-REVIEW.md`, `MIGRATIONS-PLAN.md` — from the previous session.

Contents
1. Session summary
2. What the feature does
3. How it is built
4. Bugs and issues found during the session
5. What is left
6. How to test locally
7. Manual test plan
8. Automated tests
9. Files added / changed

---

## 1. Session summary

| Step | What happened |
|---|---|
| Feature proposals | Five features proposed: forgot password + e-mail verification, **promotions**, wishlist + back-in-stock alerts, image upload + gallery, order details + invoice. |
| Choice | **Promotions** — admin-managed discount codes. |
| Scope | Three options presented; **Option 2 — "Codes + campaigns"** chosen. Campaign e-mails moved to a later session. |
| Product decisions | Codes need a login · one code per order, the one that **saves more** wins · fixed-amount codes must have a minimum order · a panel for all codes incl. the welcome codes · **W1**: codes already issued keep their terms · conditions C1, C2, C4, C5 (not C3 categories, C6 tiers) · banner **B3** (hero on home + slim bar elsewhere) with preset backgrounds · margin check = warning only. |
| Stage 0 | Local test setup (MariaDB, fake Stripe), baseline recorded. |
| Stage 1 | Data model: Promotions, DiscountRedemptions, extended DiscountCodes; welcome offer became a built-in promotion; automatic backfill of existing codes/orders. |
| Stage 2 | Discount engine (pure rules) + 50 unit tests (Vitest added). |
| Stage 3 | Cart, checkout, Stripe webhook, cancellation on the new engine; concurrency-safe usage limits; "total changed" guard; declined-card retry fix; My Discounts API. Tested with a fake Stripe (151 checks). |
| Stage 4 | Storefront UI: code box, messages, guest → login → code applied, My Discounts tab. **Addition on request:** code picker (dropdown of the customer's own codes) + visible "Remove" button. |
| Stage 5 | Admin promotions API (CRUD, rules, personal codes, stats, margin check); welcome e-mail text from the promotion. |
| Stage 6 | Admin UI: Promotions list, create/edit drawer, detail page with KPIs and personal codes; analytics chart fixed. |
| Fixes after Stage 6 | (1) 403 on the admin promotions page → stale login token after a re-seed; also a real **security issue**, fixed. (2) "Create" appeared to do nothing → invisible form errors, fixed. |
| Stage 7 | Campaign banners: storefront hero + slim bar, admin Banners page with live preview. |

---

## 2. What the feature does

### 2.1 In one paragraph
Admins create **promotions** (a percentage or a fixed amount off, with conditions, limits and dates). A promotion has either
**one shared code** for everyone (e.g. `HOLIDAY20`) or **personal codes** (one unique code per customer, e.g. the welcome code).
Customers apply one code per order in the cart; the backend decides if it applies and how much it saves, and the amount charged by
Stripe is always the amount shown. A **campaign banner** advertises a promotion on the storefront. Admins see usage, revenue and
discount given per promotion.

### 2.2 Concepts

| Concept | Meaning |
|---|---|
| **Promotion** | The rule: name, customer-facing description, discount, conditions, limits, dates, status. |
| **Shared code** | One code for everyone (`XMAS20`). Terms always come from the promotion. |
| **Personal codes** | One unique code per customer (`WELCOME-3F9A1C2B`, `VIP-…`). The money terms are **copied onto each code when it is issued**, so later edits of the promotion only affect new codes (decision **W1**). |
| **Welcome offer** | Built-in personal promotion: every new customer gets a code. Admins can edit it (value, validity, first-order-only…) or pause it, but not archive/delete it. |
| **Usage (redemption)** | Every order that used a code: *reserved* while unpaid, *consumed* once paid, *released* if the unpaid order is cancelled. Limits count reserved + consumed. |
| **Banner** | The storefront advert for a promotion. Only one is shown at a time. |

### 2.3 Discount options (what an admin can set)

| Setting | Options / rules |
|---|---|
| Type | **Percentage** 1–90 % (optional cap, e.g. "20 % up to $50") or **fixed amount** (requires a minimum order that is higher than the amount; warning if the amount is more than half of it). |
| Conditions | **C1** minimum order · **C2** first order only · **C4** minimum number of items · **C5** customer group: all / new customers (registered ≤ N days) / inactive customers (ordered before, but not in the last N days) / top spenders (spent ≥ $X). |
| Limits | Total uses (e.g. first 100) · uses per customer (default 1). |
| Dates | Start / end (or none). Personal codes: "each code valid N days after issue". |
| Visibility | Shared codes can be shown to all customers in My Discounts and the checkout code list. |
| Status (automatic) | Draft · Scheduled · Active · Paused · Expired · Used up · Archived. |

Editing rules: before anyone used a promotion everything can change. After the first use the **code, shared/personal and type are
locked** (duplicate the promotion instead), limits cannot go below the uses so far, and changing the value/conditions is allowed with
a warning (paid orders keep their discount).

### 2.4 Customer experience

- **Code box at checkout** (cart page):
  - type a code, **or** open the dropdown listing the customer's own codes with what each one does *for this cart*
    ("Saves $15.44 on this cart" / "Add $46.00 more…"); the best one is marked **Best value**; picking one applies it;
  - **green** tag when applied (code, value, saving, **Remove** button); **amber** tag when attached but not applicable yet, with what
    is missing ("Add $12.40 more to use HOLIDAY20 (minimum order $100.00)"); it starts applying by itself once the cart qualifies;
  - **one code per order**: applying a second code keeps the one that saves more, and says so
    ("Your current code HOLIDAY20 already saves you more ($20.00 vs $15.44)");
  - clear errors: "Invalid discount code.", "You have already used …", "… expired on Dec 24, 2026.", "… is valid from …",
    "… is valid on your first order only.", "… has reached its usage limit.", "… is currently not available.".
- **Summaries** show "Discount (10%)" or "Discount (HOLIDAY20)" for fixed amounts.
- **Payment step** shows "Total to pay". If the total changed in the meantime (e.g. the promotion was paused a second ago), nothing is
  charged and the customer sees the new total ("Your total has changed… Nothing was charged. Please … press Pay Now again.").
- **Declined card → Pay again** keeps the discount (the earlier unpaid checkout is cancelled and the code released).
- **Guests** can enter a code (or click "Apply to cart" on the banner); they are asked to log in, and the code is applied right after
  login together with the guest-cart merge (one combined message).
- **Profile → My Discounts**: cards for available codes (value, conditions, expiry, Copy, Apply to cart / Go to cart, "In your cart"),
  plus a history of used and expired codes.
- **Welcome e-mail** shows the welcome promotion's text and validity (no code is issued while the welcome offer is paused).
- **Campaign banner**: large hero at the top of the home page, slim bar under the navigation on all other storefront pages; headline
  with the promotion's values, countdown, code with Copy, Apply to cart, optional button to a category; can be closed (remembered until
  the banner is edited); disappears automatically when the promotion is paused or ends.

### 2.5 Admin experience

- **Promotions** (menu):
  - list with status chips and counts, search, filters, sorting; usage bar, revenue, discount given, validity; row menu with only the
    actions that make sense (publish, pause/resume, duplicate, archive, delete only if never used);
  - create/edit drawer: sections Basics · Code (Generate) · Discount · live **margin warning** ("152 of 211 active products would sell
    below cost") · Conditions · Limits · Schedule · Visibility; locked fields explained; errors shown under the field, the form scrolls
    to the first error and a toast names the fields;
  - detail page: KPIs (paid orders, revenue, discount given, average order value vs. orders without it, new vs. returning customers),
    uses-per-day chart, terms, recent orders; for personal promotions a codes table and **Issue codes** (pick customers by e-mail).
- **Banners** (menu): each banner with its storefront look, status (Live / Hidden — a newer banner is live / Scheduled / Ended /
  Disabled / Promotion not live), promotion, dates ("follows the promotion"), overlap warnings, enable toggle; editor with a **live
  preview** (home hero or slim bar, desktop or phone), placeholder buttons `{value} {code} {minOrder} {endsAt} {description}`,
  8 background presets (all checked for readable text, WCAG AA), button to a category, countdown, schedule.
- **Orders**: the order drawer shows the code used (no more "(null% off)" for fixed amounts).
- **Analytics**: "Discount Code Status" now counts uses of shared codes too.

---

## 3. How it is built

### 3.1 Data model (new / changed tables)

| Table | Purpose |
|---|---|
| `Promotions` (new) | The rules (amounts in **cents**, percentages in **basis points**). `systemKey='welcome'` for the built-in offer. |
| `DiscountCodes` (changed) | + `promotionId`; `userId` nullable (shared codes); + snapshot of the money terms for personal codes. Legacy `used` / `orderId` kept in sync. |
| `DiscountRedemptions` (new) | One row per order that used a code (reserved / consumed / released, discount in cents). |
| `Banners` (new) | Banner texts (with placeholders), background preset, linked promotion, button, countdown, dates, enabled. |

Existing codes and orders are **backfilled automatically on every boot** (idempotent); `npm run promo:backfill` does the same by hand.

### 3.2 Key decisions (and why)

| Decision | Why |
|---|---|
| One pure **discount engine** used for the cart, applying a code and the Stripe charge | The total shown always equals the total charged; the rules are unit-tested without a database. |
| **Promotion row lock + READ COMMITTED** when an order reserves a use | Limits hold when customers pay at the same moment. Verified: without the lock 2 customers got the "last" use; with REPEATABLE READ 7 got a 3-use code. |
| **Expected-total guard** at checkout | The customer is never charged an amount they were not shown. |
| **Superseding** earlier unpaid checkouts | A declined card followed by "Pay again" keeps the discount. |
| Own unpaid orders are ignored when *showing* a code | After a declined card and a page refresh the code does not look "already used". |
| Status derived, not stored | No scheduled job needed; status can never be stale. |
| Banner texts with placeholders filled by the backend; one preview endpoint | The admin preview and the storefront cannot differ; banners never show outdated terms. |
| Preset backgrounds instead of free colours | Text is always readable (checked by script against every colour of each gradient). |
| Banner layout by container width | The admin's phone preview behaves exactly like a phone. |

### 3.3 API overview
- Storefront: `POST /app/cart/discount` (old `/validate-discount` kept as alias) · `DELETE /app/cart/discount` · `GET /app/cart` ·
  `POST /app/cart/create-payment-intent` (+ `expectedTotalCents`) · `GET /app/discounts` · `GET /app/banners/current` (public).
- Admin: `/app/admin/promotions` (list, CRUD, publish/pause/resume/archive/duplicate, codes, issue codes, stats, margin-impact) ·
  `/app/admin/banners` (list, CRUD, preview).
- Details and response shapes: `PROMOTIONS-PLAN.md`, Stage 3, 5 and 7 sections.

---

## 4. Bugs and issues found during the session

Fixed:

| # | Issue | Fix |
|---|---|---|
| 1 | Declined card, then "Pay" again → "code already used" until a background job cancelled the unpaid order (30–45 min without webhooks). | New checkout supersedes earlier unpaid ones. |
| 2 | After a declined card + page refresh, the cart showed the customer's own code as "already used". | Own unpaid orders are ignored when showing a code. |
| 3 | Schema sync: a nullable foreign key made the server fail to start; `alter` silently skipped making `DiscountCodes.userId` nullable. | Explicit FK rule + an idempotent column fix-up in `schemaSync.ts`. |
| 4 | Raw SQL dates were written in the server's local time (stats showed nothing on a non-UTC machine). | UTC formatting helper for raw queries. |
| 5 | Analytics "Discount Code Status" ignored shared codes. | Counts uses from the usage table. |
| 6 | Admin order drawer showed "(null% off)" for fixed-amount codes. | Only shown for percentage codes. |
| 7 | **Security:** after a database reset/re-seed, an old login token could act as a *different* account (e.g. a customer's old token landing on the admin's id had admin access). Also caused the reported 403 on the promotions page. | Tokens must match the account's e-mail → otherwise 401 and automatic logout. |
| 8 | "Create promotion" appeared to do nothing: the error was scrolled out of view, or a hidden field blocked saving. | Hidden fields are not validated; invalid click → toast naming the fields + scroll to the first error. |
| 9 | Margin warning briefly showed a result for half-typed values ("100 % off"). | Cleared on change; only computed for valid terms. |
| 10 | Code list at checkout popped open over the message after applying a typed code. | Opens only on click/typing. |
| 11 | Banner placeholder buttons: typing right after a click went to the button; every space inserted `{value}` again. | The buttons no longer take keyboard focus. |
| 12 | Various layout issues (wrapping codes/buttons, mobile overflow risks, clipped row menu, muddy Christmas gradient). | Fixed after screenshot review. |

Found, **not fixed** (outside the feature):
- Checkout steps are labelled the wrong way round (step 1 "Payment" is the address step, step 2 "Delivery" is the card step).
- Dashboard / category "last N days" windows are shifted by the server's time zone (no effect on a UTC server such as Railway).
- The seed creates users in a random order, so ids change on every re-seed (no longer a security problem after fix 7).

---

## 5. What is left

### 5.1 Stage 8 — finish (next session)
1. **Manual test pass** with the plan in section 7.
2. **Documentation:** README feature sections (customer + admin); `MIGRATIONS-PLAN.md` Phase 6 entries for `Promotions`,
   `DiscountRedemptions`, `Banners`, the `DiscountCodes` changes, the column fix-up and making `DiscountCodes.promotionId` NOT NULL;
   update `FIXES-AND-NEXT-STEPS.md`.
3. **Deployment checklist:**
   - boot once with `DB_SYNC=true` (creates the new tables/columns; the backfill runs automatically and prints what it linked);
   - **test the upgrade on a copy of the MySQL 8 production database first** (only MariaDB 10.11 was available in this session);
   - deploy backend and frontend together (old cached frontends keep working: the old endpoint and response fields are kept);
   - after deploy: check the Welcome promotion exists, existing welcome codes still work, and the seeded/demo banner if any.
4. **Commit** (suggested: one commit per stage, or one per backend/frontend) — only after your go-ahead.
5. Optional: move the test harnesses from the session scratchpad into the repo (e.g. `BE/tests/integration`, `FE/e2e`) so they can be
   re-run; make the seed create users in a fixed order; fix the swapped checkout step labels.

### 5.2 Later (optional stage 9 — e-mails)
- Marketing consent (opt-in at registration and in the profile, unsubscribe link), required by GDPR for promotional e-mails.
- Campaign e-mails to a customer group (all opted-in / new / inactive / top spenders / holders of a personal code), through the outbox.
- "Your code expires in 3 days" reminders.

### 5.3 Ideas not in scope (from the options discussion)
Category-restricted promotions (C3), tiers (C6), automatic promotions without a code (crossed-out prices, sale badges), several
rotating banners, e-mail open/click tracking.

---

## 6. How to test locally

The test environment used in this session (`http://localhost:4201`, fake Stripe, test database on port 3307) lived in a temporary
session folder and **will not exist in the next session** — ask to recreate it, or use your normal setup:

1. Database: `DB/docker-compose.yml` (MySQL 8).
2. Backend: `.env` from `BE/.env.example`; first boot with `DB_SYNC=true`; `npm run seed` (wipes the database and **prints the welcome
   codes** of the demo customers and the demo promotion codes at the end).
3. Payments: Stripe **test** keys, and the Stripe CLI forwarding webhooks: `stripe listen --forward-to localhost:3000/webhook`
   (put the printed `whsec_…` into `STRIPE_LOCAL_WEBHOOK_SECRET`, leave `STRIPE_WEBHOOK_SECRET` empty locally).
   Test cards: `4242 4242 4242 4242` (paid), `4000 0000 0000 0002` (declined).
4. Frontend: `npm start` in `FE`.
5. E-mails (Brevo) are optional: without a key the welcome e-mail fails silently; everything else works.

Seed data used by the test cases (after `npm run seed`):

| Account | Password | Seeded cart |
|---|---|---|
| `admin@shop.com` | `Admin1234!` | — |
| `user@shop.com` | `User1234!` | Adjustable Flat Weight Bench $130.50 + Padded Cycling Gloves $23.85 = **$154.35** |
| `alice@shop.com` | `Alice1234!` | **$155.40** (4 items) |
| `bob@shop.com` | `Bob1234!` | **$136.50** (4 items) |
| `carol@shop.com` | `Carol1234!` | **$106.00** (2 items) |
| `dave@shop.com` | `Dave1234!` | — |

Demo promotions: **HOLIDAY20** ($20 off orders of $100+, active, 500 uses, shown to all) · **BUNDLE10** (10 % off 3+ items) ·
**SPRING15** (15 % up to $40, starts in 60 days) · **We miss you (draft)** (personal `COMEBACK-…`, 20 %, inactive customers 90+ days) ·
**Welcome offer** (personal `WELCOME-…`, 10 %, 30 days). Demo banner: "Holiday sale banner" (Christmas, countdown, Shop Electronics).

Tip: the login limit is 10 attempts per 15 minutes per network address — restart the backend if you hit it while testing.

---

## 7. Manual test plan

Tick each case. "Expected" is what should happen. Amounts assume a fresh seed (section 6).

### A. Code box and rules (customer `user@shop.com`, cart $154.35)

| ID | Steps | Expected |
|---|---|---|
| A1 | Cart page → type `holiday20` (lowercase) → Apply | Green tag "HOLIDAY20 $20.00 off −$20.00"; both summaries show "Discount (HOLIDAY20) −$20.00", total **$134.35**. |
| A2 | With HOLIDAY20 applied, apply your welcome code | Blue message "Your current code HOLIDAY20 already saves you more ($20.00 vs $15.44)"; HOLIDAY20 stays. |
| A3 | Apply `BUNDLE10` (2 items in the cart) | "HOLIDAY20 stays applied. Add 1 more item to use BUNDLE10 (minimum 3 items)." |
| A4 | Apply `SPRING15` | "SPRING15 is valid from ‹date›." |
| A5 | Apply another customer's welcome code (e.g. Alice's) | "Invalid discount code." |
| A6 | Apply `NOPE123` | "Invalid discount code." |
| A7 | Remove the Weight Bench from the cart | Tag turns **amber**: "Add $76.15 more to use HOLIDAY20 (minimum order $100.00)"; total $23.85. |
| A8 | Increase the gloves to 5 | Tag turns green again, total **$99.25**. |
| A9 | Click **Remove** on the tag | Code removed, total without discount. |
| A10 | Field shows "Enter or pick a code (2)" → click ▾ | List: HOLIDAY20 "Best value · Saves … on this cart", welcome code "Saves …". Picking one applies it at once. |
| A11 | Type `wel` in the field; then `ZZZ` | List filters to the welcome code; for `ZZZ` no list and no "No results". |
| A12 | Apply HOLIDAY20, then set the Weight Bench quantity to 2 (cart $284.85) and apply your welcome code | The welcome code (10 % = $28.49) now saves more and **replaces** HOLIDAY20: "WELCOME-… saves you $28.49, more than HOLIDAY20. We applied WELCOME-…". |

### B. Checkout and payment

| ID | Steps | Expected |
|---|---|---|
| B1 | With a code applied → Continue | Payment step shows "Total to pay" equal to the cart total. |
| B2 | Pay with `4000 0000 0000 0002` | "Your card was declined."; nothing charged. |
| B3 | Then pay with `4242 4242 4242 4242` | "Order placed successfully!" with the discount; order history shows the order. |
| B4 | Re-apply the same welcome code after B3 | "You have already used WELCOME-…". |
| B5 | Decline once (B2), **refresh the page**, check the cart | The code still shows as applied (not "already used"); paying works. |
| B6 | Customer on the payment step; admin pauses the promotion; customer clicks Pay Now | "Your total has changed: … is currently not available. Nothing was charged…"; "Total to pay" updates; second Pay charges the new total. |
| B7 | Fixed-amount code with a cart below the minimum → pay | Charged without the discount (the amber tag said it does not apply); the order has no discount. |
| B8 | Admin → Orders → open the order from B3 | "Discount HOLIDAY20 −$20.00" (no "(null% off)"). |
| B9 | Admin cancels a **paid** order that used a code | Order cancelled + refunded; the code stays "used" for the customer (not returned after payment — intended). |

### C. My Discounts (Profile → My Discounts)

| ID | Steps | Expected |
|---|---|---|
| C1 | Open the tab | Cards for the welcome code and HOLIDAY20 (value, description, conditions, expiry, Copy, Apply to cart). BUNDLE10 is **not** listed (not shown to all). |
| C2 | Copy | Toast "… copied"; code in the clipboard. |
| C3 | Apply to cart with an empty cart | "… is in your cart and will apply to the items you add."; card shows "In your cart" + "Go to cart". |
| C4 | After using a code (B3) | The code appears under **History** as "Used on ‹date›". |

### D. Guests

| ID | Steps | Expected |
|---|---|---|
| D1 | Private window → add a product → cart | Guest panel with Login / Register and a code box. |
| D2 | Type `bundle10` → Apply | Login dialog opens; message "We'll apply it right after you log in". |
| D3 | Log in as `bob@shop.com` | One toast: items merged + "BUNDLE10 applied: you save …". |
| D4 | Guest on the home page → banner "Apply to cart" → log in | "Log in or create an account to use HOLIDAY20…"; after login "HOLIDAY20 applied: you save $20.00". |

### E. Banner on the storefront

| ID | Steps | Expected |
|---|---|---|
| E1 | Home page | Hero: "$20 off orders of $100+ with HOLIDAY20", "Holiday sale — ends ‹date›", countdown "Ends in …", code, Apply to cart, Shop Electronics, × close. |
| E2 | Copy on the banner | Chip shows "Copied"; code in the clipboard. |
| E3 | Apply to cart (logged in, cart ≥ $100) | "HOLIDAY20 applied: you save $20.00." |
| E4 | Shop Electronics | Product list filtered by Electronics. |
| E5 | Cart / product / profile pages | Slim bar under the navigation with headline, code, countdown; no hero. |
| E6 | Close the bar, reload, go home | Banner stays closed everywhere. After an admin edits the banner it shows again. |
| E7 | Admin pauses the Holiday promotion → reload the storefront (allow up to 30 s) | Banner gone; page otherwise normal. Resume → banner back. |

### F. Admin — promotions

| ID | Steps | Expected |
|---|---|---|
| F1 | Admin → Promotions | 5 promotions, Welcome first ("Built-in"); chips with counts; search `bundle`; chip Scheduled → Spring sale. |
| F2 | New promotion → Create & publish on an empty form | Toast "Please check: …", form scrolls to the first error, cursor in the field. |
| F3 | Fixed amount $60, minimum $50 | "Must be higher than the amount off". Minimum $100 → "more than half" warning + margin warning. |
| F4 | Code `holiday20` → Create | Toast "The code HOLIDAY20 already exists." + "Already exists" under Code (scrolled into view). |
| F5 | Generate a code, amount $20, Create & publish | The promotion's page opens: Active, terms correct. |
| F6 | Type code "AB", switch to Personal codes, fill the rest, create | Saves (the hidden code field does not block). |
| F7 | Use the new code as a customer and pay; reopen the promotion page | KPIs: 1 paid order, revenue, $20.00 discount; recent orders list; chart. |
| F8 | Edit the used promotion | Banner "used 1 time"; code and type locked with an explanation; change the amount → toast warns that paid orders keep their discount. |
| F9 | Pause / Resume on the detail page | Status Paused (customers get "currently not available") / Active. |
| F10 | Row menu: Duplicate | Draft copy "Copy of …" with a code like `ORIGINAL-3F9A` opens. |
| F11 | Row menu on the copy: Delete | Confirm → row gone. A used promotion offers no Delete. |
| F12 | Archive Bundle deal | Moves to the "Archived" chip; customers get "expired". |
| F13 | Set "Total uses" to the number of uses so far | Status "Used up"; customers get "reached its usage limit". |

### G. Admin — personal codes and the Welcome offer

| ID | Steps | Expected |
|---|---|---|
| G1 | Open "We miss you (draft)" → Publish → Issue codes → pick carol + dave → Issue 2 codes | Result lists 2 `COMEBACK-…` codes; codes table shows both, "Available". |
| G2 | Issue to carol again | Skipped: "already has a usable code". |
| G3 | Log in as carol → My Discounts → Apply to cart (her seeded cart is $106.00) | Her COMEBACK code is listed and applies: 20 % = **$21.20** (her last order was months ago, so she counts as an inactive customer). |
| G3b | Issue a COMEBACK code to a customer registered today (no orders) and apply it as that customer | Refused: "… is not available for your account." (not an inactive customer — the group rule works). |
| G4 | Welcome offer → Edit | Shared/personal locked; no Archive button; banner says issued codes keep their terms. |
| G5 | Change the welcome offer to 15 % → save; register a new customer | Toast: issued codes keep their terms. New customer's code gives 15 %; older customers keep 10 %. |
| G6 | Pause the welcome offer → register a new customer | No welcome code; My Discounts empty. Resume afterwards. |

### H. Admin — banners

| ID | Steps | Expected |
|---|---|---|
| H1 | Admin → Banners | "Holiday sale banner" Live, with its storefront look, "(follows the promotion)", Christmas, button, countdown. |
| H2 | New banner → pick Bundle deal → headline via the buttons `{value}` " when you buy 3+ with " `{code}` | Preview: "10% off when you buy 3+ with BUNDLE10"; typing after a button click goes into the field. |
| H3 | Switch backgrounds; switch phone / desktop; home / slim bar | Preview updates; phone view stacks like a phone. |
| H4 | Subtext "Ends {endsAt}" (Bundle has no end) | Error under Subtext: "the linked promotion has no end date". Countdown on → "needs an end date". |
| H5 | Save | "Banner created. It is live…"; list: new banner Live, Holiday "Hidden — a newer banner is live", overlap warnings on both. Storefront shows the new one. |
| H6 | Disable the new banner (toggle) | Holiday banner is shown again. |
| H7 | Edit the Holiday banner headline "Last days: {value} with {code}" | Storefront: "Last days: $20 off with HOLIDAY20". |
| H8 | Edit the Holiday promotion to $25 off $120 | Banner text updates by itself ("$25 off orders of $120+ …"). |
| H9 | Delete a banner | Confirm → gone from the list and the storefront. |

### I. Security and robustness

| ID | Steps | Expected |
|---|---|---|
| I1 | Log in as admin, re-seed the database, reload the admin page | Logged out automatically (401), log in again works. (Before the fix: 403 or wrong account.) |
| I2 | As a customer, open `/admin/promotions` | Redirected; API returns 403. |
| I3 | Apply 21 wrong codes quickly | The 21st attempt: "Too many discount code attempts…". |
| I4 | Two tabs, same customer, same code: pay in both quickly | At most one order gets the discount. |

### J. Mobile (browser device mode ~390 px)

| ID | Steps | Expected |
|---|---|---|
| J1 | Home page | Hero stacked (code full width, buttons side by side), no sideways scrolling. |
| J2 | Product / cart page | Slim bar readable (countdown hidden at this width), no overflow. |
| J3 | Checkout code box, My Discounts | Readable, nothing cut off; code field hint "Enter or pick a code (N)" fits. |

---

## 8. Automated tests

| Suite | Where | Checks | What it covers |
|---|---|---|---|
| Unit (Vitest) | `BE/src/services/promotions/discountEngine.test.ts` — **in the repo**, `npm test` in `BE` | 50 | Rounding, caps, every rejection reason, boundaries, better-code-wins, messages, equality with the old calculation on 5,000 random carts. |
| Stage 3 checkout | session scratchpad `harness/stage3.js` | 151 | Fake Stripe + signed webhooks: races for the last use, declined cards, refunds, reconciliation, consistency. |
| Stage 5 admin API | scratchpad `harness/stage5.js` | 100 | Validation, edit rules, W1, personal codes, stats, margin check. |
| Stage 7 banners API | scratchpad `harness/stage7.js` | 42 | Selection rules, placeholders, preview, public fields. |
| Storefront browser | scratchpad `harness/e2e-ui.js` | 43 | Code box, picker, payment, My Discounts, guest flow, mobile. |
| Admin browser | scratchpad `harness/e2e-admin.js` | 50 | Promotions list/form/detail, locked fields, codes, row menu, analytics. |
| Banner browser | scratchpad `harness/e2e-banners.js` | 40 | Hero/slim, close, guest, mobile, admin preview, selection. |

All suites passed at the end of the session. **Only the unit tests are in the repository**; the other harnesses live in the session
scratchpad and will be lost unless they are moved into the repo (section 5.1, point 5).

---

## 9. Files added / changed

Backend — new: `models/promotion.model.ts`, `models/discountRedemption.model.ts`, `models/banner.model.ts`,
`services/promotions/{discountEngine,discountEngine.test,promotion.service,adminPromotions.service,codes,bootstrap}.ts`,
`services/cartView.service.ts`, `services/banners.service.ts`, `controllers/storefront/discounts.controller.ts`,
`controllers/admin/admin-promotions.controller.ts`, `controllers/admin/admin-banners.controller.ts`, routes for discounts / banners /
admin promotions / admin banners, `validation/promotion.schemas.ts`, `validation/banner.schemas.ts`, `utils/sqlDate.ts`,
`scripts/promo-backfill.ts`.
Backend — changed: `app.ts`, `config/schemaSync.ts`, `models/discountCode.model.ts`, `models/index.ts`, `seed.ts`,
`controllers/storefront/cart.controller.ts`, `controllers/storefront/order.controller.ts`, `controllers/shared/auth.controller.ts`,
`controllers/admin/admin-analytics.controller.ts`, `services/cartTotals.service.ts`, `services/orders.service.ts`,
`services/email.service.ts`, `services/token.service.ts`, `errors/AppError.ts`, `middlewares/{errorHandler,rateLimit.middleware,validate.middleware}.ts`,
`validation/cart.schemas.ts`, routes index files, `package.json` (Vitest, `npm test`, `promo:backfill`), `tsconfig.json`.

Frontend — new: `storefront/discount-box/*`, `storefront/my-discounts/*`, `storefront/promo-banner/*`,
`storefront/services/banner.service.ts`, `storefront/models/banner.models.ts`, `shared/utils/discount.utils.ts`,
`shared/constants/banner-backgrounds.ts`, `admin/promotions/*` (list, form, detail, format), `admin/banners/*` (list, form),
`admin/models/admin-{promotions,banners}.models.ts`, `admin/services/admin-{promotions,banners}.service.ts`.
Frontend — changed: cart, cart-table, process-order, profile, home-page, layout, login, cart service/models, auth interceptor,
admin routes, admin layout (menu), admin orders drawer.

Documents: `PROMOTIONS-PLAN.md` (plan + progress log), `PROMOTIONS-FEATURE.md` (this file).
