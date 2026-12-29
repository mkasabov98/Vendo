# 🛒 Vendo - E-Commerce Platform

A full-stack e-commerce application with a customer storefront and a separate admin dashboard. Customers can browse products, manage a cart, apply discount codes, and check out securely via Stripe(Test Mode). Admins manage products, monitor orders, and view sales analytics. The storefront is **fully responsive** and works on mobile as well as desktop, and the platform sends **transactional emails** at every key step of the order lifecycle.

## Tech Stack

| Layer | Technology |
|---|---|
| Frontend | Angular 20, PrimeNG 20 (standalone components) |
| Backend | Node.js, Express 5, TypeScript |
| ORM | Sequelize 6 |
| Database | MySQL |
| Payments | Stripe (payment intents + webhook) |
| Email | Brevo (HTTP API) |
| Auth | JWT (access + refresh tokens) |
| Logging and alerts | Pino, Sentry (optional) |

## Core Features

**Storefront (customer-facing, mobile + desktop)**
- Browse a product catalogue with category sidebar, search, and pagination
- **Product options and variants** (size, colour, …): each combination has its own stock, price and image
- **Filters by option** above the grid (Size ▾, Color ▾): only what is in stock, with live counts
- Product cards with colour dots / sizes, "From $X" prices and a clear Add / Options action
- Product pages with size / colour pickers, a **size guide**, reviews and "More from <category>"
- Cart with live quantity controls, discount codes, and an inactive-item checkout guard
- Stripe checkout flow (delivery address → card stepper)
- User profile: order history, saved delivery addresses, re-order, password/security
- Responsive layout — adapts to phones, tablets, and desktop

**Admin Dashboard**
- KPI cards, order-status breakdown, and low-stock alerts **per variant** ("T-shirt — Red / M: 2 left")
- Product management: full CRUD, bulk operations, soft-delete; options, values and a variant grid per product
  (per-variant stock, price, SKU, image; bulk actions; SKU generation); expandable variant rows in the list
- Order management with status transitions and detail view
- User management (customers + admins) with order drill-down
- Category management, with **option templates** (e.g. Clothing: Color, Size) and **size guides** per category
- Sales analytics with 10 charts, date presets, and grouping

**Transactional Email**
- Welcome email with a personal 10%-off discount code on registration
- Order confirmation with itemized summary after successful payment
- Shipped / Delivered / Cancelled notifications driven by admin status changes

## Logging & Error Alerts

- The backend writes structured logs (Pino). Every request has an id, returned as `X-Request-Id`.
  Passwords, tokens, e-mails and request bodies are kept out of them.
- Errors in payments, background jobs, requests and the browser are reported to Sentry when a DSN is
  configured. Without one nothing is sent.
- When the API fails, users see what happened and a reference number that leads to the log line.

Settings: `LOG_LEVEL`, `LOG_FORMAT`, `SENTRY_DSN`, `SENTRY_ENVIRONMENT` (see `BE/.env.example`).
What to do when an alert arrives: [`LOGGING.md`](LOGGING.md). The backend needs Node 22.12 or newer.

## How It Works (Key Flows)

- **Customer places an order** → pays via Stripe → receives an order-confirmation email, and the order appears in the admin Orders list as *Pending*.
- **Admin updates the order status** (e.g. Pending → Shipped → Delivered, or Cancelled) → the customer automatically receives the matching email for that status.
- **New customer registers** → instantly gets a welcome email containing a single-use 10%-off code (valid 30 days) they can apply at checkout.
- **A variant sells out** → the Stripe webhook takes the stock of the bought variants after payment; a sold-out size / colour is shown crossed out, and the product is deactivated only when all its variants are at 0.
- **Admin creates a product in a category with templates** → its options (e.g. Color, Size) are pre-filled and the admin picks the values from the template palette; names typed differently ("colour", "m") are saved with the template's spelling ("Color", "M"), so the storefront filters group them.

## Live Demo

🔗 **https://vendo-one-green.vercel.app/**

| Role | Email | Password |
|---|---|---|
| Customer | `user@shop.com` | `User1234!` |
| Admin | `admin@shop.com` | `Admin1234!` |

> 💡 For a detailed walkthrough of every feature, see **Section 2 — Full Feature Walkthrough** below.
> The screenshots were taken before product variants (plans: [`PRODUCT-VARIANTS-PLAN-PART1.md`](PRODUCT-VARIANTS-PLAN-PART1.md),
> [`PRODUCT-VARIANTS-PLAN-PART2.md`](PRODUCT-VARIANTS-PLAN-PART2.md)); the home page, product cards, product page, admin
> product form, dashboard and categories look different now (see 2.15).

---

Full Feature Walkthrough

## 2.1 Authentication
JWT-based auth with access + refresh tokens. Register, login, and logout flows. New users receive a welcome email with a 10%-off discount code on sign-up. Two roles — `User` and `Admin` — with the admin panel gated behind an `isAdmin` guard. Login/register screens are fully responsive on mobile.

<img width="1917" height="910" alt="image" src="https://github.com/user-attachments/assets/e61f158a-7323-4055-81cf-fd9932a60bf5" />
<img width="349" height="698" alt="image" src="https://github.com/user-attachments/assets/8f52a883-1396-4d37-8f40-f8cdf3a2bc44" />



## 2.2 Home Page
Product catalogue with a category sidebar, search, and pagination. Once a category is chosen, a filter bar above the grid offers one button per option (`Size ▾`, `Color ▾`) and `Sort ▾`; each opens the in-stock values with counts (OR within an option, AND across options, on the same variant). Filters are kept when you open a product and come back. On mobile the categories are in a drawer and the filter panels open as sheets from the bottom.

<img width="1915" height="908" alt="image" src="https://github.com/user-attachments/assets/4ec2ed19-1726-4727-bed0-05c3a40a0286" />
<img width="350" height="700" alt="image" src="https://github.com/user-attachments/assets/e5993936-4d70-41b8-867e-c71bc9ecbb26" />



## 2.3 Product Detail Page
Image and a compact details column: price ("From $X" until a variant is chosen), one stock line ("Only 2 left in Black / M"), pickers per option (buttons, colour swatches or a dropdown; sold-out values crossed out), a "Size guide" link next to the Size option, and Add to cart — which points at the option still to choose instead of being disabled. The choice is kept in the URL (`?variant=`). Below: description, reviews and "More from <category>". On phones a bottom bar keeps Add to cart at hand.

<img width="1916" height="910" alt="image" src="https://github.com/user-attachments/assets/e8c7ec9f-a934-4412-87d8-37a705da48fc" />
<img width="350" height="700" alt="image" src="https://github.com/user-attachments/assets/8ee84aa0-b12d-442a-a556-3194917960f1" />



## 2.4 Cart
Cart table with live quantity controls and subtotal. Apply single-use, user-scoped discount codes. Inactive/unavailable items are flagged and the checkout Continue button is disabled until they're resolved. Mobile view condenses the cart rows for narrow screens.

<img width="1913" height="907" alt="image" src="https://github.com/user-attachments/assets/7b573419-0b49-4963-8b09-d4263054439e" />
<img width="349" height="697" alt="image" src="https://github.com/user-attachments/assets/6a92f8a6-c7c2-42a5-bb02-40cd2f01cf3c" />



## 2.5 Checkout Flow
Stripe-powered stepper: select/enter a delivery address, then pay by card via Stripe payment intents. On a successful payment the customer receives an order-confirmation email. Works on mobile.

<img width="1916" height="907" alt="image" src="https://github.com/user-attachments/assets/5c524e4d-aa99-4b6a-8914-00ae63b26bf5" />


## 2.6 User Profile
Tabbed profile: order history with re-order, saved delivery addresses (add/edit), and a security tab for password changes. Responsive on mobile.

<img width="1915" height="905" alt="image" src="https://github.com/user-attachments/assets/78cb557b-15cf-48b5-aa81-61b8bc71b2d0" />
<img width="352" height="697" alt="image" src="https://github.com/user-attachments/assets/f1c3eb5a-1e05-4bf5-8ce2-e7c4c6789f07" />



## 2.7 Admin Dashboard
Overview with KPI cards, an order-status breakdown, and low-stock alerts per variant (stock > 0 and < 10, with label and SKU; "View all" opens the products list filtered to them; a row opens the product form on that variant).

<img width="1917" height="907" alt="image" src="https://github.com/user-attachments/assets/b5f7a523-b0de-4541-adb9-7e643936cca5" />


## 2.8 Admin Products
Products table with search, category/status/stock filters (incl. "Has low-stock variants" / "Has sold-out variants"), sorting, and pagination; rows of products with options expand to their variants, and a variant row opens the form focused on it. Full CRUD plus bulk stock/active updates (bulk stock for products without options). Soft-delete only (`isActive = false`). The product form drawer handles create / edit / copy with a dirty-state guard, the options (template palette, colour swatches, images per colour), the variant grid, an optional own size guide, and a warning when stock changed meanwhile (orders came in).

<img width="1919" height="906" alt="image" src="https://github.com/user-attachments/assets/da3bc908-24c0-4c99-b588-1ac6501e5cf9" />
<img width="1919" height="907" alt="image" src="https://github.com/user-attachments/assets/144f0da1-f257-4e6b-ae0a-ccccf0440305" />



## 2.9 Admin Orders
Order list with status transitions and a detail drawer showing line items and totals. Changing an order's status (Shipped, Delivered, Cancelled) automatically emails the customer the matching notification.

<img width="1917" height="905" alt="image" src="https://github.com/user-attachments/assets/8c5d35bb-51a5-4780-a4ea-a03d0db9a164" />
<img width="1918" height="907" alt="image" src="https://github.com/user-attachments/assets/f5c1c947-13c8-49f4-88e9-9a53f87da54b" />



## 2.10 Admin Users
Manage customers and admins, with drill-down into each user's orders.

<img width="1919" height="909" alt="image" src="https://github.com/user-attachments/assets/2dd2b245-dc7c-4cb4-898d-13b38384665e" />
<img width="1918" height="906" alt="image" src="https://github.com/user-attachments/assets/497fb81b-3219-4fd6-bd9e-5aa09141799d" />



## 2.11 Admin Categories
Create and manage product categories. Per category: **Options** (the option templates new products start with) and a **Size guide** (a table: unit, columns, rows, note) that products of the category show unless they have their own.

<img width="1918" height="909" alt="image" src="https://github.com/user-attachments/assets/498f086e-e148-40fd-bec4-d1e37fefd902" />
<img width="1917" height="909" alt="image" src="https://github.com/user-attachments/assets/5ee598a0-283d-4430-aec7-abd2c46df0df" />



## 2.12 Admin Analytics
Sales analytics page with 10 charts, date-range presets, and grouping options.

<img width="1918" height="912" alt="image" src="https://github.com/user-attachments/assets/bcc552ac-b286-4270-92f1-541b3835e6a7" />
<img width="1914" height="910" alt="image" src="https://github.com/user-attachments/assets/92664d37-d024-4d20-8bb1-6d0ba2282ab9" />
<img width="1917" height="903" alt="image" src="https://github.com/user-attachments/assets/f73031dd-c919-4fd4-9f4c-14361e1fce41" />



## 2.13 Email Notifications
Transactional emails are sent via the Brevo HTTP API (requires a Brevo API key and a verified sender). The system sends:

| Email | Trigger |
|---|---|
| Welcome | New user registration (includes a 10%-off code, valid 30 days) |
| Order Confirmation | Successful Stripe payment (itemized summary + delivery address) |
| Order Shipped | Admin sets status → Shipped |
| Order Delivered | Admin sets status → Delivered |
| Order Cancelled | Admin sets status → Cancelled (notes refund timing) |

<img width="1595" height="757" alt="image" src="https://github.com/user-attachments/assets/03bf93aa-5d1c-4eee-b063-4b1693a4f7ac" />


## 2.14 Deployment Architecture
- **Frontend** → Vercel
- **Backend + MySQL** → Railway
- **Payments** → Stripe webhook pointed at the Railway backend
- **Email** → Email → Brevo HTTP API

**Deploying the variants version:** FE and BE must be deployed together.
- From a database **before** product variants (Part 1): the schema changed (new NOT NULL columns) — reseed every
  database: `npm run seed` (Railway: `SEED_CONFIRM=<DB_NAME> npm run seed`). A backend started on an old database fails.
- From a database that already has Part 1 (variants): Part 2 only adds two tables and two nullable columns; booting once
  with `DB_SYNC=true` adds them and keeps all data (checked). Option templates and size guides start empty (create them in
  the admin, or reseed for the demo ones). Requests that need the new tables fail during the few seconds the sync runs.
- After deploying, make one real Stripe test payment (card `4242 4242 4242 4242`).

## 2.15 Product Options and Variants
- **Model:** products → options (Size, Color, …) → values → **variants** (one per combination, own stock / price / SKU / image). A product without options has one hidden default variant, so cart, checkout and stock always work per variant. Order lines keep a snapshot (name, variant label, SKU, price and cost at purchase).
- **Admin walkthrough:** Categories → *Options* to set the templates (e.g. Clothing: Color with swatches, Size XS–XXL) and *Size guide* for the table. Products → *New Product* → pick the category: its options appear with nothing chosen; click the colours / sizes the product has (values not in the template can be typed), fill stock / prices in the grid (bulk actions, *Generate SKUs*), untick combinations you do not sell. *Own size guide* replaces the category's for one product.
- **Storefront:** filters by option, cards with colour dots and sizes, product page pickers with sold-out / unavailable states, size guide dialog.
- **Demo data (seed):** 211 products, 29 with options (461 variants): clothing Color × Size, footwear EU sizes, a few colour-only products; templates for Clothing, Footwear, Electronics, Bags & Backpacks, Sunglasses; size guides for Clothing and Footwear (the trousers have their own waist-size guide).
