# Vendo — Product Variants, Part 2 (session 2): templates, filters, size guides, per-variant stock views

Builds on Part 1 (`PRODUCT-VARIANTS-PLAN-PART1.md`: options, values, variants, cart/checkout/admin form
on variants). Read the **"Session 1 outcome"** section of Part 1 and **"Changes from session 1"** below
before starting: they record what was actually built and anything that moves into this part.

> **Status:** not started. Part 1 is complete (see its "Session 1 outcome").

---

## Changes from session 1

Part 1 was built as planned (Phases 1–8). What Part 2 must know:

### What exists now and is reused here
| Need in Part 2 | Already there (Part 1) |
|---|---|
| Name rules | `BE/src/services/catalog/pricing.ts`: `normaliseName`, `nameKey`, `sameName` (trim, collapse spaces, case-insensitive). Option names / values are already unique per product / option by these rules (backend `catalogProblems()` + FE `CatalogEditor.problems()`). |
| Where to apply template spelling | `BE/src/services/catalog/saveProduct.ts` → `syncCatalog()`, step 1 (options and values are matched and written there; apply the template's spelling before `normaliseName`). |
| Archived rows | `ProductOptions.archivedAt` **was added** (not in the original schema), as well as `ProductOptionValues.archivedAt` and `ProductVariants.archivedAt`. Filters, templates and stock views must ignore archived options, values and variants. |
| Admin option editor | `FE/src/app/admin/products/product-form/variant-editor/`: `catalog-editor.ts` (pure logic: options, values, rows, bulk, SKUs, validation, `suggestDisplayType`, `swatchFor`) and `variant-editor.component.*` (option cards **and** the variant grid in one component). |
| Product document | `GET /app/admin/products/:id` (admin view incl. inactive variants, overrides) and the save API (`ProductSavePayload`). |
| `?variant=` deep link | The product page opens on `?variant=<id>` (`initialSelection`), so filter results can link to the matching variant. The URL is updated with `Location.replaceState` (a router navigation scrolls to the top: `scrollPositionRestoration: "top"` in `app.config.ts`). |
| Swatch colours | Two lists today: `SWATCH` in `BE/src/seed-variants.ts` and `COLOUR_NAMES` in `catalog-editor.ts`. Templates can become the one source of colours. |

### Changes to the phases below
- **Phase 1 (templates):**
  - The editor is not inline but it is **one component for options + grid**. For the category template dialog,
    split the option cards out of `variant-editor` into an `option-editor` component (options only, no rows),
    used by both. `CatalogEditor` gets `applyTemplate(template)`: adds missing options/values matched by `nameKey`,
    new combinations ticked with stock 0.
  - The template's `displayType` replaces `suggestDisplayType()` for options coming from a template.
  - Seed: build the Clothing / Footwear templates **from the constants already in `seed-variants.ts`**
    (`LETTER_SIZES`, `WAIST_SIZES`, `EU_SIZES`, `EU_SIZES_WOMEN`, `SWATCH`), so seeded products and templates
    spell values identically. Note the seeded clothing mixes letter sizes and waist sizes (30–36) and the flip
    flops use "36-37"-style sizes: decide whether the Footwear template includes those, or whether such products
    simply have values outside the template (the "not in template" hint covers it).
- **Phase 2 (filters):**
  - The listing query (`products.controller.ts` `getAllProducts`) already has `literal()` subqueries
    (`defaultVariantId`) referring to `` `Product`.`id` ``; the `EXISTS` filter must use the same alias.
  - In the `EXISTS`, require `ProductOptions.archivedAt IS NULL` and `ProductOptionValues.archivedAt IS NULL`
    as well as non-archived, active, in-stock variants.
  - Product cards: "Choose options" opens the page; with a filter active, link with `?variant=` when exactly one
    in-stock variant matches (now easy, see above).
- **Phase 3 (size guides):**
  - Storefront: put the "Size guide" link **inside** `.option-label` of the Size option (inline), so it causes no
    layout shift (the page was made shift-free in session 1).
  - Backend: `GET /app/products/:id` returns `{ ...product.toJSON(), options, variants }` — add `sizeGuide`
    there; the admin document (`adminProductDocument()` in `admin-products.controller.ts`) and
    `saveProduct.ts` (`updateProduct` product-field loop + `createProduct`) need the new field.
- **Phase 4 (stock views):** `GET /app/admin/products/:id` exists for the expandable list rows. The dashboard
  low-stock card is still product-level (`admin-dashboard.controller.ts`, `Product.stock < 10`).
- **Phase 5:** also do the real Stripe test payment if the deploy happened (open from Part 1), and add the
  per-colour image URLs to the seed if the user provided them.

### Leftovers from session 1 (decide / do in session 2)
- Per-colour product photos in the seed (the user provides URLs).
- The MIPS bike helmet uses `dropdown` as a demo with only 3 values; buttons may suit better (one-line seed change).
- A real Stripe payment in the browser (needs internet / the deployed app).

### Working notes for this environment (session 1 experience)
- No `BE/.env` in the workspace. Session 1 ran a throwaway MariaDB (`mariadbd --no-defaults`, data in the session
  scratchpad, port **3310**, short socket path under `/tmp/claude-1000/vdb/`) and a scratch env file for the backend.
  Ports seen in use by other processes: 3306/3307 (other throwaway DBs), **4200 (the user's `ng serve`)**,
  4201 (another static server) — do not stop them.
- The frontend expects the API at `http://localhost:3000/app`; start the backend with `PORT=3000` and
  `FRONTEND_URL=http://localhost:4200` so the user's dev server works. `ts-node` (no watch): restart after backend
  changes. Stop servers by the pid on their port, not `pkill -f <pattern>` (it matched the shell itself).
- No internet: Stripe.js, Unsplash images and fonts fail to load. Browser checks (Playwright, Python) must abort
  external requests and wait for `domcontentloaded`; give PrimeNG overlays ~500 ms before clicking options.
- Scratch TypeScript scripts outside the repo need `npx ts-node --transpile-only --project tsconfig.json` and
  absolute requires (e.g. of `sequelize`).
- Seed product ids change on every seed: find products by name.

---

## Decisions (agreed)

| Topic | Decision |
|---|---|
| Templates | Per category. **Copied** into the product (editing a template never changes existing products). Names/values matching a template are stored with the template's spelling, so the catalogue stays consistent. |
| Filters | Storefront sidebar filters by option value (Size, Color, …), showing only what is **in stock**. Depends on consistent names (templates + Part 1 normalisation). |
| Size guide | One per category, optional override per product; structured table data, not HTML. |
| Per-variant stock views | Dashboard low-stock and the admin product list show variants, not only product totals. |
| Modifiers | Still design-only (see Part 1). Nothing in Part 2 may key cart lines by variant again. |

### Defaults chosen in this plan (change if wrong)
- Filter semantics: **OR within an option, AND across options, on the same variant**. "Size M + Color
  Red" lists products that have an in-stock *Red / M* variant, not products with some M and some Red.
- Filters are shown when one or more categories are selected (across all categories the value lists get
  long and mixed). Search still works together with filters.
- Value order in filters and pickers: template order (XS < S < M …); values not in a template sort
  alphabetically after them.

---

## Schema

```
CategoryOptionTemplates
  id, categoryId FK CASCADE, name VARCHAR(50), displayType ENUM('buttons','swatch','dropdown'), position
  UNIQUE idx_tpl_category_name (categoryId, name)

CategoryOptionTemplateValues
  id, templateId FK CASCADE, value VARCHAR(50), swatchHex CHAR(7) NULL, position
  UNIQUE idx_tplvalue_template_value (templateId, value)

ProductCategories + sizeGuide JSON NULL
Products          + sizeGuide JSON NULL          -- override; NULL = use the category's
```

Size guide JSON (validated with zod: ≤ 12 columns, ≤ 30 rows, cells ≤ 30 chars, note ≤ 500 chars):
```jsonc
{ "unit": "cm", "columns": ["Size", "Chest", "Waist", "Length"],
  "rows": [["S", "88–94", "74–80", "70"], ["M", "96–102", "82–88", "72"]],
  "note": "Measured flat. If between sizes, size up." }
```

---

## Phase 1 — Category option templates

Backend
- [ ] Models + associations (`ProductCategory.hasMany(CategoryOptionTemplate, as "optionTemplates")`).
- [ ] `GET /app/admin/categories/:id/option-templates`, `PUT` same path (replace the whole list in one
      transaction; limits as for products: 3 options, 30 values).
- [ ] `services/catalog/saveProduct.ts` (Part 1): after normalisation, if an option name matches a
      template of the product's category (case-insensitive), store the template's spelling; same for values
      and their `swatchHex` when the product sent none.
- [ ] Seed: templates for Clothing (Size XS–XXL, Color with hexes), Footwear (Size EU 38–46), and any
      category that got Color-only products in Part 1. Re-check that seeded products use the same spellings.

Frontend
- [ ] Admin categories page: "Options" action per category → dialog to edit templates (same option/value
      editor component as the product form — extract it in this phase if Part 1 kept it inline).
- [ ] Product form: creating a product and picking a category with templates pre-fills the options
      (nothing ticked that the admin did not see: all values shown, admin unticks). Editing: a
      "Load from category" button adds missing options/values without removing anything.
- [ ] Hint in the product form when a value is not in the category template ("Not in the Clothing
      template — it won't group with other products in filters").

## Phase 2 — Storefront filters by option

Backend
- [ ] `GET /app/products/filters?categories=1,2&searchString=…` →
  ```jsonc
  [{ "name": "Size", "displayType": "buttons",
     "values": [{ "value": "M", "swatchHex": null, "count": 14 }] }]
  ```
  Built from active, non-archived, in-stock variants of active products in active categories.
  Grouped by `LOWER(option name)` and `LOWER(value)`; display spelling and order from the template if
  there is one. `count` = number of products.
- [ ] `GET /app/products` accepts `options` (JSON-encoded `{"Size":["M","L"],"Color":["Red"]}`, validated:
      ≤ 3 names, ≤ 30 values each). One `EXISTS` per request on `ProductVariants` (active, not archived,
      stock > 0) with, inside, one `EXISTS` per option name on `ProductVariantValues` →
      `ProductOptionValues` → `ProductOptions` (name/value compared case-insensitively). `EXISTS` keeps
      `findAndCountAll` counts correct (no duplicate rows).
- [ ] Check the query plan with `EXPLAIN` on the seeded DB; add indexes if needed
      (`ProductOptionValues (optionId, value)` and `ProductVariantValues (optionValueId)` exist from Part 1;
      consider `ProductOptions (name)`).
- [ ] `validation/query.schemas.ts`.

Frontend
- [ ] `products.models.ts` / `products.service.ts`: filters request; `filtersSubject` gets `options`.
- [ ] `side-nav`: option filter groups below categories when categories are selected — size chips,
      colour swatches, counts; "Clear" per group. Selections that no longer exist after a category change
      are dropped.
- [ ] Product card links carry the filter as `?variant=` when exactly one in-stock variant matches
      (optional, nice: the page opens on "Red / M").
- [ ] Mobile: filters inside the existing mobile side-nav drawer.

## Phase 3 — Size guide

- [ ] Backend: `sizeGuide` on category (admin category update) and product (admin product document);
      `GET /app/products/:id` returns the resolved guide (`product ?? category ?? null`).
- [ ] Admin: table editor (add/remove rows and columns, unit, note) in the categories page and as an
      override toggle in the product form. Reuse one `size-guide-editor` component.
- [ ] Storefront: "Size guide" link next to an option named Size (case-insensitive) when a guide exists;
      PrimeNG dialog with a responsive table (horizontal scroll on phones).
- [ ] Seed: guides for Clothing and Footwear.

## Phase 4 — Per-variant stock views

- [ ] Dashboard low stock (`admin-dashboard.controller.ts`): per variant — active, not archived,
      product active, `0 < stock < 10` → "Basic T-shirt — Red / M (TSH-RED-M): 2 left". Link opens the
      product form on that product.
- [ ] Admin products list: expandable row listing variants (label, SKU, price, stock, active) loaded via
      `GET /app/admin/products/:id`. Stock filter gets a "Has sold-out variants" option
      (`EXISTS` on variants with stock 0 of an active product).
- [ ] Optional: analytics "Top products" → expandable per-variant breakdown (group by
      `OrderProducts.variantId` + `variantLabel` snapshot).

## Phase 5 — Verification and docs

- [ ] `BE`: `npm test`, `npx tsc --noEmit`, lint. `FE`: `ng build`, `ng test`.
- [ ] Reseed, then in the browser:
  1. Admin edits the Clothing template → a new product pre-fills it; "Load from category" on an existing one.
  2. A product option typed as "size" / value "m" is saved as "Size" / "M".
  3. Filters: select Clothing → Size M → only products with an in-stock M; add Color Red → only those
     with an in-stock Red / M; counts match; buying the last Red / M removes it from the filter.
  4. Size guide: category guide shown; product override wins; readable on a phone.
  5. Dashboard low stock lists variants; products list expands to variants; "Has sold-out variants" filter.
- [ ] README: feature list (variants, options, filters, size guides), admin walkthrough, reseed note.
- [ ] Both plan files: mark done, record leftovers (e.g. modifiers, back-in-stock emails, targeted
      promotions, CSV import — the later ideas).

---

## Later (not in Part 1 or 2)

- Modifiers (engraving, gift wrap): `ProductModifiers`, modifiers snapshot on cart/order lines, cart unique
  key `(cartId, variantId, modifiersHash)`; the `lineId`-based cart API from Part 1 already allows it.
- Back-in-stock emails per variant (outbox), promotions targeted at categories/products/variants,
  CSV import/export keyed by SKU.
