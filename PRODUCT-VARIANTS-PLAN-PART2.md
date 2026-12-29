# Vendo — Product Variants, Part 2 (session 2): templates, filters, size guides, per-variant stock views

Builds on Part 1 (`PRODUCT-VARIANTS-PLAN-PART1.md`: options, values, variants, cart/checkout/admin form
on variants). Read the **"Session 1 outcome"** section of Part 1 and **"Changes from session 1"** below
before starting: they record what was actually built and anything that moves into this part.

> **Status:** Phases 1–5 done (Phase 4's optional analytics breakdown left for later), plus two redesigns asked
> for by the user (product card, product page). Session 2 on branch `product-variants-part2` (from `BYO-branch`),
> not committed by the assistant. See **"Session 2 outcome"** at the bottom.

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

## Phase 1 — Category option templates ✅

Backend
- [x] Models `categoryOptionTemplate.model.ts`, `categoryOptionTemplateValue.model.ts` + associations
      (`ProductCategory.hasMany(CategoryOptionTemplate, as "optionTemplates")`, values `as "values"`, CASCADE).
- [x] `GET /app/admin/categories/:id/option-templates` → `{ options }`, `PUT` same path with `{ options }`
      (replaces the whole list in one transaction, category row locked; 404 for an unknown category).
      Validation `optionTemplatesSchema` (`category.schemas.ts`): 3 options, 30 values, names / values unique
      case-insensitively, `#RRGGBB`, strict (no ids). `GET /admin/categories` adds `templateOptions: string[]`.
- [x] `services/catalog/templates.ts`: pure `applyTemplateSpelling(options, templates)` + `loadCategoryTemplates`,
      `replaceCategoryTemplates`. `syncCatalog()` step 0 applies it with the templates of the product's
      (possibly new) category: matching option names / values get the template's spelling, values without a
      swatch get the template's. Only case / spacing changes, so variant matching is unaffected.
- [x] Seed (`seedCategoryTemplates()` in `seed-variants.ts`, from the same constants): Clothing (Color: 24
      colours with hexes, Size XS–XXL), Footwear (Size EU **36–46**), Electronics / Bags & Backpacks / Sunglasses
      (Color). The seed **fails** if a seeded product spells a template name / value differently.
      Decisions (agreed): waist sizes 30–36, flip-flop sizes ("36-37") and the helmet sizes stay outside the
      templates (Cycling has no template); the helmet keeps its dropdown.
- [x] Tests: `templates.test.ts` (6: spelling, validation), `app.test.ts` (6 bad input / auth). BE 435/435.
      Real DB: 22 HTTP checks (list, GET/PUT/replace/clear, 404, spelling on create and resave with same ids,
      hex only when none sent, no template = as typed, category change applies the new template, template edit
      leaves products unchanged); second boot sync adds no indexes.

Frontend
- [x] **`option-editor` component** (split out of `variant-editor`; `variant-editor` renders it above the grid).
      An option that has a category template shows a **palette** of all the template's values (decided with the
      user after the first version, which pre-selected everything and made the admin remove 20 of 24 colours):
      chosen values solid with a tick (hover: cross = click to remove; colour picker and image button stay on
      chosen swatches), the others faded, one click switches a value on or off. Chosen values are kept in template
      order. Values outside the template follow as normal editable chips ("Other values: …"), dashed, with the hint
      "Not in the Clothing template: XL-Tall. Filters only group it with products that use the same value.".
      Footer "2 of 24 chosen from the Clothing template · Select all · None" ("None" keeps the admin's own values).
      Options without a template are edited as before ("Clear" per option).
- [x] `CatalogEditor`: `fromTemplates(templates, selectValues)`, `applyTemplate(templates, selectValues)` (adds
      missing options, never removes; template spelling; the template's display type unless the admin chose one),
      `toggleTemplateValue`, `addTemplateValues` / `removeTemplateValues` (template order), `chosenValue`,
      `missingTemplateValues`, `valuesNotInTemplate`, `missingTemplateOptions`, `clearValues`, `templatePayload`;
      `problems()` split into `optionProblems()` (now also empty / duplicate values) + variant rules.
      **Fixed (from Part 1):** options without any value produced one empty variant row; now no rows.
      Spec: 7 new tests, FE 47/47.
- [x] Categories page: "Options" column (template names) and button → dialog with the option editor (all values
      shown as editable chips, no images); problems block Save; discard confirmation.
- [x] Product form: templates loaded on category change (cached; late answers ignored). **New product**: picking a
      category pre-fills its template options with **no values chosen** (agreed: the admin picks; never starts over
      the 100-variant limit) as long as the options were not edited; a category without templates turns options off
      again. "This product has options" on a product without options starts from the template options.
      **Any product**: banner "The Clothing template also has Size" + "Add Size" adds the missing option empty, so
      the grid only changes once values are chosen (then the existing "All combinations are new" warning shows);
      no confirmation dialog needed.
- [x] **After user feedback ("typing Colour shows no colours"):** option names match templates with
      British / American spellings as one (`optionKey`: Colour = Colours = Colors = Color; FE and BE — stored with the
      template's spelling; "Color" + "Colour" in one product or template is a duplicate). A colour option of a
      category **without** a colour template gets a built-in palette of 28 common colours (`COMMON_COLOUR_TEMPLATE`,
      also the source of the starting swatch colours), no "not in template" hint; off in the templates dialog.
      Switching "This product has options" on before choosing the category no longer stops the pre-fill, and a
      category without templates only undoes what a template pre-filled. Backend fix needed for it: the variants'
      value lookup in `syncCatalog()` is keyed by the option name as **sent** ("colour"), not as stored ("Color").
      Tests: BE 437, FE 48; DB/HTTP 5 checks; browser 10 checks.
- [x] Browser run (Playwright, 25 checks on the final version) + screenshots reviewed; found and fixed:
      `[attr.aria-label]` on a `p-button` does not reach the `<button>` (use `ariaLabel`).

## Phase 2 — Storefront filters by option ✅

Backend (`services/catalog/filters.ts`)
- [x] `GET /app/products/filters?categories=1,2&searchString=…&options={…}` →
  `[{ name, displayType, values: [{ value, swatchHex, count }] }]`. Values: everything in stock in the categories
  (and search) — active products, active categories, active non-archived variants with stock > 0, non-archived
  options / values — grouped by lower-cased name / value (and "Colour" = "Color"). **Counts are faceted**
  (decided here): a value's count = products that match with it added to the OTHER options' selection, so after
  "M" the colours count products that have that colour in M; values that would show nothing stay with count 0
  (the storefront greys them out) so the list does not jump. One query for the base list, one with the whole
  selection, one per selected option (≤ 5, ~10 ms on the demo data). Spelling, order and display type from the
  categories' templates, other options by name, other values alphabetically (numeric-aware) after the template's.
  No categories → `[]` (no query).
- [x] `GET /app/products?options={"Size":["M","L"],"Color":["Red"]}`: one `EXISTS` on an in-stock variant of
  `` `Product`.`id` `` with one inner `EXISTS` per option (OR within, AND across, same variant); counts stay
  correct. With options the listing adds `matchingVariantId` (the only matching variant, else null).
- [x] Validation (`query.schemas.ts` `optionSelection`, `parseOptionSelection`): JSON object, ≤ 3 options, ≤ 30
  values, ≤ 50 characters, given once. Values are escaped (`sequelize.escape`), compared with `LOWER()`.
- [x] `EXPLAIN` (MariaDB 10.11, seeded): the `EXISTS` becomes a semi-join over the variants (461 rows) with primary
  key lookups for values / options; no index needed at this size. For a much larger catalogue: compare without
  `LOWER()` (the tables use case-insensitive collations) and add an index on `ProductOptionValues (value)`.
- [x] Tests: `filters.test.ts` (4), `app.test.ts` (8). BE 449/449. Real DB: 31 checks comparing every count, the
  listing and `matchingVariantId` with a ground truth built from the product pages (7 selections incl. OR/AND,
  "Colour"/lower case, two categories, search), plus: last Red / M sold → gone from listing, count 0; inactive
  variant, archived value, archived option, inactive category excluded.

Frontend
- [x] `products.models.ts` (`optionSelection`, `optionFilter`, `filtersSubject.options`, `matchingVariantId`),
  `products.service.ts` (`getOptionFilters`, `selectionParam`; `options` left out when empty — HttpParams sends
  `undefined` as text). Every place that resets the filters also resets `options` (nav "home", product page
  category link, promo banner, home page).
- [x] **Filter bar above the grid** (`storefront/filter-bar/`; decided with the user after a first version that
  put the option groups at the bottom of the sidebar, below 32 categories, where nobody saw them): once a category
  is selected, one button per option (`Color ▾`, `Size: M, L ▾`, `Size: M +2 ▾`; dark when something is chosen)
  and `Sort ▾` (moved out of the sidebar; Recommended / Price low–high / high–low / Top rated). A button opens the
  values — chips with colour dots and counts, greyed at 0, Clear / Done — in a panel under the button on desktop
  (own panel, closes on outside click / Escape; PrimeNG Popover would push the initial bundle over its 2 MB
  budget) or in a sheet from the bottom on phones (≤ 768 px; the bar is one row that scrolls sideways). The
  sidebar keeps the categories and "Clear all filters". Requests follow categories / search / selection
  (`switchMap`); selections the new categories do not sell are dropped.
- [x] Home page: chips "Size: M ×" in the results bar (the sort chip went: the Sort button shows it).
  **Filters are kept when leaving the page** (opening a product and coming back): `HomePage.ngOnDestroy` no longer
  resets them; the logo and "Clear all filters" do.
- [x] Product card: opens `?variant=<matchingVariantId>` when exactly one variant matches ("Choose options" too).
- [x] Browser runs (Playwright): first version 28 checks (desktop + 390 px); filter bar 19 checks (bar appears in
  view above the grid, panel open / move / Escape / outside click, multi-select labels, faceted results, sort order,
  back from a product keeps filters and sort, logo resets, phone sheet + Done). Found and fixed on the way: the bar
  subscribed to `filtersSubject` before its request pipeline, so the replayed value on returning to the page was
  lost (no option buttons); a selected chip under the mouse lost its dark background (hover rule more specific).

**Fixed (pre-existing):** leaving the home page reset all filters, so "back" from a product showed the unfiltered
list; the filters are now kept.

## Phase 3 — Size guide ✅

Decisions (with the user): the category's guide is edited from its own "Size guide" button (not a tab of the
Options dialog); the storefront link is shown only next to an option named "Size".

- [x] Backend: `ProductCategories.sizeGuide` and `Products.sizeGuide` (JSON, null; getters accept MySQL's parsed
      JSON and MariaDB's string, as `Outbox.payload`). `validation/sizeGuide.schemas.ts`: `{ unit: "cm" | "in" | null,
      columns (1–12 headings), rows (1–30, one cell per column, not all empty), note? }`, cells ≤ 30, note ≤ 500,
      strict. `unit: null` for tables that mix units (shoe conversions) — added to the planned shape.
      New `GET` / `PUT /app/admin/categories/:id/size-guide` (`{ sizeGuide }`, null removes); the category list adds
      `hasSizeGuide`. Product create / update accept `sizeGuide` (field loop + create in `saveProduct.ts`; a save
      without it keeps the guide); the admin document returns the product's own. `GET /app/products/:id` returns
      the resolved `sizeGuide` (product ?? category ?? null) once (not inside `ProductCategory`).
- [x] Seed (`seedSizeGuides()`, validated with the API schema): Clothing (Size, Chest, Waist, Hips, Length in cm,
      XS–XXL), Footwear (EU / UK / US men / US women / foot length, EU 36–46, unit null), and both trousers
      (Slim-Fit Chinos, Relaxed Cargo Trousers) their own waist-size guide (30–36) — the product override in the demo.
- [x] Admin: `size-guide-editor` (pure `size-guide.ts` + component): unit toggle, editable headings and cells,
      add / remove rows and columns (never below one), note, limits, problems; empty rows dropped on save.
      Categories page: "Size guide" button per row (tick icon when set) → dialog: create (rows from the category's
      Size template), edit, "Remove guide", discard confirmation. Product form: "Own size guide" switch for products
      with a Size option ("uses the Clothing guide" / "has no size guide" / "replaces the Clothing guide"); on =
      a copy of the category's guide (else a row per Size value); off = the category's again.
- [x] Storefront: "Size guide" link inside `.option-label` of the Size option (no layout shift, checked), PrimeNG
      dialog: unit line, table with the size column sticky while it scrolls sideways on phones, the chosen size's
      row highlighted, note.
- [x] Tests: BE `sizeGuide.schemas.test.ts` (2), `app.test.ts` (5 + the product page response), 456/456;
      FE `size-guide.spec.ts` (4), 52/52. Real DB: 18 HTTP checks (resolution category / product / none, PUT / remove,
      product own guide create / replace / back to null / kept on other saves, 404, 400). Browser (Playwright,
      29 checks, desktop + 390 px, admin): links, dialogs, highlighted row, no layout shift, phone scrolling,
      category create / edit / remove, product own guide on / off. Screenshots reviewed.

## Phase 4 — Per-variant stock views ✅

- [x] Dashboard low stock (`admin-dashboard.controller.ts`) per **variant**: active, not archived variants of active
      products with `0 < stock < 10`, lowest first, 10 rows (labels / SKU / category via `loadVariantDetails`, so
      they read as in carts and orders) + `lowStockCount` (all of them; 179 on the seed). Card: "Forest Green / XXL
      · P011-FG-XXL", "179 variants below 10", "View all →" (products list with "Has low-stock variants"); a row opens
      the product form on that product (`/admin/products?edit=<id>`, the URL is cleaned after opening).
- [x] Admin products list: expandable rows for products with options (`dataKey`, `pRowToggler`), variants loaded
      on first expand via `GET /app/admin/products/:id` (label, SKU, price, stock, active), reloaded with the list.
      Stock cell adds "N sold out" (`soldOutVariantCount` in the list response). Stock filter adds
      **"Has sold-out variants"** (`soldoutvariants`: products with options and an active variant at 0) and
      **"Has low-stock variants"** (`lowvariants`, added for the dashboard's "View all"); both active products unless
      the status filter asks for inactive ones. `?stockFilter=` in the URL preselects the filter.
- [x] **Added after user feedback:** the variant sub-rows are clickable (row, Enter, or its pencil button) and open
      the product form focused on that variant: the grid scrolls to it, the row is highlighted (accent bar + short
      flash) and its stock field has the cursor (`ProductFormComponent.open(mode, product, focusVariantId)`; a product
      without options: the Stock field). The dashboard's low-stock rows do the same (`?edit=<id>&variant=<id>`).
      Browser: 7 checks (sub-row, pencil, highlight reset on the next open, dashboard, product without options).
- [ ] Optional analytics "Top products" per-variant breakdown: **not done** — that card is a bar chart, so it needs
      a drill-down view of its own; left for later (listed below).
- [x] Tests: `app.test.ts` (2: both filters' queries), BE 458/458, lint one error below the session's starting
      baseline (an `any` removed). Real DB: 9 HTTP checks against SQL (low-stock count and order, labels, inactive /
      sold-out variants excluded, both filters and the per-product sold-out counts). Browser (Playwright, 10 checks):
      dashboard rows, row → form, View all → filtered list (= SQL), sold-out filter, expand / collapse, no toggle
      without options, no JavaScript errors. Screenshots reviewed. Found on the way: a filter check passed while the
      backend still ran the old code (the check was too loose; tightened to compare with SQL).

## Extra — Product card redesign ✅ (user request, option "C: hybrid")

Problems of the old card (reviewed with the user): a clickable `<div>` (no keyboard, no "open in new tab"); ~32 px
grey icon-only buttons (sliders icon for "Choose options" read as a filter); prices of a row misaligned by 3 px
(name `min-height: 2.7em` < two lines at `line-height: 1.45`); an empty grey hover overlay + lift + zoom; fixed
200 px image height (inconsistent crops); variants invisible on the card; external `placehold.co` fallback image;
"Only N left" from the total of all sizes / colours.

- [x] Backend: the listing adds `optionSummary: { swatches: [{ value, swatchHex }], sizes }` for products with
      options — in-stock colours (swatch options or named Color / Colour) in product order, number of in-stock sizes;
      one query per page (`withOptionSummaries` in `products.controller.ts`).
- [x] Card (`product-card`): `<article>` with the name as a real link stretched over the card (keyboard, middle
      click) and the action above it; square image, no frame, hover = soft shadow only; colour dots (5 + "+N") and
      "6 sizes"; rating "★ 4.0 (1)" / "No reviews yet"; price row with a labelled pill ("Add" primary / "Options" /
      "Sold out"), ≥ 40 px; on phones the action goes full width under the price. Fixed-height rows (prices align).
      Badges: "Sold out", "Only N left" (products without options), "Low stock" (products with options). Local SVG
      placeholder. Home page skeletons match the new shape.
- [x] Browser (Playwright, 17 checks desktop + phone): aligned prices, square images, no overlay, placeholder,
      link / keyboard / image click, Add stays on the list, Options opens the page, dots + sizes, no "Only N left"
      on options products, phone full-width ≥ 40 px action, no sideways scroll, no JavaScript errors.

## Extra — Product page redesign ✅ (user request)

Issues found (reviewed with the user): raw `INSTOCK` tag; stock shown three times and from the product total;
blank reserved SKU line; description twice (under the price and in a one-line tab); category twice (breadcrumb +
non-focusable pill); washed-out disabled "Select color" button; no image frame and an external fallback — and the
fallback never ran (`(onError)` on `p-image`; the output is `onImageError`); red stars (amber on cards); a wide
details column with the size-guide link far away; swatch names only on hover; no add-to-cart at hand on phones;
reviews hidden behind a tab; nothing to continue with.

- [x] Layout: breadcrumb; square image frame (local placeholder) + colour-photo thumbnails when values have images
      (a thumbnail chooses its colour); compact details column (max 460 px): title, "★ 4.5 · 2 reviews" link
      (scrolls to reviews) or "No reviews yet", price, **one stock line** ("Choose a size to see availability" /
      "In stock" / "Only 2 left in Black / M" / "Sold out in White / S"), pickers ("Color: Black" — also for the
      swatch under the pointer; "Size: M · Size guide"), quantity + **always usable "Add to cart"** (a click with an
      option missing scrolls to it, marks it red with "Please choose a size" and focuses it), description once.
      No SKU on the storefront (removed at the user's request; it stays in the admin, carts and orders). Stars amber (`--p-rating-icon-*`).
- [x] Reviews: a section (no tabs), moved into `product-reviews` (same logic; keeps the product's rating in step);
      `?tab=reviews` (profile's "Write a review") scrolls to it. "More from <category>": 4 popular cards of the
      category (listing endpoint, this product excluded) + "See all". Phones: sticky bar (name, price, Add to cart)
      whenever the main button is off screen — including before reaching it — hidden while it is visible.
- [x] **Changed after user feedback:** no sticky details column (first it did not stick — the wrapper's
      pre-existing `overflow-y: auto` made it a scroll container; after fixing that the user did not like the
      behaviour): the column scrolls with the page. The wrapper keeps `overflow-x: clip` (no sideways scrolling).
- [x] **Changed after user feedback ("the picture is too big"):** the image was ~684 px (filled the first screen,
      large gap under short details). Now at most 520 px, always filling its column, with a fixed gap (56 px desktop,
      32 px tablet); the page is as wide as image + gap + details (1036 px), so breadcrumb, hero, reviews and "More
      from" share one left / right edge. A first version also limited the image by the window height: in short
      windows (the user's ~1525×660) that shrank the image inside its 520 px column and opened a 176–236 px gap
      between image and details — removed. Checked at 9 window sizes (1920×700 … 390×844): gap 56 / 32 px everywhere.
- [x] Size guide dialog moved into `size-guide-dialog`. **Bundle:** the redesign pushed the initial bundle over the
      2 MB budget; product page, cart and profile are now lazy-loaded (`loadComponent`, like `/admin`): initial
      bundle 2.01 MB → 1.40 MB; no budget warnings (the page's styles were over the 12 kB component warning before
      the two components were split out).
- [x] Browser (Playwright, 29 checks desktop + phone) + the earlier storefront suites rerun (size guides 29,
      filter bar 21, cards 17); stars checked amber (#f59e0b). Screenshots reviewed.

## Phase 5 — Verification and docs ✅

- [x] `BE`: `npm test` 458/458 (17 files), `npx tsc --noEmit` clean, lint 139 errors (140 at the start of session 2:
      none new, one `any` removed). `FE`: `ng build` clean (no budget warnings; initial bundle 1.40 MB), `ng test` 52/52.
- [x] Reseeded, then in the browser (`phase5_e2e.py`, 18 checks, no JavaScript errors):
  1. Clothing template edited in the admin (+ Lilac, + option Fit) → a new Clothing product pre-fills Color, Size, Fit
     with nothing chosen and Lilac in the palette; the T-shirt offers "Add Fit" (added empty, grid unchanged). ✅
  2. An option typed "size" with the value "m" (UI) is saved as "Size" / "M". ✅
  3. Clothing → Size M (results = its count) → + Red (1 product); buying the whole Red / M stock with fulfilment's
     `takeStock` → Red greyed out at 0 with M, Size M + Red lists nothing. ✅
  4. Size guide: the T-shirt shows Clothing's, the chinos their own; on a phone as well (no sideways scroll). ✅
  5. Dashboard lists variants (label + SKU); "Has sold-out variants" lists products whose rows expand to variants. ✅
- [x] Every earlier suite rerun on a fresh seed: HTTP (templates 22, "Colour" 5, filters vs ground truth 31, size
      guides 18, stock views 9) and browser (templates 25, colour palette 10, filter bar 21, size guides 29, stock views
      10, variant focus 7, cards 17, product page 29) — all pass. (Run one after another without a reseed, some fail
      on the test products the previous suites create: their expectations are written for the seed.)
- [x] Upgrade checked: a database with Part 1's schema + data, booted once with `DB_SYNC=true`, gets the two new tables
      and two `sizeGuide` columns in ~5 s, keeps all data (211 products, 461 variants, 148 orders), no errors; the
      filters work at once; templates / guides start empty. During those seconds, requests needing the new tables fail.
- [x] README: feature list, key flows, home / product page / dashboard / products / categories sections, new "2.15
      Product Options and Variants" (model, admin walkthrough, demo data), deploy notes (reseed vs `DB_SYNC`, Stripe
      test payment). The screenshots are the user's (GitHub-hosted, pre-variants) — noted; to be replaced by the user.
- [x] Both plan files updated (this one, Part 1's open items).

---

## Later (not in Part 1 or 2)

- Modifiers (engraving, gift wrap): `ProductModifiers`, modifiers snapshot on cart/order lines, cart unique
  key `(cartId, variantId, modifiersHash)`; the `lineId`-based cart API from Part 1 already allows it.
- Back-in-stock emails per variant (outbox), promotions targeted at categories/products/variants,
  CSV import/export keyed by SKU.

---

## Session 2 outcome

**Done:** Phases 1–5 on branch `product-variants-part2` (from `BYO-branch`), plus, at the user's request: the template
palette (instead of pre-selecting every value), "Colour" = "Color" and a common-colour palette, the filter bar above
the grid (instead of sidebar groups), clickable variant rows in the products list, the product card redesign and the
product page redesign. Not committed by the assistant.

### Result in one paragraph
Categories have option templates and size guides. A new product starts from its category's options and the admin picks
values from a palette; names are stored with the template's spelling. Shoppers filter by option values (OR within an
option, AND across options, on the same in-stock variant) from a bar above the grid; cards show colours and sizes; the
product page has one stock message, pickers that point at what is missing, a size guide, reviews and related products.
The admin sees stock per variant on the dashboard and in expandable product rows, with filters for low / sold-out
variants, and can open the form focused on one variant.

### Numbers
- BE tests 423 → **458**; FE tests 40 → **52**. `tsc` clean; lint 140 → 139.
- Scratch checks (outside the repo): 5 HTTP suites (85 checks), 9 browser suites (166 checks incl. the Phase 5 e2e),
  DB upgrade check; screenshots reviewed after every change.
- Initial FE bundle 2.01 MB → **1.40 MB** (product page, cart, profile lazy-loaded).

### Deviations from the plan
| Planned | What happened | Why |
|---|---|---|
| New product: all template values pre-selected, admin unticks | palette, nothing pre-selected | user: removing 20 of 24 colours is bad UX |
| "Load from category" adds options and values | adds missing options only (empty); values via the palette | values are always visible in the palette |
| Option filters in the sidebar | filter bar above the grid (popover / phone sheet); sort moved there | user: filters were off screen below 32 categories |
| Filter counts per value | faceted counts (other options' selection) | counts that match what a click shows |
| Size guide `unit` "cm" / "in" | also `null` (mixed) | shoe conversion tables |
| Phase 4 analytics per-variant breakdown (optional) | not done | the card is a chart; needs a drill-down of its own |
| — | "Has low-stock variants" filter, `?edit=&variant=` links, focused variant | dashboard "View all" / user request |
| — | product card and product page redesigns, lazy-loaded pages | user requests; bundle budget |

### Bugs found and fixed on the way
- Pre-existing: `[attr.aria-label]` on `p-button` never reached the button (categories page); the home page reset all
  filters when leaving it; the product page's image fallback never ran (`(onError)` — the output is `onImageError`); the
  old card's rows misaligned (`min-height` < two lines); the product page showed the raw `INSTOCK` code; empty options
  produced one blank variant row (Part 1).
- New, caught by checks: the filter bar lost the replayed filters on return (subscription order); a hovered selected
  chip lost its colour (specificity); the first product-page image limit opened a gap in short windows; the sticky
  details column never stuck (wrapper `overflow: auto`) — then removed at the user's request; a filter check passed
  against a backend still running old code (tightened to compare with SQL).

### Open after session 2
1. **Commit** (user).
2. **Deploy** (see README "Deploying the variants version"): a database from before Part 1 must be reseeded; then one
   real Stripe test payment in the browser (not possible here: no internet).
3. **Images:** per-colour photos for the seed (URLs from the user) — the product page shows them as thumbnails and the
   cards would benefit; the README screenshots predate variants.
4. **Later ideas:** filters in the URL (a reload or shared link loses them today), analytics per-variant breakdown,
   modifiers, back-in-stock e-mails, targeted promotions, CSV import / export by SKU (see "Later" above).
5. Working notes: the scratch env file needs dummy `BREVO_*` values to boot; the server answers before `DB_SYNC`
   finishes; the browser checks' expectations assume a fresh seed.

