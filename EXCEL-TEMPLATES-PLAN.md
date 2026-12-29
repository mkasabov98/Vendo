# Vendo — Excel templates, imports and exports

Adds Excel (`.xlsx`) downloads and uploads to the admin panel. Scope: items 1–7 from the assessment.

| # | Feature | Direction | Phase |
|---|---|---|---|
| 3 | Orders | Export | 1 |
| 4 | Analytics | Export | 2 |
| 7 | Customers | Export | 3 |
| 5 | Products catalog | Export | 4 |
| 2 | Stock per variant | Export + import | 5 |
| 6 | Promotion personal codes | Export + import | 6 |
| 1 | Products bulk create from a template | Template + import | 7 |
| 1b | Fix import problems in the app (editable table) | Import | 8 |

Phase 0 builds the shared pieces first. After that, every phase can be shipped and tested on its own.
The phases go from cheap exports (which test the shared Excel module) to the imports. The promotion-code
import (small) comes before product bulk create (large), so the import dialog is tried on something
simple first.

> **Status:** Phases 0–7 done (not committed), tested by the user. **Phase 8 (fix import problems in the app) is planned, not built.** Branch `excel-import-export`, created from `BYO-branch` after
> fast-forwarding it to `product-variants-part2` (75cdca4). See **"Progress"** at the bottom.

---

## Decisions (recommended defaults — confirm or change before starting)

| # | Question | Recommendation |
|---|---|---|
| D1 | Library | **`exceljs`** on the backend, for reading and writing. It supports dropdowns (data validation), locked cells and sheet protection, number formats, freeze panes and autofilter, plus a streaming writer for big exports. **It cannot create charts**, so exports contain data only. No Excel library on the frontend: the FE only downloads and uploads files. |
| D2 | File format | `.xlsx` only, in both directions. No CSV and no `.xls`. (CSV could be added later as a second writer behind the same column definitions.) |
| D3 | Where files are built | On the **backend**. It already has the queries and the validation, and the FE bundle stays small. |
| D4 | How imports run | **Two steps, nothing stored on the server.** Upload with `?dryRun=true` → the server returns a preview and a list of errors, and changes nothing. The admin confirms → the FE uploads **the same file again** without `dryRun` → the server checks everything again, then applies it. No temp files and no import-job table. |
| D5 | Errors in an import | **All or nothing.** If any row has an error, nothing is written. The admin fixes the file and uploads it again. (The other choice, "import the valid products and skip the rest", makes it hard to re-upload safely.) |
| D6 | Limits | Uploads: max **5 MB**, 1 file, and rows per import: stock **10 000**, codes **5 000**, products **200 products / 5 000 rows**. Exports: orders / customers capped at **50 000 rows** (over that: 400 "narrow the filters"); analytics and catalog are not capped. |
| D7 | Dates | Stored as UTC. Written as real Excel dates in **UTC**, with "(UTC)" in the column header. |
| D8 | Which rows an export contains | **Exactly what the list screen shows with its current filters and sort order.** Not just the current page: all matching rows. |
| D9 | Analytics lists | The export has the **full** lists (every category / product / country), not only the top 10/20 shown in the charts. |
| D10 | Customers "Total spent" | **Confirmed:** count only paid, shipped and delivered orders (status 1–3), in the list and the export (was: every order, incl. pending and cancelled). |

---

## Phase 0 — Foundation (backend + frontend)

### 0.1 Dependencies
- BE: `npm i exceljs multer` and `npm i -D @types/multer`.
- FE: nothing new (PrimeNG already has `p-fileUpload`).

### 0.2 Backend module `BE/src/lib/excel/`
**`columns.ts`**: one column definition, used by both the writer and the reader:
```ts
export type CellKind = "text" | "int" | "decimal" | "money" | "percent" | "date" | "bool";
export interface ColumnDef<Row> {
    key: string;                 // stable id, also used in error reports
    header: string;              // text in row 1 (the reader matches headers by this, case-insensitively)
    kind: CellKind;
    width?: number;
    get?: (row: Row) => unknown; // for export
    required?: boolean;          // for import
    editable?: boolean;          // for templates: unlocked when the sheet is protected
    list?: string | string[];    // dropdown: literal values, or a range on the hidden "Lists" sheet
    note?: string;               // Excel comment on the header cell (help text)
}
```
Number formats: money `#,##0.00`, percent `0.0"%"` (margins are stored as 0–999.99, not as fractions),
date `yyyy-mm-dd hh:mm`, int `0`.

**`write.ts`**
- `buildSheet(workbook, name, columns, rows)`: header row in bold with the frozen first row, autofilter,
  column widths and number formats.
- `streamWorkbook(res, filename, build)`: `ExcelJS.stream.xlsx.WorkbookWriter` writing straight to `res`,
  for orders and customers (large row counts). It sets `Content-Type:
  application/vnd.openxmlformats-officedocument.spreadsheetml.sheet` and
  `Content-Disposition: attachment; filename="orders_2026-12-29.xlsx"`.
- `sendWorkbook(res, filename, workbook)`: the same thing for workbooks built in memory (templates, analytics).
- Text is always written as a **string value, never as a formula**. (In `.xlsx`, a string starting with `=`
  stays text. Formula injection is only a CSV problem, but add a test that guards this.)
- `addListsSheet(workbook, lists)`: a hidden sheet `Lists` (`state: "veryHidden"`) holding dropdown
  sources such as category names and option values. The columns refer to it as `Lists!$A$2:$A$200`.
- `protectExceptEditable(sheet, columns)`: locks every cell except the `editable` columns, then calls
  `sheet.protect("", { selectLockedCells: true, selectUnlockedCells: true, autoFilter: true, sort: true })`.
  There is no password; this only prevents mistakes, it is not security.

**`read.ts`**
- `readWorkbook(buffer)`: checks the ZIP signature (`PK\x03\x04`) **before** parsing, then
  `workbook.xlsx.load(buffer)` wrapped so that a corrupt file becomes `400 "This is not a valid .xlsx file"`.
- `readSheet(workbook, sheetName, columns, { maxRows })` → `{ rows: { rowNumber, values }[], problems }`:
  - Finds columns **by header text**, so columns may be reordered and extra columns are ignored. A missing
    required header is a problem on row 1.
  - Skips rows where every cell is empty.
  - Converts cell values into plain values: rich text → text, formula → its cached `result`,
    hyperlink → its `text`, a date → `Date`, a number stored as text → number (for `int` / `decimal`),
    and `bool` accepts `Yes/No/True/False/1/0`.
  - Trims text. Stops with a problem once `maxRows` is passed.
- `RowProblem = { sheet: string; row: number; column: string | null; message: string }`: the one error
  shape used by every import.

**`zodToRows.ts`**: `problemsFromZod(error, locate)` turns a Zod issue path (`variants.3.sku`) into a
`RowProblem`, using a locate function supplied by each import (for example: variant 3 → sheet row 7,
column "SKU").

### 0.3 Upload middleware `BE/src/middlewares/upload.middleware.ts`
- `multer({ storage: memoryStorage(), limits: { fileSize: 5 MB, files: 1, fields: 10 } }).single("file")`.
- `fileFilter`: the extension must be `.xlsx` (the mimetype is unreliable across browsers, so only log it).
- Errors: `LIMIT_FILE_SIZE` → `413 "The file is larger than 5 MB"`, everything else →
  `400`, both through the existing `AppError` classes so `errorHandler` formats them as usual.
- Query schema shared by all imports: `importQuery = z.object({ dryRun: z.enum(["true","false"]).optional() })`.

### 0.4 Rate limits and logging
- `exportLimiter` in `rateLimit.middleware.ts`: 30 exports per 10 minutes, keyed on `req.user.id`
  (`keyGenerator`). `importLimiter`: 60 per 10 minutes (a dry run plus an apply = 2).
- Each export and import logs an `info` event, with no personal data in the fields:
  `{ event: "excel.export", kind: "customers", rows, adminId, filters }` /
  `{ event: "excel.import", kind, dryRun, rows, problems, applied }`. For the customer export this is the
  audit trail of who downloaded personal data.

### 0.5 Frontend shared pieces
**`FE/src/app/shared/utils/download.ts`**
- `saveResponse(res: HttpResponse<Blob>, fallbackName)`: reads the filename from `Content-Disposition`,
  then `URL.createObjectURL` → temporary `<a download>` → `revokeObjectURL`.
- `blobErrorMessage(err)`: with `responseType: "blob"` a 4xx error body is a `Blob`. This reads it and
  returns `JSON.parse(text).message`, so components can show the server's message.
- BE CORS: add `Content-Disposition` to `exposedHeaders` in `app.ts`, otherwise the FE cannot read the filename.

**Timeouts**: `apiFailureInterceptor` gives up on every GET after 30 s. Add a `LONG_READ` `HttpContextToken`
in `failure.ts` (`longRead()`), which raises the timeout to 120 s, and use it for exports.

**`FE/src/app/admin/shared/export-button/`**: `<app-export-button [loading] (export)>`, a `p-button`
("Export", `pi pi-file-excel`, outlined, small) showing a spinner while the file downloads and a toast on error.

**`FE/src/app/admin/shared/import-dialog/`**: a generic dialog, driven by inputs:
```
@Input() title; @Input() templateUrl?; @Input() uploadUrl; @Input() describe: (preview) => summary lines
```
Steps:
1. **Get the template** (link / button; optional).
2. **Choose a file** (`p-fileUpload` in `mode="basic"` with `customUpload`, `.xlsx` only, 5 MB). Kept in the component.
3. **Check**: `POST uploadUrl?dryRun=true` as `FormData`. It shows a summary (e.g. "12 products, 48
   variants will be created") and, if there are problems, a paginated `p-table` with
   Sheet / Row / Column / Message, plus a button **"Download error report"** that builds a CSV in the
   browser (no backend needed).
4. **Import**: enabled only when the check returned no problems. It sends the same file without
   `dryRun`, then shows the result and emits `(imported)` so the page reloads.
- Changing the file clears the preview. Closing the dialog during step 4 is blocked until it finishes.

### 0.6 Response shape shared by all imports
```ts
// 200 for a dry run (with or without problems) and for a successful apply
// 422 for an apply that found problems (nothing written). Same body.
interface ImportResult<Summary> {
    dryRun: boolean;
    ok: boolean;               // no problems
    summary: Summary;          // per import (counts, ids)
    problems: RowProblem[];    // capped at 500, plus `problemsTruncated: true`
}
```

### 0.7 Tests (vitest)
- `lib/excel/excel.test.ts`: write → read round trip for every `CellKind`; headers in a different order;
  an extra column; a missing required header; blank rows skipped; rich text, formula and hyperlink cells;
  "12" stored as text in an int column; the `maxRows` cap; a non-ZIP buffer → 400; `=SUM(A1)` written as text.
- `upload.middleware.test.ts`: too big → 413; wrong extension → 400.

---

## Phase 1 — Orders export (#3)

**Refactor first**: move the `WHERE` / `ORDER BY` building out of `getAdminOrders`
(`controllers/admin/admin-orders.controller.ts`) into `services/admin/ordersQuery.ts` →
`buildOrdersFilter(query) → { where, replacements, orderBy }`. The list and the export both use it, so the
export always matches the screen (D8). Behaviour of the list must not change (existing tests + a manual check).

**Endpoint**: `GET /app/admin/orders/export?status&dateFrom&dateTo&search&sortBy&sortDir`
(`exportLimiter`, `validate({ query: adminOrdersQuery })`). It goes **before** `/:id` in the router.
- Count first; over 50 000 → `400 "Too many orders (N). Narrow the filters to 50 000 or fewer."`.
- Streamed (`streamWorkbook`). Orders are read in batches of 1 000 (keyset on the sort column + id),
  and their lines are read per batch.

**Sheet "Orders"**: Order ID · Date (UTC) · Customer email · Status (label, from `OrderStatuses`) · Items
(sum of quantities) · Discount code · Discount · Total · Country · City · Address.
(`Orders` has no subtotal column: add "Subtotal = Total + Discount" as a computed column.)

**Sheet "Order lines"**: Order ID · Date (UTC) · Status · Product · Variant (`variantLabel`) · SKU · Quantity ·
Unit price (`priceAtPurchase`) · Line total · Unit cost (`supplyPriceAtPurchase`) · Line profit.
Uses the values stored on `OrderProducts` at purchase time, so the export is right even for products that
were later changed or deleted.

**Filename**: `orders_<from>_<to>.xlsx` when there is a date range, else `orders_<today>.xlsx`.

**FE** (`admin/orders/`): `AdminOrdersService.exportOrders(params)` →
`http.get(url, { params, responseType: "blob", observe: "response", context: longRead() })`. An export button
in the page header sends the same params as `loadOrders()` minus the paging (extract a `currentFilters()`
helper used by both).

**Tests**: `ordersQuery.test.ts` (the filter builder: status / date / search / sort, sort whitelist).
Export controller test with `sequelize.query` mocked: headers, both sheets, the 50 000-row cap.

---

## Phase 2 — Analytics export (#4)

**Refactor first**: move the SQL out of `admin-analytics.controller.ts` into `services/analytics.service.ts`:
`getTimeseries({ startDate, endDate, groupBy })` and `getBreakdown({ startDate, endDate, limit })`,
where `limit: null` means all rows (D9). The JSON endpoints keep their current limits (10/20).
Also add an `analyticsQuery` zod schema (`YYYY-MM-DD` dates, `groupBy` enum, start ≤ end), and use it for the
existing endpoints as well: today the dates are not checked for format.

**Endpoint**: `GET /app/admin/analytics/export?startDate&endDate&groupBy` (`exportLimiter`). Built in memory
(small), sent with `sendWorkbook`.

**Sheets**
1. **Summary**: period, grouping, generated at (UTC); totals: revenue, profit, margin %, orders,
   average order value, discounts given, new customers. Computed from the timeseries, so they add up.
2. **Over time**: Period · Revenue · Profit · Margin % · Orders · Avg order value · Discounts · New users.
   Merge `users` into `timeseries` by period, and include periods with no orders (new users only).
   Format the periods readably: week `YEARWEEK` `202652` → `2026-W52`; quarter is already `2026-Q4`.
   (Use the same formatting as the FE chart labels. Put it in a shared helper if the FE code is copied.)
3. **Orders by status**: Status · Orders · Share.
4. **Categories**: Category · Revenue · Profit · Margin %. One sheet that merges the "revenue by category" and
   "margin by category" queries (both by `pc.id`).
5. **Products**: Product ID · Product · Category · Units sold · Revenue · Profit · Margin %.
6. **Countries**: Country · Orders · Revenue.
7. **Discount codes**: Used · Active · Expired (the three counters).

**FE** (`admin/analytics/`): an export button next to the date range / group-by controls, with the values of
the current `loadData()` call (`fmtDate(startDate)`, `fmtDate(endDate)`, `selectedGroupBy`).
Filename `analytics_<start>_<end>_<groupBy>.xlsx`.

**Tests**: `analytics.service.test.ts` (merging periods, week formatting, summary totals);
`analyticsQuery` schema tests.

---

## Phase 3 — Customers export (#7)

**Refactor**: `buildCustomersFilter(query)` from `getAdminCustomers` (`admin-users.controller.ts`),
shared as in Phase 1. Apply D10 (the status filter in `totalSpent`) here if confirmed, in the list too.

**Endpoint**: `GET /app/admin/users/customers/export?search&sortBy&sortDir` (`exportLimiter`, streamed, 50 000 cap).

**Sheet "Customers"**: Customer ID · Email · Joined (UTC) · Orders · Paid orders · Total spent · Average order ·
Last order (UTC) · Codes held (personal codes not used and not expired).
(`Users` only has `email` as personal data, so there are no name or address columns. Addresses stay out on purpose.)

**Privacy**: the audit log event from 0.4. The FE asks for a confirmation first ("This file contains customer
email addresses. Store it securely.").

**FE** (`admin/users/`): export button on the *Customers* tab only (not *Admins*).

**Tests**: filter builder; the export sends only the listed columns (no `password` / `tokenVersion`, even by accident:
the query selects columns explicitly).

---

## Phase 4 — Products catalog export (#5)

Uses **the same column layout as the Phase 7 import template**, plus read-only ID columns. That way a later
"bulk edit by re-import" can be added without changing the format. Build the column list once, in
`services/catalog/productSheet.ts` (used by Phases 4, 5 and 7).

**Refactor**: `buildAdminProductsWhere(query)` from `getAdminProducts` (search, categories, status,
stockFilter, incl. the `lowvariants` / `soldoutvariants` `EXISTS` literals).

**Endpoint**: `GET /app/admin/products/export?<list filters>&sortBy&sortDir` (`exportLimiter`). Goes **before**
`/:productId` in the router. Loads the products, then their options and variants in batches of 200 with
the existing `loadProductOptions(product, { admin: true })`. If that becomes N+1-slow, add
a batch loader `loadProductOptionsMany(ids)` next to it.

**Sheet "Products"** (one row per **non-archived** variant; a product without options has 1 row):
Product ID · Variant ID · Product key (= product ID, so it can be re-imported) · Name · Description · Category ·
Supply price · Margin % · Image URL · Product active · Option 1 · Value 1 · Option 2 · Value 2 · Option 3 · Value 3 ·
SKU · Stock · Variant supply price · Variant margin % · Variant image URL · Variant active ·
**Final price** · Rating · Reviews · Created (UTC) · Updated (UTC).
Product-level cells are repeated on every variant row, so the sheet can be filtered and sorted.

**Sheet "Summary"**: filters used, product count, variant count, total stock units, stock value at cost.

**FE** (`admin/products/`): an export button in the header; the filters come from the same state as `loadProducts()`.

**Tests**: row building for a product with and without options, archived variants left out, variant
overrides vs empty (= the product's value).

---

## Phase 5 — Stock per variant: export + import (#2)

This fixes the gap in `bulkUpdateProducts`, which skips every product with options (`reason: "has_options"`).

### 5.1 Export / template
`GET /app/admin/products/stock/export?<list filters>`: the same filters as Phase 4, one row per
non-archived variant.

**Sheet "Stock"** (protected: only **New stock** is editable):
| Column | Notes |
|---|---|
| Variant ID | the key used for matching |
| Product ID · Product · Category · Variant (e.g. "Red / M", "(default)") · SKU · Active | read-only, for context |
| Stock at export | read-only; used to detect changes since the export (see 5.2) |
| **New stock** | editable, blank = no change; whole number ≥ 0 (Excel data validation as well) |

Plus a hidden **"Meta"** sheet with `exportedAt` (UTC) and the file kind `vendo.stock.v1`. An upload with a
different kind (e.g. the products template) → `400 "This is not a Vendo stock file"`.

### 5.2 Import
`POST /app/admin/products/stock/import?dryRun=` (`importLimiter`, `upload`), optional field `force=true`.

Validation, per row:
- New stock blank → skipped (counted as "unchanged").
- Not a whole number 0…4 294 967 295 → problem.
- Variant ID missing, unknown or archived → problem. (If the ID is blank and the SKU is filled, match on
  SKU instead: SKUs are unique across products. This allows files typed by hand.)
- The same variant twice in the file → problem on the second row.
- **Changed since the export**: the current stock in the DB ≠ "Stock at export" → problem
  `"Stock changed since the export (now 7): orders came in"`, unless `force=true`. The FE asks for `force`
  with a checkbox: "Overwrite even if the stock changed since the export". This is the same idea as
  `STOCK_CHANGED` / `stockBefore` in the product form.

Apply (no problems):
- One transaction. `ProductVariant.findAll({ where: { id }, lock: UPDATE, order: id })` to lock in a fixed
  order, check again for "changed since the export" under the lock, then update only the changed rows.
- `recomputeProductAggregates(productIds, t)`, then the **"active only with stock"** rule from
  `saveProduct.ts → finish()`: a product whose stock became 0 is made inactive. Move that rule into
  `services/catalog/aggregates.ts` as `deactivateSoldOut(productIds, t)` so both code paths use it.
  A product that gets stock again is **not** reactivated automatically (as today); the summary lists them.

Summary: `{ updated, unchanged, productsAffected, deactivated: [{id,name}], inactiveWithStock: [{id,name}] }`.
The dry-run summary also shows "variants with stock going to 0 that are in N carts" (reuse the cart-count
query), the same warning the product form gives.

### 5.3 FE
In `admin/products/`, a split button **"Stock"** → *Download stock sheet* (current filters; only the selected
products if some are selected) / *Upload stock sheet* → import dialog (with the `force` checkbox).
The existing *Update Stock* bulk dialog stays.

### 5.4 Tests
Row validation (each rule above); the change-since-export check with and without `force`; SKU fallback;
the sold-out deactivation; the wrong-file-kind check; the transaction rolls back if one row fails under the lock.

---

## Phase 6 — Promotion personal codes: export + import (#6)

Only for promotions with `codeKind = "personal"` that are not archived (the same rules as `issueCodes`).

### 6.1 Export
`GET /app/admin/promotions/:id/codes/export?search&status`. Change `listCodes()` in
`adminPromotions.service.ts` so it accepts `{ all: true }` (no LIMIT / OFFSET, cap 50 000).
**Sheet "Codes"**: Code · Customer email · Issued (UTC) · Expires (UTC) · Status (Available / Used / Expired) ·
Uses · Last order ID · Discount (e.g. "10 %" / "€5.00", from the code's terms).
Filename `promo_<slug-of-name>_codes.xlsx`.

### 6.2 Import (issue codes to a list of customers)
- Template: `GET /app/admin/promotions/:id/codes/template`, one sheet "Customers" with a single **Email** column
  and an instructions row in the header note.
- `POST /app/admin/promotions/:id/codes/import?dryRun=`: reads the emails (trimmed, lower case), max 5 000.
  Per row:
  - Not an email → problem.
  - Repeated in the file → problem on the second row.
  - No account → problem `"No customer with this email"`.
  - An admin account → problem `"Not a customer"`.
  - Already holds an unused, unexpired code → **not a problem**: listed as "already has a code, skipped",
    the same as `issueCodes` does.
- Apply: call `issueCodes(id, userIds)` in chunks of 500 (its current limit). Change `issueCodes` so it
  takes an outer transaction (`opts?: { transaction }`), so the whole file is one transaction (D5).
- Summary: `{ toIssue, alreadyHave, issued: [{ email, code, expiresAt }] }`.
  After the apply, the dialog offers **"Download issued codes"**. It calls the 6.1 export filtered to
  codes issued just now (add `issuedSince` to `listCodes`), so the admin gets the codes for a mail merge.

### 6.3 FE
In `promotion-detail`, next to *Issue codes*: *Import from Excel* (import dialog) and *Export codes*
(with the current code-table filters).

### 6.4 Tests
Email normalisation and duplicates; unknown / admin / already-has-code handling; chunking over 500;
one transaction across the chunks.

---

## Phase 7 — Products bulk create from a template (#1)

### 7.1 Template
`GET /app/admin/products/import/template?categoryId=` (`categoryId` optional).

**Sheet "Products"**: **one row per variant**, rows grouped into a product by *Product key*.
| Column | Level | Required | Notes |
|---|---|---|---|
| Product key | product | yes | any text; rows with the same key are one product (case-insensitive) |
| Name · Description | product | yes | |
| Category | product | yes | dropdown from the active categories (by name, from `Lists`) |
| Supply price · Margin % | product | yes | default for the variants |
| Image URL | product | yes | `http(s)` URL (images embedded in Excel are **not** read; this is said in the instructions) |
| Active | product | no | Yes/No, default Yes (still subject to "active only with stock") |
| Option 1 · Value 1 · Option 2 · Value 2 · Option 3 · Value 3 | variant | no | option names and values, e.g. `Size` / `M`; blank for a product without options |
| SKU | variant | no | unique; letters, digits, `.` `_` `-`, max 64 |
| Stock | variant | yes | whole number ≥ 0 |
| Variant supply price · Variant margin % · Variant image URL | variant | no | blank = the product's |
| Variant active | variant | no | Yes/No, default Yes |

Product-level columns only need to be filled on the **first row** of a product. On its other rows they may be
blank or repeat the same value; a different value is a problem ("differs from row 4").

With `categoryId`, the option columns are pre-filled from the category's **option templates**
(`loadCategoryTemplates`): the option names are written in the *Option N* header notes, and *Value N*
gets a dropdown of the template values. The dropdown **allows other values** (`showErrorMessage: false`),
because templates only suggest values (the same as "not in template" in the form).
Without `categoryId` it is a generic template for any category.

**Sheet "Instructions"**: how grouping works, required fields, limits (3 options, 30 values per option,
100 variants per product, 200 products per file), "upload the same file to check, then import".
**Sheet "Example"**: a product without options (1 row) and a T-shirt with Colour × Size (4 rows).
**Hidden "Lists" / "Meta"** sheets (kind `vendo.products.v1`).

### 7.2 Turning rows into product documents
`services/catalog/productImport.ts`, pure functions (no DB):
1. `groupRows(rows)` → `Map<key, { firstRow, rows[] }>` (order as in the file).
2. `toDocument(group, categoriesByName, templatesByCategory)` → `{ doc: ProductDocument, locate }`
   - The product fields come from the first row, plus the conflict check for the other rows.
   - `options`: option names in order of first appearance (Option 1 → 2 → 3); each option's values in order
     of first appearance. An option name in a different column on another row (Size in Option 1 on one row,
     in Option 2 on another) is matched by `nameKey`, so the column order of the options is free.
   - `displayType` and `swatchHex` come from the category's template, by `nameKey`
     (`applyTemplateSpelling` also fixes the spelling, e.g. `red` → `Red`). Otherwise `syncCatalog` falls back to
     `"buttons"` (`saveProduct.ts:154`), so a "Color" option outside a template would get buttons and no
     swatches. To avoid that, port the FE's `suggestDisplayType` / `swatchFor` (`catalog-editor.ts`) to the BE
     (e.g. "Color"/"Colour" → swatch, with the hex from the colour name when known).
   - `variants`: one per row, `values: { [optionName]: value }`.
   - A product without options → a single row, no option columns, and `stock` is set instead of `variants`
     (the pre-variants shape that `createProductSchema` accepts).
   - `locate(path)` maps Zod paths back to the sheet: `variants.i.*` → that row; `options.j.*` → the
     first row with that option; `options.j.values.k` → the first row with that value; product fields → the first row.
3. `createProductSchema.safeParse(doc)`: gives the shape checks **and** `catalogProblems` (duplicate values,
   combinations, SKUs within the product), mapped with `problemsFromZod` + `locate`.

### 7.3 Checks across the file and against the DB (`validateImport`)
- Category name unknown → problem ("Unknown category 'Shoess'").
  An inactive category → problem ("Category 'X' is inactive").
- The same SKU in two products in the file → problem on both rows.
- SKU already used in the DB → problem `"SKU already used by 'Product name'"`. (One query:
  `ProductVariant.findAll({ where: { sku: allSkus } })`, compared case-insensitively as the unique index is.)
- **Product already exists** (same name, case-insensitive, in the same category) → **warning**, not a
  problem. The dry run lists them, and the dialog offers "Skip products that already exist" (`skipExisting=true`),
  so uploading the same file twice does not create duplicates. Without that option they are created anyway.
  Warnings come back in `problems` with `severity: "warning"`; only `"error"` blocks the import.
- Limits (D6): over 200 products or 5 000 rows → a single problem, nothing else is checked.

### 7.4 Apply
- `POST /app/admin/products/import?dryRun=&skipExisting=` (`importLimiter`, `upload`).
- Change `createProduct(doc)` in `saveProduct.ts` to `createProduct(doc, outer?: Transaction)`. With `outer`
  it runs inside that transaction instead of opening its own (`sequelize.transaction({ transaction: outer }, …)`
  or pass `t` through). The existing callers do not change.
- One transaction for the whole file (D5). Products are created in file order. `mapSaveError` / `ConflictError`
  (e.g. an SKU taken by a race with another admin) → roll back everything, and report the problem on the row of
  that product.
- Result: `{ created: [{ id, name, variants }], skipped: [{ key, name, reason: "exists" }] }`.
- Time: about 200 products × ~15 queries takes a few seconds. The POST has no FE timeout (only GETs do);
  the dialog shows a progress spinner. If it proves slow in testing, batch the `ProductOptionValue` /
  `ProductVariant` inserts for new products (there is nothing to diff for a new product).

### 7.5 FE (`admin/products/`)
- The header gets a split button **"New Product"** → *New product* (form, as today) / *Import from Excel*.
- Import dialog with an extra step 1: choose a category for the template (optional dropdown) →
  *Download template*.
- The preview lists the products to create (name, category, number of variants, total stock) and the
  "already exists" warnings with the *skip existing* checkbox.
- After the import: reload the list, sorted by *created* descending, and a toast "12 products created".
  Products created inactive because they have no stock are pointed out ("3 were created inactive: no stock").

### 7.6 Tests
- `productImport.test.ts`: grouping; conflicting product fields on later rows; options in different
  columns on different rows; template spelling / swatch; the product without options; `locate` for each kind
  of Zod path; every `catalogProblems` rule surfacing on the right row.
- `validateImport` with the DB mocked: unknown / inactive category, SKU within the file and in the DB,
  existing products with and without `skipExisting`, limits.
- Apply: all or nothing (the 3rd of 5 products fails → nothing is written).
- Template round trip: download the template → fill the Example rows in → import → no problems.

---

---

## Phase 8 — Fix import problems in the app

Asked for by the user after testing Phase 7. Today, when "Check file" finds problems, the admin goes back to Excel,
fixes, saves, uploads and checks again, often several times. Phase 8 lets them fix the rows **in the admin panel**:
an editable table with the problems on the cells, checked as they type, imported from there.

Built for the **products import** first. The editor is generic (configured per import), so the stock sheet and the
promotion-code list can use it later (8.9).

### 8.0 Decisions (the assistant's recommendations; the user liked the ideas and did not choose otherwise)
| # | Question | Decision |
|---|---|---|
| E1 | Order | **Step A** (the editor: table, checks, re-check, import, "problems only", drafts) first, then **Step B** (one-click fixes, apply to many, leave out / remove, download corrected file). Each step is shippable on its own. |
| E2 | Leaving products out | **Allowed.** "Don't import this product" leaves it out of the import; the rest is still all or nothing. Left-out products stay in the draft (greyed) to include again. |
| E3 | Generic editor | **Yes.** One `import-editor` component, configured per import. Products in Phase 8; stock and codes later (8.9). |
| E4 | Source of truth | **The server.** The browser checks only simple field rules for instant feedback; the full check (DB, whole file) runs on the server with exactly the code the file import uses. If they disagree, the server wins. |
| E5 | Drafts | **In the browser** (`localStorage`), per browser and admin. No server-side draft table. |
| E6 | Editing the structure | Cells can be edited, rows (variants) can be **removed**, products left out. **No adding rows** in the editor (that stays Excel's job); possible later. |

### 8.1 The flow (what the admin sees)
1. Upload the file in the import dialog -> **Check file**.
2. If there are problems (or warnings), the dialog shows **Fix in the app** next to the problem list.
3. A full-screen editor opens with the rows of the file:
   - toolbar: file name, "3 errors · 1 warning", filter **Problems only / All rows**, **Re-check**, **Download corrected file**
     (Step B), **Cancel**, **Import** (enabled when there are no errors);
   - the table: one row per sheet row, grouped by product (a product header line: key, name, "4 variants", and
     "Don't import this product" in Step B); the original Excel row number in the first column;
   - cells with a problem: red outline + the message under the cell (amber for warnings); problems without a column
     (e.g. "Too many products") in a banner above the table;
   - Step B: a **fix** button next to a message where there is a suggestion ("Use Clothing", "Change to 120", ...).
4. Editing a cell clears its red outline as soon as the browser rules pass (8.4); ~0.8 s after the last edit the server
   re-checks **all** rows (8.3) and the problems are replaced by the new ones.
5. **Import** sends the corrected rows; on success the editor closes, the list reloads (newest first) and the toast shows
   "N products created", as the file import does.
6. Closing the editor keeps the edits as a draft (8.6); the products page then shows a banner
   "You have an unfinished import of 01-new-collection.xlsx (saved 14:32): Continue · Discard".

### 8.2 Backend: import from rows (JSON) as well as from a file
Refactor `services/catalog/productImport.ts` so the file is only the way in:
- `readProductRows(buffer) -> { sheet, rows: SheetRow[], problems }` (kind check, sheet choice, `readSheet`): what
  `importProductsFile` does today before grouping.
- `checkProductRows(sheet, rows, readProblems, options) -> ProductsImportResult`: everything after it (grouping, building,
  existing products, SKUs, summary, and the import when `dryRun` is false). `importProductsFile` = the two in a row,
  so the file import does not change.
- The **check response of the file import** also returns the rows it read, so the editor can open without re-reading
  the file: `rows: { rowNumber, values }[]` (only `values` of the columns the import reads; dates as ISO strings).
  At most 5000 rows (the file limit). The response of an **import** does not include them.

**New route** `POST /app/admin/products/import/rows?dryRun=&skipExisting=&createInactive=` (JSON):
```ts
// validation/import.schemas.ts
const cell = z.union([z.string().max(10_000), z.number().finite(), z.boolean(), z.null()]);
export const productRowsBody = z.strictObject({
    sheet: z.string().max(100).default("Products"),
    rows: z.array(z.strictObject({
        rowNumber: z.number().int().min(2).max(1_000_000),
        values: z.record(z.enum(PRODUCT_SHEET_KEYS), cell), // only the known columns
    })).max(MAX_IMPORT_ROWS),
});
```
- Values go through the **same conversion** as Excel cells (`convert(kind, raw)` of `lib/excel/read.ts`): "12" for a
  number column, "yes" for a bool column, trimming. A wrong type becomes a normal row problem, not a 400.
- Then `checkProductRows(...)`: same grouping, same `buildProduct`, same DB checks, same all-or-nothing import.
- Row numbers are the original Excel rows (kept by the editor), so messages keep pointing at the file.
- **Body size:** `app.use(express.json())` has the default 100 KB limit; 5000 rows are about 2–3 MB. Mount
  `express.json({ limit: "6mb" })` for this path in `app.ts` **before** the global parser (body-parser skips a body that
  was already read, checked in `body-parser/lib/read.js`). All other routes keep 100 KB.
- **Rate limit:** the editor re-checks automatically; the import limiter (60 / 10 min) is too low for that. New
  `importCheckLimiter`: 300 / 10 min per admin for `dryRun=true`; imports (`dryRun=false`) keep `importLimiter`.
- Logging: as the file import (`excel.import`, kind `products`, `source: "editor"`), never the values.

### 8.3 Re-checking (server)
- The FE sends **all** rows on every re-check (not only the edited one): problems across products (a SKU used twice,
  "already exists", limits) depend on the whole set. Left-out products (E2) are not sent.
- Debounce 800 ms after the last edit; `switchMap` cancels a re-check still running; every request carries a version
  number and a reply for an older version is ignored.
- Cost: 5000 rows = a handful of queries (categories, templates of the used categories, existing names, SKUs): well under
  a second. Without a change since the last check, no request.
- While a re-check runs, **Import** is disabled and the toolbar shows "Checking...".

### 8.4 Browser checks (instant)
`admin/products/import-editor/product-row-rules.ts`: pure functions per column, the simple rules of `product.schemas.ts`
and `productImport.ts`, **kept in step with the backend** (a spec compares them with sample values):
| Column | Rule (message as the server's) |
|---|---|
| Product key | required |
| Name / Description / Category / Supply price / Margin % / Image URL | required on a product's first row; Name <= 255, Description <= 10000 |
| Supply price, Variant supply price | number, 0.01 – 99,999,999.99 |
| Margin %, Variant margin % | number, 0 – 999.99 |
| Stock | whole number >= 0, required |
| Image URL, Variant image URL | "must be a link starting with http:// or https://" |
| SKU | letters, digits, . _ - ; max 64 |
| Active, Variant active | Yes / No |
| Option N / Value N | both or neither |
Cross-row rules (same combination twice, SKU used twice, "differs from the first row") are left to the server (8.3).
The cell's server problem is hidden as soon as the admin edits that cell, and comes back if the next re-check still
reports it.

### 8.5 The generic editor (FE)
`admin/shared/import-editor/` — `ImportEditorComponent`, full-screen `p-dialog` (`[maximizable]`, opens maximised):
```ts
interface EditorColumn {
    key: string; header: string; width?: string;
    editor: "text" | "number" | "select" | "yesno" | "readonly";
    options?: { label: string; value: string }[];   // select (e.g. categories)
    suggestions?: string[];                          // text with an autocomplete (e.g. template values), Step B
    validate?: (value: unknown, row: EditorRow, ctx: RuleContext) => string | null; // 8.4
}
interface ImportEditorConfig {
    title: string; fileName: string;
    columns: EditorColumn[];
    groupBy?: string;                                // "productKey": product header lines
    check: (rows: EditorRow[]) => Observable<ImportResult>;   // dryRun = true
    import: (rows: EditorRow[]) => Observable<ImportResult>;  // dryRun = false
    describe?: (r: ImportResult) => string[]; details?: (r: ImportResult) => ImportDetails | null; // as the dialog
    draftKey: string;                                // localStorage key (8.6)
}
```
- Table: PrimeNG `p-table` with `pEditableColumn` / `p-cellEditor` (cell editing, Enter / Tab to move on),
  **`[virtualScroll]`** with a fixed row height so 5000 rows stay fast, frozen first columns (row number, product key),
  horizontal scroll for the 20 columns.
- **Problems only** (default when there are errors): the rows with a problem **and** the other rows of their products
  (a product is fixed as a whole). Counter "Showing 12 of 461 rows". "All rows" shows everything.
- Keyboard: Enter edits / confirms, Esc cancels the edit, "Next problem" / "Previous problem" buttons (and Alt+Down / Up)
  jump to the next cell with a problem.
- State (`ImportEditorState`, plain class, unit-tested without Angular): rows, edits, excluded products, removed rows,
  version, last server result, browser problems; `problemsFor(row, column)`, `visibleRows(filter)`, `dirty`.
- The import dialog (Phase 0) gets an output `fixInApp` and shows the button when the check has rows (`result.rows`)
  and problems; the products page opens the editor with the rows, the file name and the dialog's options
  (inactive / skip existing: also shown, and changeable, in the editor's toolbar).

### 8.6 Drafts (Step A)
- `localStorage["vendo.importDraft.products"] = { version: 1, fileName, savedAt, options, rows, excluded, removed }`,
  saved 1 s after every change (and on close). Products contain no personal data.
- A draft is deleted after a successful import, on **Discard**, and when a **new** file is checked ("Replace the
  unfinished import of X?" — PrimeNG dialog).
- Size guard: above ~4 MB (localStorage is ~5 MB per site) the draft is not kept and the editor says so.
- On the products page: the banner (8.1 step 6); **Continue** opens the editor from the draft and re-checks at once
  (the shop may have changed: a SKU taken meanwhile).

### 8.7 Step B — fixes, apply to many, leave out, download
**Fix suggestions from the server.** `RowProblem` gets two optional fields (backwards compatible):
```ts
code?: "UNKNOWN_CATEGORY" | "LOW_MARGIN" | "SKU_TAKEN" | "SKU_REPEATED" | "DIFFERS_FROM_FIRST_ROW" | "ALREADY_EXISTS" | ...;
fix?: { label: string; changes: { row: number; column: string /* key */; value: string | number | boolean | null }[] };
```
| Problem | Fix offered | Computed |
|---|---|---|
| Unknown category "Clothingg" | "Use **Clothing** (4 rows)" | closest category by name (Levenshtein distance <= 3 or same words), every row of the file with that value |
| Margin 1.2% (warning) | "Change to **120**" | x 100, that cell |
| SKU already used / used twice | "Use **TST-HOOD-BLK-S-2**" | first free suffix against the DB and the file |
| Name differs from the first row | "Use the first row's value" / "Clear it" | that cell |
| Option N without value (or the reverse) | "Clear Option N" | that cell |
| Already exists (warning) | "Don't import this product" | leaves the product out (E2) |
- **Apply to many:** after editing a cell whose old value also appears in other rows of the same column (e.g. a category,
  an option name), a small bar offers "Change the other 5 'Clothingg' to 'Clothing'".
- **Leave a product out / remove a row:** on the product header "Don't import this product" (greyed, "Include again");
  per row "Remove this row" (e.g. a repeated combination). Both are part of the draft and are not sent to the server.
- **Download corrected file:** `POST /app/admin/products/import/rows/xlsx` (same body) returns the products template
  (same layout, Meta, dropdowns for the categories) filled with the current rows; left-out products and removed rows
  are not in it. Filename `<original>-corrected.xlsx`.

### 8.8 Files
**BE:** `services/catalog/productImport.ts` (split: `readProductRows`, `checkProductRows`; fixes in Step B),
`services/catalog/importFixes.ts` (Step B: closest category, free SKU), `validation/import.schemas.ts`,
`controllers/admin/admin-products.controller.ts` (`checkProductRowsHandler`, `correctedFile`), routes, `app.ts`
(6 MB parser for the rows route), `rateLimit.middleware.ts` (`importCheckLimiter`).
**FE:** `admin/shared/import-editor/` (component, state class, styles), `admin/products/import-editor/`
(`product-editor-config.ts`, `product-row-rules.ts`), `admin/models/import.models.ts` (`rows` on `ImportResult`,
`code` / `fix` on `RowProblem`), import dialog (`fixInApp` output), products page (editor, draft banner),
`admin-products.service.ts` (`checkProductRows`, `importProductRows`, `correctedFile`).

### 8.9 Later: stock sheet and promotion codes (not in Phase 8)
The same editor with another config: stock (columns Variant ID / SKU / Product (readonly) / Add / remove / Set stock to;
fixes "clear one of the two", "use the current stock"); codes (one Email column; fix "remove this row"). Each needs a
`/rows` route like 8.2. Codes contain e-mails: their drafts in `sessionStorage` (gone when the tab closes), not
`localStorage`.

### 8.10 Tests
- **BE:** `checkProductRows` gives the same result for a file and for the same rows as JSON (a test builds both from
  the Phase 7 test files); the JSON schema (unknown column, a 20 000-character cell, 5001 rows -> 400); string / number
  / bool conversion as for Excel cells; the 6 MB limit applies only to the rows route (a 200 KB body elsewhere -> 413);
  `importCheckLimiter` vs `importLimiter`; Step B: fix suggestions (closest category, free SKU against DB and file,
  margin x 100) and the corrected file (round trip: download -> import -> same result).
- **FE:** `ImportEditorState` (edit, problems replaced by a newer check, an older reply ignored, problems-only filter
  keeps whole products, leave out / remove, dirty); `product-row-rules` (each rule, and the same message as the server
  for a set of sample values); draft save / restore / discard / size guard; the editor component (a red cell, edit ->
  outline gone, Import disabled while checking or with errors); the dialog's "Fix in the app" button.
- **Manual (the user's test files):** 03-errors.xlsx -> Fix in the app -> fix every problem in the table (Step B: with the
  fix buttons) -> Import works; 04 after 01 -> "Don't import this product" on the hoodie -> only the belt; a 461-row file
  stays smooth (virtual scroll); close the editor mid-way -> banner -> Continue -> edits are there.

### 8.11 Out of scope for Phase 8
Adding rows or products in the editor; editing option templates or categories from the editor; server-side drafts
(shared between admins or devices); undo history beyond the current cell edit.

## Routes summary

| Method | Path (under `/app/admin`) | Phase |
|---|---|---|
| GET | `/orders/export` | 1 |
| GET | `/analytics/export` | 2 |
| GET | `/users/customers/export` | 3 |
| GET | `/products/export` | 4 |
| GET | `/products/stock/export` | 5 |
| POST | `/products/stock/import` | 5 |
| GET | `/promotions/:id/codes/export` | 6 |
| GET | `/promotions/:id/codes/template` | 6 |
| POST | `/promotions/:id/codes/import` | 6 |
| GET | `/products/import/template` | 7 |
| POST | `/products/import` | 7 |
| POST | `/products/import/rows` (JSON, 6 MB) | 8 |
| POST | `/products/import/rows/xlsx` (JSON -> corrected file) | 8 (Step B) |

All of them sit behind the existing `authenticate + requireRole(Admin)` in `routes/admin/index.ts`.
**Route order**: the static `export` / `stock` / `import` paths go **before** `/:productId`, `/:id`.

## New and changed files (overview)

**BE, new:** `lib/excel/{columns,write,read,zodToRows}.ts` (+ tests), `middlewares/upload.middleware.ts`,
`services/admin/{ordersQuery,customersQuery,productsQuery}.ts`, `services/analytics.service.ts`,
`services/catalog/{productSheet,productImport,stockImport}.ts`, `services/promotions/codesImport.ts`,
`controllers/admin/admin-excel.controller.ts` (or the export handlers in each existing controller;
prefer each controller, to match the current layout), `validation/excel.schemas.ts`.

**BE, changed:** `app.ts` (CORS `exposedHeaders`), `rateLimit.middleware.ts`, the admin routes and controllers of
orders / analytics / users / products / promotions, `saveProduct.ts` (`createProduct(doc, outer?)`),
`aggregates.ts` (`deactivateSoldOut`), `adminPromotions.service.ts` (`listCodes` all / `issuedSince`,
`issueCodes` transaction), `query.schemas.ts` (`analyticsQuery`).

**FE, new:** `shared/utils/download.ts` (+ spec), `admin/shared/export-button/`, `admin/shared/import-dialog/`,
`admin/models/import.models.ts` (`RowProblem`, `ImportResult<T>`).
**FE, changed:** `shared/errors/failure.ts` + `api-failure.interceptor.ts` (`longRead`), the services and
page components of orders, analytics, users, products and promotion detail.

## Out of scope (possible follow-ups)
- Bulk **edit** of products by re-importing the catalog export (Phase 4's format is ready for it).
- Size guides from Excel (#8), dashboard exports (#9), customer order history (#10).
- Scheduled or emailed reports; CSV output; charts inside the workbook (ExcelJS cannot make them).
- Background jobs for imports bigger than the D6 limits.

## Manual test checklist (per phase, before marking it done)
- Open the file in **Excel and LibreOffice**: headers, number and date formats, frozen header, filters,
  dropdowns and locked cells (templates).
- Each export gives the same numbers as its screen with the same filters.
- Imports: a valid file → dry run OK → import → data correct. A file with mistakes → every problem on the
  right row and column, nothing written. A non-xlsx file, a file over 5 MB, the wrong template kind.
- A request without the admin role → 401/403.

---

## Progress

### Phases 0 + 1 (session 1)
Built as planned, with these details and deviations:
- **Dependencies:** `exceljs@4.4.0`, `multer@2.5.0`, `@types/multer`. `npm audit` could not run in the session
  (the package mirror has no audit endpoint): run it once on the normal registry.
- **BE `lib/excel/`:** `columns.ts`, `write.ts` (`addSheet` works for in-memory and streamed workbooks;
  `sendWorkbook`, `streamWorkbook`, `addListsSheet`, `addTemplateHelp`, `protectExceptEditable`, `addMetaSheet`),
  `read.ts` (`readWorkbook`, `readSheet`, `convert`, `fileKindOf`, `RowProblem`), `zodToRows.ts`
  (`problemsFromZod`, `sortAndCap`, `hasErrors`). Downloads also send `Cache-Control: no-store`.
- **`middlewares/upload.middleware.ts`:** `uploadXlsx`, `importQuery`, `isDryRun`. Not used by a route yet (first user: Phase 5).
- **Rate limits:** `exportLimiter` (30 / 10 min per admin), `importLimiter` (60 / 10 min per admin).
- **Log fields** added to the whitelist: `kind`, `rows`, `problems`, `dryRun`. Exports log
  `{ event: "excel.export", kind, rows }` (the admin's `userId` comes from the request context).
- **Orders:** `services/admin/ordersQuery.ts` (`buildOrdersFilter`, used by the list and the export) and
  `services/admin/ordersExport.ts`. `GET /app/admin/orders/export`. Change to the list: the sort now has
  `o.id` as a tie-breaker (orders with the same total / status no longer swap between pages).
  The export reads the matching ids once up front (so orders placed meanwhile cannot shift the batches),
  then writes "Orders" and "Order lines" in chunks of 1 000.
- **FE:** `longRead()` (120 s timeout) in `failure.ts` + the interceptor; `shared/utils/download.ts`;
  `admin/shared/export-button/`; `admin/shared/import-dialog/` (not used by a page yet) + `admin/models/import.models.ts`.
  The orders export uses the filters of the **last load** (status and dates only apply on "Apply"), not the
  filter bar's unapplied values.
- **Tests:** BE 491 pass (new: `lib/excel/excel.test.ts`, `upload.middleware.test.ts`,
  `services/admin/ordersQuery.test.ts`, orders-export block in `app.test.ts`). FE 62 pass (new:
  `download.spec.ts`, `import-dialog.spec.ts`, long-read cases in `failure.spec.ts`).
- **Checked against the real database** (on a second backend instance): 148 orders / 418 lines, totals equal to
  the DB sums; filtered export = the list's rows in the same order; the file opens in LibreOffice.
  Not yet checked: clicking the button in the browser (the running backend needs a restart for the new route),
  and orders with a discount on real data (the seed has none; covered by tests).

### Phase 2 (session 1)
- **`services/analytics.service.ts`:** the SQL of `admin-analytics.controller.ts`, moved unchanged:
  `getTimeseries(range, groupBy)`, `getBreakdown(range, { full })`. The chart limits (10 / 10 / 20) are now
  replacements (`LIMIT :products`); `full: true` leaves the LIMIT out. Checked on the real DB: the JSON of both
  endpoints is byte-identical to the old code for day / week / month / quarter and two breakdown ranges.
- **Validation:** `analyticsQuery` / `analyticsBreakdownQuery` in `query.schemas.ts` (required, `YYYY-MM-DD`,
  a real date, start <= end, `groupBy` enum, default month), used by all three routes. Replaces the
  hand-written checks (the old code accepted any date text). One difference: `groupBy=` (empty) is now a 400
  instead of "month"; the FE always sends a value.
- **`services/analyticsExport.ts`:** `buildAnalyticsWorkbook()` (in memory, `sendWorkbook`). Sheets: Summary, Over
  time, Orders by status, Categories (from the margin query, which has revenue, profit and margin for every
  category), Products, Countries, Discount codes. Lists sorted by revenue. Weeks written as `2025-W44`.
  Margin % and average order value are empty (not 0) when there is nothing to divide by.
- **`lib/excel`:** new cell kind `any` (mixed values, e.g. the Summary's Value column); `SheetWriter.add()`
  returns the row, so single cells can get their own number format.
- **FE:** Export button on the Analytics page (disabled while the charts load), with the range and grouping
  the charts show.
- **Tests:** BE 514 pass (new: `services/analyticsExport.test.ts`, analytics block in `app.test.ts`); FE 62 pass.
- **Real DB:** every sheet sums to the same revenue (26,787.60 = the DB total); 25 categories / 102 products /
  18 countries (the charts: 10 / 10 / 18). Opens in LibreOffice.
- **Fixed (pre-existing bug, on request):** `fmtDate()` in `analytics.component.ts` and `toISODate()` in
  `orders.component.ts` used `toISOString()` on local-midnight dates, so east of UTC the dates were sent a day
  early (analytics: the start; orders: both ends of the date filter). Both now use
  `shared/utils/local-date.ts` → `localIsoDate()` (+ spec). FE tests pass with `TZ=Europe/Berlin` and
  `TZ=America/New_York`. The `toISOString()` calls in the banner and promotion forms are timestamps and stay.

### Phase 3 (session 1)
- **D10 confirmed by the user** and applied to the list too. On the real data it changed 4 customers
  (1,198.25 in total, all from 8 cancelled orders). "Orders" still counts every order; the export adds "Paid orders".
  The list's "Total Spent" header has a tooltip saying what it counts.
- **`services/admin/customersQuery.ts`:** `buildCustomersFilter` (search, sort, `u.id` tie-breaker) and
  `CUSTOMER_TOTALS_SQL` (the per-customer numbers), used by the list and the export.
- **`services/admin/customersExport.ts`:** `GET /app/admin/users/customers/export` (streamed, 50 000 cap). Columns:
  Customer ID, Email, Joined (UTC), Orders, Paid orders, Total spent, Average order (per paid order),
  Last order (UTC), Codes held (personal codes not used and not expired, as the analytics "Active" counter).
- **Privacy:** the FE asks for confirmation before downloading: a PrimeNG `p-dialog` in the export button
  (`confirmHeader` + `confirmMessage`; changed from the browser's `confirm()` on the user's request); the
  download is logged (kind, rows, admin) without the search; `Cache-Control: no-store`.
- **Tests:** BE 522 pass (new: `customersQuery.test.ts`, customers block in `app.test.ts`, incl. "no column
  beyond the nine listed"); FE 67 pass (new: `export-button.spec.ts`, incl. the dialog rendered, and `confirm()` never called).
- **Real DB:** 52 customers, same order and same "Total spent" as the list; the sum (26,787.60) equals the
  paid-order total and the Analytics revenue; 140 paid / 148 orders; 12 codes held = DB.

### Phase 4 (session 1)
- **`services/admin/productsQuery.ts`:** `buildAdminProductsQuery` (filters moved unchanged out of
  `getAdminProducts`, incl. the variant-stock `EXISTS` filters; `SOLD_OUT_VARIANTS` moved along) + `id` tie-breaker.
  `app.test.ts` expected the old one-column sort; updated.
- **`services/catalog/productSheet.ts`:** `PRODUCT_SHEET_COLUMNS` (the layout Phase 7's template will use:
  Product key … Variant active) and `CATALOG_EXPORT_COLUMNS` (Product ID, Variant ID + those + Final price,
  Rating, Reviews, Created, Updated). The export's Product key is the product ID.
- **`services/admin/productsExport.ts`:** `GET /app/admin/products/export` (streamed, not capped). Ids up front in
  list order, then batches of 200 products: 1 model query for the products + 2 SQL queries for the variants
  and their option values (not `loadProductOptions` per product). Archived variants left out.
  Sheets: **Products** (one row per variant), then **Summary** (filters in words, products, variants, units,
  stock value at cost and at price). The Summary comes second because a streamed workbook is written sheet by
  sheet and the totals are only known at the end.
- **`lib/excel/write.ts`:** `SheetWriter.add(row, style?)`: the callback runs before a streamed row is written
  (the Summary's per-cell number formats).
- **FE:** Export button next to "New Product", with the filters of the last load (most filters apply on "Apply").
- **Grouping (asked for by the user, option 1 of 3):** every other product's rows are shaded light blue
  (`BAND_FILL` #E6EEF8, distinct from the grey header), so the variants of a product read as one group.
  `createBander()` in `lib/excel/write.ts` (reusable: the Phase 5 stock sheet). Formatting only: it moves with
  the rows when sorted and does not affect imports. Not done: separator lines, Excel outline (collapsible) groups.
- **Tests:** BE 537 pass (new: `productsQuery.test.ts`, `productsExport.test.ts`, products block in `app.test.ts`, banding);
  FE 67 pass. Lint now clean on `admin-products.controller.ts` (its old `any` moved to the query builder, marked).
- **Real DB:** 211 products / 461 variant rows / 13,669 units / stock value 307,698.00 at cost and 635,947.85
  at price, all equal to the DB; two filtered exports (30 and 17 products) = the list's products in the same order.
  Clicked in the running app: the file downloads.

### Phase 5 (session 1)
- **Export** `GET /app/admin/products/stock/export` (the list's filters, or `ids` = the selection, max 1000):
  `services/catalog/stockSheet.ts`. In memory (template features). Sheets: **Stock** (Variant ID, Product ID,
  Product, Category, Variant, SKU, Product active, Variant active, Stock at export, New stock), **Instructions**,
  hidden **Meta** (`vendo.stock.v1`, exportedAt). Protected: only New stock is unlocked; Excel accepts only whole
  numbers >= 0 there (`ColumnDef.min`); its header is highlighted; products banded as in Phase 4.
  Over 10 000 variants -> 400 (such a file could not be imported).
- **Import** `POST /app/admin/products/stock/import?dryRun=&force=` (`importLimiter` -> query check -> `uploadXlsx`):
  `services/catalog/stockImport.ts`. `planStock()` is pure (all row rules); `applyStock()` runs ONE transaction:
  lock the variants `FOR UPDATE` in id order (as checkout) -> check "changed since the export" again -> one
  `UPDATE ... CASE` per 500 rows -> `recomputeProductAggregates` -> `deactivateSoldOut` -> summary.
  **The dry run runs the same transaction and rolls it back**, so the check's summary (products becoming inactive,
  inactive products getting stock, variants going to 0 that are in carts) is exactly what the import does.
  A file without Meta (made by hand) is accepted: first visible sheet, match by SKU, no "changed" check without
  "Stock at export". Another Vendo file kind -> 400 `WRONG_FILE_KIND`. 200 for checks and successful imports,
  422 for an import with problems (nothing written).
- **`deactivateSoldOut()`** in `aggregates.ts`: the "active only with stock" rule, now shared by checkout
  (`takeStock`, behaviour unchanged) and the import; returns the deactivated products.
- **`lib/excel`:** `ColumnDef.min` (whole-number rule), `ColumnDef.requiredHeader` (header required, cells may be
  blank), `addTemplateHelp(..., { rows })` (rules cover all data rows).
- **FE:** "Stock" menu on Products (download: the selection if any, else the filters; upload: the import dialog with
  the "Overwrite even if the stock changed since the export" checkbox); `stock-import-summary.ts` (wording).
- **Bug found by the browser test and fixed:** `auth.interceptor.ts` forced `Content-Type: application/json` on
  every request, which broke file uploads ("Invalid JSON in request body"). It now leaves FormData requests alone
  (+ `auth.interceptor.spec.ts`).
- **Tests:** BE 564 pass (new: `stockImport.test.ts` 20, `aggregates.test.ts`, stock block in `app.test.ts`;
  `stock.test.ts` adjusted to the shared rule); FE 73 pass (new: `stock-import-summary.spec.ts`,
  `auth.interceptor.spec.ts`).
- **Real data, without touching it:** a copy of the DB in a temporary MariaDB (scratchpad) + a test backend
  with dummy Stripe/e-mail keys. Check -> copy unchanged; a sale between download and upload -> 422, nothing
  written; with overwrite -> written exactly, product total recomputed (61), Smart Watch (0 left) inactive;
  other Vendo file and a renamed CSV -> 400; hand-made SKU sheet works. In the real app (real DB): menu,
  download, upload and "Check file" work; the real DB was verified unchanged afterwards. "Import" was not
  pressed against the real database.

### Phase 5 follow-up: "Add / remove" and "Set stock to" (session 1, after user testing)
- **Why:** the user typed 20 in "New stock" meaning "20 arrived"; the import set the stock to 20 (it was 60).
  Decided with the user: two columns, one per row, both filled is refused (no silent precedence).
  Left as it is at the user's choice so far: P211 (variant 461) is at 20.
- **Sheet (`vendo.stock.v2`):** "New stock" replaced by **Add / remove** (+20 / -2, added to the stock at the
  moment of the import) and **Set stock to** (>= 0, replaces it). Excel: a custom rule per column (whole number,
  and the other column of the row empty) + conditional formatting that turns a row red when both are filled
  (validation does not apply to pasted values). Both headers highlighted. New Instructions. Meta has a
  `sheetId` (UUID) per download.
- **Import:** both filled -> error. Add: result < 0 -> error; stock changed since the export -> warning only (the
  amount is added to the stock as it is when the import runs; re-checked under the lock, incl. < 0). Set: as
  before ("changed since the export" -> error unless `force`). Files with the old "New stock" header (v1) still
  work as Set (`ColumnDef.aliases`).
- **Once only for additions:** new table **`StockSheetImports`** (`sheetId` PK, importedBy, changes, timestamps;
  `models/stockSheetImport.model.ts`). A sheet with Add / remove values is recorded in the import's
  transaction; importing it again is refused ("already imported on ... (UTC)"); two imports at the same moment:
  the second fails on the primary key and rolls back. Sheets with only Set values are not recorded (re-import is
  harmless). **The table was created in the user's DB with a one-off `StockSheetImport.sync()` (only this
  table; the DB runs without DB_SYNC).** Other environments: boot once with `DB_SYNC=true`, or create it the same way.
- **Check shows every change:** `summary.lines` (row, SKU, product, variant, from -> to; max 1000) + `added` / `set`
  counts. FE: the import dialog got an optional details table (`ImportDetails`), the stock page shows
  "20 -> 40 (+20)", "6 -> 4 (-2)", "5 -> 9 (set)".
- **lib/excel:** `ColumnDef.aliases`, `readSheet().found`, `metaValue()`, `addCellRule()`, `highlightRowsWhen()`.
- **Tests:** BE 574 pass (stockImport.test.ts rewritten: 30 tests); FE 75 pass.
- **Checked on a DB copy (temporary MariaDB):** +20 / -2 / set 9 -> exactly written; the same sheet again ->
  refused; both columns -> refused; the red row renders in LibreOffice. Real DB: table created (21 -> 22 tables),
  "Check file" in the browser lists the changes, real data verified unchanged; Import not pressed on the real DB.

### Phase 6 (session 1)
- **Decision (recommended default, user did not choose otherwise):** a malformed e-mail is an error (blocks the
  import); no account, an admin account and a repeated e-mail are warnings (skipped, listed); customers who
  already hold a usable code are skipped and counted (not listed: re-uploading a list is normal).
- **`adminPromotions.service.ts`:** `listCodes` split into `codesFilter()` / `CODE_COLUMNS_SQL` / `toCodeView()`
  (behaviour unchanged) + `allCodes(id, filters, max)` (no paging; new filter `issuedSince`); `codeHolders()` pulled
  out of `issueCodes` (the "already has a usable code" rule, shared with the import).
- **`services/promotions/codesExcel.ts`:** export (`Codes` sheet: Code, Customer email, Issued, Expires, Status,
  Uses, Last order ID, Discount), template (`Customers` sheet with one `Email` column, Instructions, Meta
  `vendo.promo-codes.v1`), import (max 5000 e-mails; trimmed + case-insensitive; the customers export can be
  uploaded as it is). Apply = the existing `issueCodes()` (one transaction; checks the holders again), then
  `issuedSince` (the start of the import, whole second) so the FE can download exactly the new codes.
  No e-mail is sent (as with the Issue codes button): customers see the codes in My Discounts.
- **Routes:** `GET /:id/codes/export?search&status&issuedSince`, `GET /:id/codes/template`,
  `POST /:id/codes/import?dryRun` (limiters; promotion must have personal codes and not be archived: 409;
  unknown promotion: 404).
- **FE (promotion detail, codes card):** "Export codes" (confirmation dialog: e-mails), "Import from Excel" (the
  import dialog with the template; after the import a "Download the N issued codes" button).
- **Tests:** BE 587 pass (new: `codesExcel.test.ts` 9, promotion block in `app.test.ts` 4); FE 78 pass.
- **Checked on a DB copy:** promotion "Welcome offer": a broken address blocks; fixed list -> 3 issued (12 -> 15),
  alice skipped (has one), no-account / admin / repeated listed; "download issued codes" = exactly those 3;
  the same list again -> 0 issued; a shared promotion -> 409; the stock sheet -> 400. Real DB: export, template
  and "Check file" in the browser; code count verified unchanged (15). Import not pressed on the real database.

### Phase 7 (session 1)
- **Decisions (confirmed by the user):** all or nothing; "Create all products as inactive" ticked by default;
  Image URL required (as the form); at most 200 products / 5000 rows per file.
- **`saveProduct.createProduct(doc, outer?)`:** can run inside the import's transaction (callers unchanged).
- **`services/catalog/optionDefaults.ts`:** `suggestDisplayType` / `swatchFor`, ported from the FE's `catalog-editor.ts`
  (keep the two in step).
- **`services/catalog/productImport.ts`:** `groupRows` (by Product key, case-insensitive), `buildProduct` (pure: product
  fields from the first row, a differing value on later rows is an error; options in first-seen order, `optionKey`
  so Colour = Color; display type / swatches from the category template, else suggested; one variant per row;
  **always options + variants**, also without options, so the single variant keeps its SKU; active -> inactive with a
  warning when asked, without stock, or in an inactive category; margin 0-5% warning ("120%" typed in Excel = 1.2);
  price above the maximum), then `createProductSchema` **and** `catalogProblems` run separately (zod skips the option
  rules while a field is wrong), zod messages in plain words (`friendly`). Across the file / DB: SKU twice in the
  file, SKU already used (names the product), existing product (same name + category) -> warning, or skipped with
  `skipExisting`. Import: `createProduct(doc, t)` for each, one transaction; a save error rolls back all and is
  reported on the product's first row.
- **`services/catalog/productTemplate.ts`:** sheets Products (required headers highlighted, a note per column,
  dropdowns: Category strict (active first), Active / Variant active Yes/No, Option N / Value N **suggestions** from the
  category's templates (`ColumnDef.strictList = false`), Stock whole >= 0), Example (built from the category's
  templates), Instructions, hidden Lists and Meta (`vendo.products.v1`).
- **Routes:** `GET /app/admin/products/import/template?categoryId`, `POST /app/admin/products/import?dryRun&skipExisting&createInactive`.
- **FE:** "New Product" is a split button ("Import from Excel"); the import dialog has a category picker for the
  template (new `templateOptions` content slot), the two options, and a table of the products to create.
- **Tests:** BE 613 pass (new: `productImport.test.ts` 23 incl. a template round trip, products block in
  `app.test.ts`); FE 82 pass.
- **Checked on a DB copy:** "colour / black / size / s" -> Color (swatch, #1f1f1f) / Black / Size (buttons) / S;
  4 variants with their SKUs; prices 39.60-44.00 (a variant's own supply price); aggregates right; both inactive;
  the same file again -> SKU errors + "already exists" warnings, with skip -> nothing created; a file full of
  mistakes -> every problem on its row and column. Real DB: menu, template for Clothing, upload and "Check file"
  in the browser; product count verified unchanged (211). Import not pressed on the real database.
