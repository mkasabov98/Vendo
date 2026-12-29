# Vendo — Product Variants, Part 1 (session 1): core variants

Products get options (Size, Color, …) and sellable **variants** (one per combination, each with its own
stock, price, SKU and image). Part 1 builds the data model and moves cart, checkout, fulfilment,
storefront and the admin product form onto variants. Part 2 (`PRODUCT-VARIANTS-PLAN-PART2.md`) adds
category option templates, storefront filters, size guides and the per-variant dashboard.

> **Status:** Phases 1–7 done; Phase 8 verification done except a real Stripe payment (see Phase 8). Updated at the end of session 1 (see "Session 1 outcome" at the bottom).

---

## Decisions (agreed before planning)

| Topic | Decision |
|---|---|
| Model | Products → Options (+ Values) → Variants. Cart and order lines point to `variantId` **and** keep `productId` (the existing analytics, dashboard, category and review queries group by it). |
| Simple products | Every product has ≥ 1 variant. A product without options has one **default** variant (no option values); the storefront shows no pickers. One code path everywhere. |
| Old data | No migration. `seed.ts` is rewritten for the new model; every database (local, Railway demo) is **reseeded**. Guest carts from before the change are dropped. |
| Price | Per-variant price: a variant has optional `supplyPrice` / `margin` that fall back to the product's values. Cards show "From $X" when prices differ. |
| Templates | (Part 2) Copied from the category into the product, with consistent (normalised) names so storefront filters can match. Part 1 already enforces the normalisation rules. |
| Images | Per colour value (`ProductOptionValues.imageUrl`), optional override per variant, fallback to the product image. |
| Swatches | `swatchHex` per value; option `displayType` = `buttons` \| `swatch` \| `dropdown`. |
| Limits | Max 3 options per product, max 100 variants per product, max 30 values per option. |
| Deleting | A variant that was ever in an order is **archived**, never deleted. Re-adding the same combination un-archives it (same id). |
| Modifiers (engraving, gift wrap) | Not built. **Designed for**: the cart API addresses lines by their own `lineId`, not by product/variant, so a later `(variant + modifiers)` line key is a local change. |

### Defaults chosen in this plan (change if wrong)
- A variant with stock 0 stays **active** and is shown as "Sold out" (greyed out in the picker). The
  **product** is auto-deactivated when its total stock reaches 0, as today.
- A product can be set active only if at least one active variant has stock > 0 (same rule as today's
  "stock 0 forces inactive", now enforced on the server too).
- Option names are unique per product, values unique per option, both compared case-insensitively after
  trimming and collapsing spaces. The stored text keeps the admin's casing.

---

## Schema

All new tables use `INTEGER.UNSIGNED` ids and explicit named indexes (see the note in
`category.model.ts` about column-level `unique: true`).

```
Products                (existing; meaning of some columns changes)
  supplyPrice, margin     → product DEFAULTS inherited by variants
  finalPrice              → aggregate: lowest price of active, non-archived variants ("From $X")
  + maxPrice DECIMAL(10,2)→ aggregate: highest such price (card shows "From" when > finalPrice)
  stock                   → aggregate: sum of stock of active, non-archived variants
  + hasOptions BOOLEAN    → aggregate: product has ≥ 1 option (card shows "Choose options")

ProductOptions
  id, productId FK CASCADE, name VARCHAR(50), displayType ENUM('buttons','swatch','dropdown'),
  position TINYINT
  UNIQUE idx_option_product_name (productId, name)

ProductOptionValues
  id, optionId FK CASCADE, value VARCHAR(50), position SMALLINT,
  swatchHex CHAR(7) NULL, imageUrl TEXT NULL, archivedAt DATETIME NULL
  UNIQUE idx_value_option_value (optionId, value)

ProductVariants
  id, productId FK RESTRICT, sku VARCHAR(64) NULL,
  supplyPrice DECIMAL(10,2) NULL, margin DECIMAL(5,2) NULL,   -- NULL = inherit from product
  finalPrice DECIMAL(10,2) NOT NULL,                            -- always stored (computed on save)
  stock INT UNSIGNED NOT NULL DEFAULT 0,
  imageUrl TEXT NULL, isActive BOOLEAN NOT NULL DEFAULT true, isDefault BOOLEAN NOT NULL,
  optionKey VARCHAR(100) NOT NULL,   -- sorted option-value ids joined by "-", "" for the default variant
  position SMALLINT, archivedAt DATETIME NULL
  UNIQUE idx_variant_product_key (productId, optionKey)
  UNIQUE idx_variant_sku (sku)       -- MySQL allows many NULLs
  INDEX  idx_variant_product_active (productId, isActive, archivedAt)

ProductVariantValues
  variantId FK CASCADE, optionValueId FK RESTRICT, PRIMARY KEY (variantId, optionValueId)
  INDEX idx_pvv_value (optionValueId)   -- needed by Part 2 filters

CartProducts
  + variantId NOT NULL FK RESTRICT
  unique index (cartId, productId) → UNIQUE idx_cart_variant (cartId, variantId)
  (Modifiers later: the unique key becomes (cartId, variantId, modifiersHash).)

OrderProducts  (snapshots: history must not change when the catalogue does)
  + variantId NOT NULL FK RESTRICT
  + productName VARCHAR(255), variantLabel VARCHAR(255) NULL ("Red / M", NULL for default),
  + sku VARCHAR(64) NULL, imageUrl TEXT NULL, supplyPriceAtPurchase DECIMAL(10,2)
```

Why `optionKey`: a join table cannot stop two "Red / M" variants; the sorted value-id string with a
unique index can. Computed by one function (`variantOptionKey(valueIds)`), never by hand.

Why keep `Products.finalPrice` / `stock` as aggregates: the listing, price sort, admin filters/sort,
dashboard low-stock, category stats and promotions read them; keeping them means those queries keep
working. The risk is drift, so **only one service writes them** (`recomputeProductAggregates`).

### The product/variant price hooks
`product.model.ts` computes `finalPrice` from `supplyPrice`/`margin` in hooks. That is replaced:
- Product hooks removed (its `finalPrice` is now an aggregate).
- Variant `finalPrice = round2(effSupply × (1 + effMargin / 100))` computed in the catalogue service on
  every save, where `eff* = variant.* ?? product.*`. Changing a product default recomputes every
  inheriting variant in the same transaction.
- No hooks: prices are only written by the catalogue service (avoids the "static update skips hooks" trap).

---

## Invariants and rules (enforced in code, tested)

1. Every product has ≥ 1 non-archived variant. Exactly one variant per product has `isDefault`; for a
   product with options the "default" is just the first variant (used for seed / fallbacks only).
2. A product with options: every non-archived variant has exactly one value of **each** option.
   A product without options: exactly one non-archived variant with `optionKey = ""`.
3. Only `services/catalog/` writes variant stock/price and product aggregates.
4. **Lock order** (prevents deadlocks between checkout and admin edits): `Products` rows in id order,
   then `ProductVariants` rows in id order. Fulfilment, restock and admin save all follow it.
5. A cart line is buyable when product, category and variant are active, the variant is not archived
   and `quantity ≤ variant.stock`.

---

## Phase 1 — Backend data layer ✅

- [x] Models: `productOption.model.ts`, `productOptionValue.model.ts`, `productVariant.model.ts`,
      `productVariantValue.model.ts`; `product.model.ts` gets `maxPrice`, `hasOptions`. Associations in
      `models/index.ts`, same options on both sides (variant values are a plain junction model with
      `hasMany`/`belongsTo`, not `belongsToMany`, so the value side can be RESTRICT).
- [x] `services/catalog/pricing.ts` (pure): `computeFinalPrice` (integer maths, half-up),
      `effectivePrice`, `variantOptionKey`, `variantLabel`, `normaliseName` / `nameKey` / `sameName`,
      `resolveVariantImage`, `CATALOG_LIMITS`.
- [x] `services/catalog/aggregates.ts`: `recomputeProductAggregates(productIds, t)`, one `UPDATE … JOIN`.
- [x] `services/catalog/stock.ts`: `sumByVariant`, `lockForStock`, `takeStock`, `returnStock`.
- [x] `services/catalog/productView.ts`: `loadVariantDetails(variantIds)` (cart/checkout/order lines) and
      `loadProductOptions(product, { admin })` (product page / admin form).
- [x] Unit tests: `pricing.test.ts`, `stock.test.ts` (18 tests). Full suite 391/391, `tsc` clean.
- [x] Checked against a real database (MariaDB 10.11, throwaway instance, script kept outside the repo):
      aggregates, RESTRICT on used values, unique combination / SKU / option name, loaders, take/return
      stock incl. "2 + 2 > 3" and product deactivation at 0, archived variants excluded, and two boot
      syncs (`syncSchema`) without duplicated indexes.

**Deviations (moved, so the app keeps working between phases):**
- `variantId` + snapshot columns on `CartProducts` / `OrderProducts` → **Phase 4** (the current cart and
  checkout code creates lines without a variant).
- Removing the product price hooks → **Phase 5** (the current admin update relies on them). Until then a
  product save recomputes `Products.finalPrice` from its own supply price / margin; harmless while no
  variant prices differ.

**Found:** the validation allows `supplyPrice` 99,999,999.99 with margin 999.99 %, which overflows
`finalPrice DECIMAL(10,2)` (also true before variants). Phase 5 validation must reject a final price
above 99,999,999.99 (product default and each variant).

## Phase 2 — Seed ✅

`seed.ts` drops and recreates all tables (`sync({ force: true })`), so no migration is needed.
The variant setup lives in **`src/seed-variants.ts`** (`seedVariants(products)`), called by `seed.ts`
right after the products; specs are keyed by product name and the script fails if a name is missing.
- [x] 211 products → **29 with options, 461 variants**, every variant with a SKU (`P011-BLC-XXL`):
  - Clothing (15): Color (`swatch`, hex per colour) × Size; trousers use waist sizes 30–36; a few
    combinations skipped; **XXL surcharge** on the sweatshirt (+$2 supply), rain jacket and puffer (+$3).
  - Footwear (10): Size only (EU, women's 36–41 for two, "36-37"… for flip flops).
  - Color only: headphones, laptop backpack, aviator sunglasses. Dropdown: bike helmet Size S/M/L.
  - The other 182 products: one default variant with the product's stock and price.
  - Stock spread deterministically (middle sizes more); ~11.5 % of combinations sold out, never the
    first one, so no product is sold out.
- [x] `recomputeProductAggregates` for all products at the end of `seedVariants`.
- [x] Checked on the throwaway DB: one default variant per product; aggregates (stock, min/max price,
      hasOptions) match the variants; every variant has one value of each option; simple products keep
      exactly their old price; the backend boots on the reseeded DB (boot sync OK) and listing, product
      page, login and cart work unchanged.
- [ ] **Moved to Phase 4:** helper `line(product, quantity, pick?)` for every `OrderProduct.bulkCreate`
      (~2860, ~3453, ~3923 analytics rows) and `CartProduct.bulkCreate` (~3933) to fill `variantId` and the
      snapshot columns — those columns are added in Phase 4. Order `priceAtPurchase` must then come from the
      chosen variant.

**Not done / deviation:** no per-colour images in the seed. The environment has no internet access to
verify image URLs, so colours only have swatches and fall back to the product image. Real photos can be
added in the admin form (Phase 7) or later in the seed.

## Phase 3 — Backend storefront reads ✅

- [x] `GET /app/products` (listing): `maxPrice`, `hasOptions` added. Price sort uses `finalPrice` (= from-price).
- [x] `GET /app/products/:productId` adds `options` and `variants` (via `loadProductOptions`):
  ```jsonc
  "options": [{ "id": 1, "name": "Color", "displayType": "swatch", "position": 0,
                "values": [{ "id": 20, "value": "Red", "swatchHex": "#c0392b", "imageUrl": null, "position": 0 }] }],
  "variants": [{ "id": 102, "sku": "TSH-RED-M", "price": 19.99, "stock": 8, "imageUrl": "…",  // resolved image
                 "label": "Red / M", "optionValueIds": [10, 20], "isActive": true, "isDefault": false }]
  ```
  Only active, non-archived variants and non-archived values. A product without options returns
  `options: []` and its one default variant (`label: null`, `optionValueIds: []`).
- [x] New `GET /app/products/variants?ids=…` (guest cart preview, max 500 ids): cart-line shaped rows
  `{ lineId: null, variantId, productId, name, variantLabel, options, sku, price, stock, imageUrl, category,
  starReview, isActive }` in the order asked, unknown ids left out. `isActive` = product, category and
  variant active and not archived.
- [x] `validation/query.schemas.ts`: `variantsQuery`.
- [x] Tests in `app.test.ts` (bad ids → 400, shapes of both endpoints, storefront filter on active
      variants, supply price never in the public response). Suite 399/399. Checked on the seeded DB.

**Deviation:** `GET /app/products/specificProducts` is **kept** until Phase 6 (the current frontend's guest
cart uses it); remove it, its query schema and its tests in `app.test.ts` there.

**Found / rule for Phase 4:** `loadVariantDetails` returns the effective `supplyPrice` (needed for the
`supplyPriceAtPurchase` snapshot). It must never reach customers: responses use `toPublicVariant()`.
The logged-in cart view (Phase 4) must use it as well.

## Phase 4 — Backend cart, checkout, fulfilment, orders ✅

Cart item shape (GET /app/cart; the guest preview has the same fields with `lineId: null` and no quantity):
```jsonc
{ "lineId": 5, "quantity": 2,
  "productId": 7, "variantId": 102, "name": "Basic T-shirt", "variantLabel": "Red / M",
  "options": [{ "name": "Color", "value": "Red" }, { "name": "Size", "value": "M" }],
  "sku": "TSH-RED-M", "price": 19.99, "imageUrl": "…", "stock": 8, "isActive": true,
  "category": "Clothing", "starReview": "4.50" }
```

| Route | Body | Notes |
|---|---|---|
| `POST /app/cart/lines` | `{ variantId, quantity }` | Adds to the variant's line (creates it). Stock-checked; two simultaneous adds of a new variant end up in one line (unique key + one retry). |
| `PATCH /app/cart/lines/:lineId` | `{ quantity }` | 0 removes. Raising needs an available variant and stock; lowering is always allowed. |
| `DELETE /app/cart/lines/:lineId` | — | Another customer's line is a 404. |
| `POST /app/cart/merge` | `[{ variantId, quantity }]` (≤ 500) | Guest cart merge; report `{ message, merged, adjusted, skipped }` by `variantId`, reasons `not_found` / `unavailable` / `out_of_stock`. |
| `POST /app/cart/reorder/:orderId` | — | Own orders only (404 otherwise); same report as merge; archived variants → `unavailable`. |

- [x] `cartProduct.model.ts`: `variantId` (FK RESTRICT), unique `idx_cart_variant (cartId, variantId)`.
      `orderProduct.model.ts`: `variantId` (FK RESTRICT) + snapshots `productName`, `variantLabel`, `sku`,
      `imageUrl`, `supplyPriceAtPurchase`. Associations `as: "Variant"`.
- [x] `services/cartLines.service.ts`: `addLine`, `setLineQuantity`, `removeLine`, `addVariantsToCart`,
      `addReportMessage`. `cart.controller.ts`, `cart.routes.ts`, `cart.schemas.ts`.
- [x] `cartView.service.ts`: lines from `loadVariantDetails` + `toPublicVariant` (no supply price).
- [x] `createPaymentIntent`: availability/stock per variant, variant prices, order lines with snapshots.
- [x] `orders.service.ts`: `fulfilOrder` → `takeStock` (shortage → cancel + refund, nothing taken);
      cancel of a paid order → `returnStock`.
- [x] `getUserOrders` (`/app/order`), admin order detail, confirmation e-mail: read the **snapshots**
      (`variantLabel`, `sku`, `variantId` added to the responses). E-mail item names/labels are now HTML-escaped.
- [x] Profit in dashboard (2), analytics (4) and category stats (2) = `priceAtPurchase - supplyPriceAtPurchase`.
- [x] `marginImpact` (promotion warning): per variant (price and cost), worst variant per product.
- [x] Seed: `variantPicker()` in `seed-variants.ts`; every `OrderProduct` / `CartProduct` bulk create goes
      through `lines.orderLines(...)` / `lines.cartLines(...)` (order lines: a variant at the line's price,
      rotating through sizes/colours; cart lines: an in-stock variant).
- [x] Tests: `money.test.ts` stubs moved to variants (+ asserts: order line snapshot, stock taken from /
      returned to the variant); `app.test.ts` 11 bad-input cases for the new routes. Suite 410/410.
- [x] Real DB (scratch script, 26 checks): two variants → two lines, stock limits, concurrent add, ownership,
      inactive variant lines, merge report, fulfil → variant stock and product aggregate, cart cleared, admin
      cancel returns stock, "last unit twice" → cancelled with nothing taken, whole stock bought → product
      inactive / variant active, reorder of an archived variant, RESTRICT on ordered variants. Over HTTP:
      every new route, legacy routes, `/app/order`, admin order detail, dashboard / analytics / category
      analytics (profit SQL). Seed: 418 order lines on the right variants and prices, order totals unchanged.

**Deviation:** the pre-variants cart routes are **kept as adapters** until Phase 6 so the current frontend
keeps working: `PATCH /cart/updateProduct`, `PATCH /cart/updateCart`, `DELETE /cart/deleteProduct/:productId`
use the product's default variant and refuse products with options ("Please choose the options of this
product on its page"). Remove them (controller section "Pre-variants routes", schemas, routes) in Phase 6.

**Noticed (pre-existing, not changed):** product ids in the seed are not stable between runs
(`Product.bulkCreate` with `individualHooks`), so ids like "product 10" differ per seed. Tests and checks
must look products up by name.

## Phase 5 — Backend admin product API ✅

One document per save, in one transaction (`services/catalog/saveProduct.ts`):
```jsonc
// POST /app/admin/products/create, PATCH /app/admin/products/update/:productId
{ "name": "…", "description": "…", "productCategoryId": 2, "supplyPrice": 9, "margin": 120,
  "imageUrl": "…", "isActive": true,
  "options": [{ "id": 1, "name": "Color", "displayType": "swatch",
                "values": [{ "id": 20, "value": "Red", "swatchHex": "#c0392b", "imageUrl": null },
                           { "value": "Green", "swatchHex": "#27ae60" }] }],          // no id = new
  "variants": [{ "id": 102, "values": { "Color": "Red", "Size": "M" }, "sku": "TSH-RED-M",
                 "supplyPrice": null, "margin": null, "stock": 8, "stockBefore": 8,
                 "imageUrl": null, "isActive": true }] }
```
Responses (create 201, update 200, new `GET /app/admin/products/:productId`): the product fields +
`ProductCategory` + `options` + `variants` (admin view: inactive variants included, with `supplyPrice`,
`margin`, `ownImageUrl`; archived ones left out).

- [x] **Matching** (update): options by `id`, else by name (case-insensitive, archived ones come back);
      values the same within their option (`id` allows renaming: "Blue" → "Navy" keeps the id); variants by
      **combination** (an archived one comes back with its id). A variant `id` whose combination differs → 400.
- [x] **Removal**: variant not in the list → archived if ordered (SKU cleared so it can be reused, not default),
      else deleted with its cart lines. Value / **option** not in the list → archived if a variant still uses
      it, else deleted. New column **`ProductOptions.archivedAt`** (archived options are hidden everywhere and
      do not count for `hasOptions`).
- [x] **SKUs**: this product's SKUs are freed at the start of a save, so variants can swap / take over SKUs;
      a SKU of another product → 409 `SKU_TAKEN` naming it (unique index race → same 409, `mapSaveError`).
- [x] **Lost update guard**: `stockBefore` ≠ current stock and the admin changed the stock → 409
      `STOCK_CHANGED` `{ variants: [{ id, values, stockBefore, stock }] }`, nothing saved. Stock left as loaded
      (`stock == stockBefore`) keeps the live value.
- [x] **Prices**: product price hooks removed (`product.model.ts`); variant `finalPrice` computed on every
      save (product default change re-prices inheriting variants); any final price > 99,999,999.99 → 400.
- [x] **Active rule** (server): `isActive: true` with total stock 0 → 400; a save that leaves stock 0 makes
      the product inactive. Category rules unchanged.
- [x] **Pre-variants form still works** (no `options`/`variants`): product fields; `stock` = the only variant
      of a product without options; for a product with options a different `stock` → 400 ("stock is set per
      variant"), the same value is accepted. Create without variants makes one default variant.
- [x] Validation (`validation/product.schemas.ts`, `catalogProblems()`): options + variants together, no
      product `stock` with them, limits (3 / 30 / 100), unique names/values/combinations/SKUs
      (case-insensitive), one value of each option per variant, `#RRGGBB`, SKU format.
- [x] Admin list: `maxPrice`, `hasOptions`, `variantCount`. Bulk stock: products without options only,
      `{ updated, skipped: [{ id, reason: "has_options" }] }` (also fixes bulk stock bypassing the aggregates).
      `cart-count` → `{ cartCount, byVariant: { [variantId]: n } }`.
- [x] Tests: `product.schemas.test.ts` (10), `app.test.ts` admin bad input (7). Suite 427/427.
      Real DB (scratch script, 29 checks): create, archive vs delete, SKU takeover, rename by id, re-pricing,
      snapshot of old orders unchanged, un-archive, 409 with rollback, live stock kept, removing a whole option,
      back to no options, legacy form + create, errors (SKU, price overflow, activation without stock, foreign
      option id, 404). Over HTTP: admin GET, the current form's exact payload, legacy create, SKU 409, bad
      document 400, bulk stock report, cart counts, list fields; no errors logged.

**For Phase 7 (admin form):** load with `GET /app/admin/products/:id`; send `stockBefore` for every existing
variant; send variants without `id` when their combination is new (matching is by combination); handle 409
`STOCK_CHANGED` (show current stock, confirm, resend with the new `stockBefore`) and 409 `SKU_TAKEN`.

## Phase 6 — Frontend storefront ✅

- [x] Models: `products.models.ts` (`options`, `variants`, `maxPrice`, `hasOptions`, `defaultVariantId`),
      `cart.models.ts` (cart line = variant, `lineId`, `variantLabel`, `options`, `sku`; `guestCartLine`;
      merge/re-order report by `variantId`), `order.models.ts` (`variantId`, `variantLabel`, `sku`).
- [x] `shared/utils/variant-selection.ts` (pure) + spec: `findVariant`, `valueState`
      (`available` / `soldOut` / `unavailable`), `choose` (unselects values that cannot be combined with the new
      one), `initialSelection` (URL `?variant=`, else single-value options), `firstMissingOption`, `imageOfSelection`.
- [x] `product-page`: picker per option — buttons, colour swatches (ring when selected, diagonal line when sold
      out, tooltip) or a `p-select` dropdown (sold-out values labelled, unavailable ones disabled). Price "From $X"
      until a variant is chosen, then the variant's price; stock badge/tag, SKU and image follow the choice (colour
      image as soon as the colour is chosen); button "Select color" / "Select size" / "Sold out" / "Add to Cart";
      quantity max = variant stock; `?variant=` kept in the URL (`replaceUrl`), reload / shared link reopens it.
      Products without options look as before.
- [x] `product-card`: "From" when `maxPrice > finalPrice`; products with options get a "Choose options" button
      (opens the page), others add `defaultVariantId`. **Backend:** listing returns `defaultVariantId`.
- [x] `cart.service.ts`: guest cart `vendo.guestCart.v2` = `[{ variantId, quantity }]` (invalid entries ignored;
      the old `localCart` key is removed on start); `addLine` / `updateLine` / `reorder` / `mergeGuestCart`
      (`POST /cart/merge`); `products.service.getVariantsForCart`.
- [x] `cart-table`: lines keyed by `lineId` (guest: `variantId`); variant label under the name; line opens the
      product on its variant; confirm texts name the variant; guest lines whose variant no longer exists are
      dropped from the browser's cart. Unit prices formatted with 2 decimals (the variant price is a number now;
      it printed "$39.6 each").
- [x] `profile`: order lines show the variant and open the product on it; Re-order = `POST /cart/reorder/:orderId`,
      toast with the backend's report, badge from the reloaded cart. `cart.component`: `clearGuestCart()`.
- [x] **Backend cleanup:** removed `GET /products/specificProducts` (+ schema, 4 tests) and the legacy cart routes
      `updateProduct`, `updateCart`, `deleteProduct/:productId` (+ schemas, controller section).
- [x] Checks: `ng build` OK; FE tests 28/28 (6 new); BE 423/423. **Browser run (Playwright, seeded DB,
      28 checks):** old guest cart dropped; cards ("From", "Choose options", add simple product as guest);
      product page (prompts, From, swatches, URL, XXL surcharge, SKU, price on size change, reload keeps the
      choice, sold-out value crossed out); dropdown option (helmet); guest cart (3 lines, labels, +1 on one
      variant, formatted unit price); login → merge → cart with labels, +1 on a line, line opens its variant;
      profile re-order report; Carol's order history shows variants; no JavaScript errors. Screenshots reviewed.

**Not checked here:** Stripe payment in the browser (no internet in this environment; checkout is covered by the
backend tests and the Phase 4 checks); product images (Unsplash is not reachable here).

## Phase 7 — Frontend admin ✅

- [x] `admin-products.models.ts` / service: `AdminProductDocument` (options, variants), `ProductSavePayload`,
      `StockChangedConflict`, `BulkUpdateResult`; `getProduct(id)`, typed cart counts (`byVariant`).
- [x] **`variant-editor/catalog-editor.ts`** (pure, spec with 12 tests): the options and the variant grid while
      editing. Every value has a local uid; rows are keyed by uids, so **renaming a value keeps the row's data**.
      `fromProduct` (edit / copy: copy drops ids, SKUs, stock history), `regenerate` (combinations; an option
      without values does not wipe the grid), bulk actions (select all / all with a value; set / add stock, set
      supply price or margin, back to the product's price, activate / deactivate), `generateSkus` (unique,
      only empty ones), `problems()` (client-side version of the backend rules), `payloadOptions/Variants`,
      `rowsSetToZero`, `applyCurrentStock` (after 409). Display type suggestion for new options: colour names →
      swatches, > 8 values or values longer than 8 characters → dropdown, else buttons (until the admin picks one).
      Common colour names get a starting swatch colour.
- [x] **`variant-editor` component**: option cards (name, display type, value chips with colour picker for
      swatches, image per value for swatches, "Add values: S, M, L ↵"), "Add option" (max 3), bulk bar,
      grid (select, Sell tick, variant, SKU, stock, supply, margin — empty = the product's, shown as placeholder —,
      price preview, active, own image), sticky header, max height with scroll, "new" tag.
- [x] **`product-form`**: loads `GET /admin/products/:id` (loading state); "This product has options" switch;
      without options: Stock + SKU fields (the default variant; `stockBefore` sent); labels "Default supply price /
      margin / final price" with options; drawer 980 px with options; problems list disables Save; final price above
      the maximum is shown and blocks Save; warning when all combinations are new (variants will be replaced);
      stock-0 warning counts carts per variant; **409 STOCK_CHANGED dialog** (table loaded / now; "Use the current
      stock" or "Keep my values", then saves again); 409 SKU_TAKEN / 400 show the backend's message. "Active"
      locked while there is no stock or the category is inactive, and switched back on when the lock had switched
      it off (a new product is active once stock is entered). Image URL field moved above the options.
- [x] `products` list: "N variants" tag, "from" price; bulk stock dialog says how many selected products have
      options (skipped) and the toast reports `skipped`.
- [x] `orders` detail: variant label and SKU per line; `@for` tracked by `$index` (**bug**: it was tracked by
      `productId`, duplicated when an order has two variants of one product).
- [x] **Backend bug found by the browser run and fixed** (`saveProduct.ts`): saving a product again with the same
      SKU cleared the SKU (the bulk "free the SKUs" UPDATE is not known to the loaded instance, so an unchanged
      SKU was not written). Now always written; regression check added to the Phase 5 DB script.
- [x] Checks: `ng build` OK, FE 40/40, BE 423/423. **Admin browser run (23 checks)** on the app: list tag, edit
      loads 2 options / 24 rows, "select all with XXL" + set stock + manual edit saved, aggregate matches, 409 dialog
      and "Use the current stock", create with Size × Color (auto swatches, red swatch, no image buttons on sizes,
      untick a combination, own supply price, generated SKUs, active), simple product stock + SKU, order detail
      variant + SKU, no JavaScript errors. Screenshots reviewed.

## Phase 8 — Verification ✅ (except a real payment)

- [x] BE `npm test` 423/423, `tsc` clean, no new lint errors; FE `ng build` OK, `ng test` 40/40.
- [x] Reseeded (throwaway MariaDB 10.11) and checked in the browser (Playwright) and against the DB:
  1. Product without options: unchanged behaviour (card add, page, cart). ✅
  2. T-shirt: colour → image/price follow, sold-out crossed out, two variants → two lines. ✅
  3. Guest cart with two variants → login → merge report; old `localCart` key gone. ✅
  4. Checkout → order history, admin order detail and e-mail show labels: order lines, history and admin detail
     checked; checkout/fulfilment via the services (Phase 4 DB script) and `money.test.ts`. ⚠️ **A real Stripe
     payment in the browser was not run** (no internet here): do it once with a Stripe test card after deploy.
  5. Last unit of a variant → sold out, product stays active; whole stock → product inactive. ✅ (Phase 4 script)
  6. Admin cancels a paid order → variant stock returned. ✅ (Phase 4 script)
  7. Admin: Size × Color product, untick, bulk stock, price override, archived value keeps old order label. ✅
  8. Stock changed during an edit → 409 `STOCK_CHANGED`. ✅ (browser and DB script)
- [ ] **Deploy note:** reseed every database (`npm run seed`; Railway: `SEED_CONFIRM=<DB_NAME> npm run seed`) and
      deploy FE + BE together. A backend started on an old database fails (new NOT NULL columns).

## Session 1 outcome

**Done:** Phases 1–8 (all of Part 1) on branch `product-variants` (from `BYO-project`, which was fast-forwarded
to `error-logging` first). Not committed by the assistant; the user commits.

### Result in one paragraph
Every product has variants (a product without options has one hidden default variant). Options, values and
variants are editable in the admin form (options editor + variant grid with bulk actions, SKUs, per-variant
price / stock / image). The storefront shows pickers (buttons, colour swatches, dropdown) with sold-out and
unavailable states, "From $X" prices and the choice in the URL. Cart lines, checkout, fulfilment, cancellation,
order history, admin order detail, the confirmation e-mail and profit all work per variant, with snapshots on
the order lines. 211 demo products, 29 with options, 461 variants.

### Numbers
- BE tests 373 → **423** (catalog pricing/stock, product document validation, cart/admin bad input, payment stubs
  on variants); FE tests 16 → **40** (variant selection, catalog editor). `tsc` clean, no new lint errors.
- Scratch checks (kept outside the repo): DB scripts for Phases 1 (30 checks), 4 (26), 5 (30) on MariaDB 10.11;
  Playwright browser runs: storefront (28 checks), admin (23 checks).

### Deviations from the plan (all recorded in the phases above)
| Planned | What happened | Why |
|---|---|---|
| `variantId` on cart/order lines in Phase 1 | Phase 4 | the app kept working between phases |
| Remove price hooks in Phase 1 | Phase 5 | same |
| Seed order/cart lines in Phase 2 | Phase 4 (`variantPicker()`) | the columns came in Phase 4 |
| Remove `specificProducts` in Phase 3 | Phase 6, with the legacy cart routes (adapters existed in Phases 4–5) | the old frontend used them |
| Per-colour images in the seed | **not done** | no internet to verify image URLs; the user will provide URLs in another session |
| — | `ProductOptions.archivedAt` added (Phase 5) | removing a whole option whose values old variants still use |
| — | archived variants lose their SKU | a SKU can be reused after its variant is removed |
| — | listing returns `defaultVariantId` (Phase 6) | product cards add products without options directly |
| — | display-type suggestion + colour-name swatches in the admin editor (Phase 7) | usability, found while testing |

### Bugs found and fixed on the way
- Pre-existing: supply price × margin could exceed `DECIMAL(10,2)` → now rejected (backend and form).
- Pre-existing: profit used the product's *current* supply price → `OrderProducts.supplyPriceAtPurchase`.
- Pre-existing: confirmation e-mail put product names into HTML unescaped → escaped (names and variant labels).
- Pre-existing: bulk stock wrote `Products.stock` directly → only products without options, via their variant.
- New, caught by tests/screens: supply price leaked to customers in the guest cart preview (`toPublicVariant`);
  "$39.6 each" (number formatting); choosing a colour/size scrolled the page to the top (router navigation →
  `Location.replaceState`) and shifted the layout (SKU line reserved; PrimeFlex `.hidden` is `display: none`);
  saving the same SKU twice cleared it (`saveProduct.ts`); admin order items tracked by `productId` (duplicates);
  a new product stayed inactive after entering stock; validation messages cascading after duplicate option names.

### Open after session 1
1. **Commit** (user) — suggested message provided in the chat.
2. **Deploy:** reseed every database (Railway: `SEED_CONFIRM=<DB_NAME> npm run seed`), deploy FE + BE together,
   then one real Stripe test payment in the browser (not possible here: no internet).
3. **Seed:** per-colour image URLs (user provides); decide whether the bike helmet keeps the `dropdown` demo or
   uses buttons (3 values).
4. Known, unchanged: seed product ids differ per run (`Product.bulkCreate` with `individualHooks`) — look products up
   by name. There is no `BE/.env` in this workspace; the session ran the backend with a scratch env file.

### Update after session 2
- Item 1: session 1's work is committed (`8b53ec0` on `BYO-branch`). Item 3: the helmet **keeps the dropdown** (user's
  decision); per-colour photos are still open. Item 2 (deploy + Stripe payment) is still open — see Part 2's
  "Open after session 2" and the README's deploy notes.

### What changes for Part 2
See **"Changes from session 1"** at the top of `PRODUCT-VARIANTS-PLAN-PART2.md`.
