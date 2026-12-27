# Vendo — Error Logging with Pino and Sentry: Plan

Status: **implemented 2026-12-26 (Steps 1-7).** Based on `21e587a`. Operations: `LOGGING.md`.
Still to do: section 8 at the next deploy, and bugs B6, B7, B10, B12.

Context: a project app with no real customers (Stripe test mode), **not deployed at the moment**.
Everything is built and tested locally. What needs Railway, Vercel or a Sentry account is in
section 8.

Branch: `error-logging`, created from `BYO-project`. Merge `BYO-project` into master first, then this.

> **Do not check out master while `npm run dev` runs with `DB_SYNC=true` against a database from this
> branch.** Master's schema sync drops `DiscountCodes.promotionId` and `Users.tokenVersion`. After
> switching back every code is linked to the Welcome offer and session revocations are lost
> (reproduced). Stop the backend first and use a separate database for master.

- [0. Goal and scope](#0-goal-and-scope)
- [1. What existed before](#1-what-existed-before)
- [2. The approach](#2-the-approach)
- [3. Integration design](#3-integration-design)
- [4. Implementation steps](#4-implementation-steps)
- [5. Decisions](#5-decisions)
- [6. Risks and limits](#6-risks-and-limits)
- [7. How this was verified](#7-how-this-was-verified)
- [8. When you redeploy](#8-when-you-redeploy)

---

## 0. Goal and scope

1. An error is reported: **what happened in that request?** (search by request id)
2. A payment has no order: **what happened to it?** (search by PaymentIntent or order id)
3. Something broke: **who found out?** (Sentry notifies, independently of Brevo and MySQL)
4. **Can logs and alerts be shared safely?** (no passwords, hashes, tokens, card secrets or e-mails)

Out of scope: performance tracing, session replay, Sentry Logs, metrics, an admin log viewer, and
business bugs other than those accepted in D2.

---

## 1. What existed before

This section describes `21e587a`, before this feature. Line numbers refer to that commit.

There was a base to build on:

- a central `errorHandler` that hides internals from clients;
- the `AppError` classes;
- a transactional outbox with retries and admin alert e-mails;
- `OrderStatusHistory` as an audit trail for orders;
- 26 `console.*` calls in runtime code (seed and scripts excluded).

There were no levels, structure, request ids, crash logging, redaction or frontend capture.

### 1.1 Sensitive data went to the logs

| # | Finding | Where | Evidence |
|---|---|---|---|
| L1 | 🔴 A failed DB write prints all SQL parameters: on registration the **e-mail and bcrypt hash**, 3 times each. | `middlewares/errorHandler.ts:86`, every `console.error(..., err)` | reproduced |
| L2 | 🔴 **Every SQL query is printed, in production too** (Sequelize's default). Values in WHERE are inlined, so customer e-mails are logged on register and login. | `config/database.ts:3` (no `logging` option) | reproduced |
| L3 | 🟠 A forged webhook prints the attacker's whole body (unauthenticated log flooding and injection). | `order.controller.ts:41` | reproduced |
| L4 | 🟠 The 500 log includes the query string, and admin search puts customer e-mails there. | `errorHandler.ts:86` | reproduced with a test query, admin path from code |

L2 also buries real errors: 2 lines per product-list request, plus about 8,600 lines a day when idle
(outbox poll every 10 s).

### 1.2 Failures that leave no trace, or a false one

| # | Finding | Where | Evidence |
|---|---|---|---|
| T1 | 🔴 `payment_intent.succeeded` for a cancelled or unknown order: 200 and **no log at all**. The customer is charged and nothing records it. | `orders.service.ts:120` | reproduced |
| T2 | 🔴 "Order fulfilled" is logged **before COMMIT**. If the commit fails the log says fulfilled and the order is still Pending. | `orders.service.ts:161` | reproduced |
| T3 | 🔴 One DB error when reconciliation opens its transaction leaves `running = true`. **The job never runs again until restart**, and every later run is silent. | `jobs/staleOrderReconciliation.ts:61-65` | reproduced: 0 DB attempts in 5 later runs |
| T4 | 🔴 Port in use: Express 5 passes the error to the empty listen callback. **No HTTP server, no log, process alive, jobs running.** | `server.ts:5` | reproduced |
| T5 | 🟠 DB down at boot: one log line, the process keeps serving 500s, and the jobs never start even after the DB recovers. | `app.ts:72` | reproduced |
| T6 | 🟠 Missing `JWT_SECRET`: every token gets a normal 401 with no log, so all users look logged out. | `errorHandler.ts`, `token.service.ts` | reproduced |
| T7 | 🟠 Wrong `FRONTEND_URL`: every browser request gets 403 with no log. | `app.ts`, CORS | reproduced |
| T8 | 🟠 The webhook failure log has no event, PaymentIntent or order id. It also returns 200, so Stripe does not retry. | `order.controller.ts:52` | reproduced |
| T9 | 🟠 "E-mail delivery failed" is alerted **by e-mail**, through the same provider. A failed alert is never re-alerted. | `outbox.service.ts` | from code |
| T10 | 🟡 Sequelize validation and FK errors become 400 without a log, although they are often server bugs. | `errorHandler.ts` | from code |
| T11 | 🟡 The outbox keeps only `err.message`, so the stack is lost. | `outbox.service.ts:133` | from code |
| T12 | 🟡 Frontend: no `ErrorHandler`. 9 HTTP subscriptions have no error handling (fixed in Step 6). A failed product list leaves `loading = true` forever. | `FE/src/app` | from code |

### 1.3 Bugs found on the way

| # | Bug | Minimal fix |
|---|---|---|
| B1 | T3, reconciliation stops forever | fixed in Step 5 |
| B2 | T4, listen error swallowed | fixed in Step 3 |
| B3 | T5, broken boot keeps serving | fixed in Step 3 |
| B4 | T6, no check for the secret | fixed in Step 3 |
| B5 | Bad query values returned 500 on 8 list and report routes (repeated params, negative or huge paging, non-numeric ids, `Infinity`, `sortBy=constructor`) | fixed in Step 4 |
| B6 | T8, webhook returns 200 on failure | already open as Step 6 #2, needs its own test pass |
| B7 | T1, charged with no order | already open as Step 6 #1, this feature only makes it visible |
| B8 | A path that cannot be URL-decoded (`/app/products/%E0`) returns 500, so it would alert | fixed in Step 4 |
| B9 | Malformed JSON: the 400 response quotes the body, which can include the password | fixed in Step 4 |
| B12 | Reconciliation takes the 50 oldest pending orders, so 50 that always fail block all newer ones (from code) | order by last attempt (separate change, `payment.reconcile_failed` alerts meanwhile) |
| B11 | A crafted token with a payload that is not JSON gave 500 to anyone, before the signature check | fixed in Step 4 (401, or guest on optional routes) |
| B10 | Dashboard top 5 changes between identical requests when units sold tie | add `op.productId` to the ORDER BY (separate change) |

---

## 2. The approach

| | Pino | Sentry |
|---|---|---|
| Job | Records the whole story | Says that something is broken |
| Receives | info, warn, error, fatal | error and fatal only |
| Read in | Railway logs | Sentry issues and notifications |
| Joined by | `requestId`, `orderId`, `paymentIntentId` | the same values, as tags |

**The problems in section 1 came from the app's own code, not from these tools.** The risks below
come from the tools with their *default* settings (which we do not use), and were measured on a
throwaway copy with fake data:

| Risk of the default setup | Measured | Handled by |
|---|---|---|
| Sentry v11 sends request bodies, cookies, query strings and IP | A failed registration sent the **plain-text password** | 3.3 |
| Pino's error serializer copies every property | SQL parameters, hash, webhook body, client secret | 3.2 |
| `pino-http` logs headers and URL | Bearer token, e-mail in the query | not used, own small middleware |
| Error messages contain input | A malformed login put the **password in `err.message`**, which draft v1's scrubber let through | 3.2: fixed messages for parser and DB errors |
| One outage means one Sentry event per failure | The outbox alone could send 8,600 a day | 3.4: throttle |
| Sentry in Angular's initial bundle | **Production build fails**: 2.12 MB against a 2 MB limit | 3.5: lazy chunk |

---

## 3. Integration design

### 3.1 One call, two destinations

```
 services, controllers, jobs, errorHandler
        │  logger.error({ event, orderId, err })
        ▼
 lib/logger.ts (small wrapper around Pino)
   1. add context (requestId, userId, job)
   2. keep allow-listed fields, sanitize the error
        ├── every level ──────────► stdout JSON ──► Railway
        └── error, fatal ─► lib/reportError.ts ──► Sentry "vendo-api" ──► notification

 Angular: ErrorHandler + HTTP interceptor ───────► Sentry "vendo-web"
          (carries the API's X-Request-Id)
```

The Pino instance is not exported: `child()`, bindings and printf arguments would bypass the
sanitizer. The wrapper also makes a wrong field a compile error.

Application code only ever imports `logger`. It never calls Sentry, so nothing can reach Sentry
unsanitized or be reported by two routes.

```ts
logger.info({ event: "payment.fulfilled", orderId, paymentIntentId });            // Railway
logger.error({ event: "payment.fulfil_failed", paymentIntentId, err });           // Railway + Sentry
```

Why not Sentry's own `pinoIntegration` or Express error handler: they add a second capture path
outside the sanitizer and throttle.

### 3.2 Sanitizing

- **Fields:** an allow-list of names and types (`lib/logFields.ts`). An unknown field such as `password` or `email` is dropped.
- **Errors:** only `type`, `message`, `code` and stack frames are copied.
- **Messages:** database, JSON-parser and webhook-signature errors get fixed messages, because
  those libraries put input inside them. Other messages are scrubbed for e-mails, hashes, tokens
  and client secrets.
- **Labels:** everything after `password:`, `token=`, `cookie:` and the like is removed, to the end
  of the text.
- **Quoted values:** Node/V8 messages that end in a value lose it, and plain errors thrown inside
  Sequelize or mysql2 get a fixed message.
- **Disguised values:** URL encoding is undone before scrubbing, e-mails may be non-ASCII, and a
  word cut by the length limit is dropped.
- **Limit:** a secret without a recognisable shape or label inside free text cannot be detected.
  Do not put variable data in messages, use fields.
- **Never logged:** bodies, headers, query strings, addresses, discount codes, SQL parameters.

### 3.3 Sentry setup (`src/instrument.ts`, first import of `server.ts`)

The code is in `lib/reportError.ts` (`startMonitoring`), called by `src/instrument.ts`:

- no integrations and no module hooks: the logger is the only sender;
- every `dataCollection` option is off;
- `beforeSend` rebuilds the event from an allow-list;
- tracing, Spotlight and debug output are set explicitly, because the SDK otherwise switches them
  on from `SENTRY_*` environment variables;
- an alert that is not delivered logs `monitoring.delivery_failed`.

Without `SENTRY_DSN` nothing is sent and the app works normally (local development, tests).

Crashes: `uncaughtException`, `unhandledRejection`, failed boot and failed listen go to `fatalExit`,
which is synchronous from start to exit:

1. write the fatal line and what was still queued (at most 1 s if stdout is blocked);
2. freeze the main thread while a worker sends the alert, plus any not yet delivered (at most 2 s);
3. exit with code 1.

Nothing runs in between. Closing the server and the DB pool instead is **not** enough: tested, a
transaction still committed and an external call still went out. Never add an `await` to this path.

### 3.4 What notifies, and how often

| Level | Meaning | Sentry |
|---|---|---|
| fatal | The process cannot continue | always |
| error | Someone must act | once per problem per 5 minutes |
| warn | Handled, but suspicious (retry, CORS, 429, bad signature, DB-derived 4xx) | no |
| info | Milestones, request line | no |

- A "problem" is event + what it is about + route + error type and code + first stack line in our code.
- "What it is about" is the job and/or the payment, outbox row, order or Stripe event. It is also in
  the fingerprint and the title, so two payments or jobs are two issues with two titles.
- Every kind of event has its own hourly budget (30; payments and failed refunds 60), split by job
  and by outbox type. Repeats have a separate budget from new problems. So a flood cannot hide a
  different kind of problem, and old problems cannot hide a new one. Reaching a budget sends one
  alert saying so.
- `LOG_LEVEL` does not affect alerts.
- An event without an error object is sent as an error named after the event, never with
  `captureMessage`: that produced alerts titled "<anonymous>".
- For `payment.*` and `outbox.*` it also includes the payment or row id, and each id is its own
  Sentry issue, so a second affected customer notifies again.
- Throttled errors are still all written to Railway.

| Error in `errorHandler` | Status (unchanged) | Level |
|---|---|---|
| AppError, Zod, JWT, legacy 4xx | 4xx | info, in the request line |
| CORS rejection | 403 | warn |
| Sequelize unique, validation, FK | 409 / 400 | warn, with stack |
| Anything else, or headers already sent | 500 | error |

### 3.5 Frontend

- `@sentry/angular` is loaded with `import()` on the first error, only when there is a DSN. In the
  initial bundle it breaks the 2 MB budget. **About 33 kB of that budget is left.**
- `apiFailureInterceptor` handles every 5xx, unreachable API and hanging read (30 s, never writes):
  it reports with the request id and gives the error a readable `error.message` with the reference,
  so components need no code of their own.
- `ToastService` adds the reference to a toast shown for a failure. If a component shows none,
  `FailureNoticeService` does. Optional requests opt out with `{ context: quietly() }`.
- A failed load is never shown as "empty": use `<app-load-error>`.
- `AppErrorHandler` and `provideBrowserGlobalErrorListeners()` report uncaught errors.
- Sent: once per problem per 5 minutes in a tab, at most 10 per page load, never 4xx. Ad-blocker and
  browser-extension noise is ignored. No URL, user, IP, clicks or console.
- Sending is deferred with `setTimeout`: in a promise chain zone.js leaves it unsent after a rejection.
- `shared/monitoring/scrub.ts` copies the patterns of `BE/src/lib/sanitize.ts`: change both.

### 3.6 Correlation

- The server generates the id, returns it as `X-Request-Id` (CORS `exposedHeaders`) and in 500 bodies.
- The middleware is registered before `/webhook`.
- The route is the **pattern** that matched (`/app/products/:productId`), or the deepest router
  entered (`/app/admin/*`). Never the typed path, which can hold personal data and would give every
  bot URL its own Sentry problem. It is recorded while routing, as `req.baseUrl` is reset later.
- **Trap (reproduced, live since Step 4):** `kickOutbox()` inherits the triggering request's context. It uses
  `runAsJob()` for its own `runId`, or another customer's refund appears under that request.

### 3.7 Event catalogue

| Event | Level | Fields besides the context | Covers |
|---|---|---|---|
| `http.request` | info / warn | method, route, status, durationMs | |
| `http.unhandled_error` | error | route, err | L1, L4 |
| `http.db_rejected` | warn | route, err | T10 |
| `http.cors_rejected` | warn | origin (truncated) | T7 |
| `http.rate_limited` | warn | limiter, ip | |
| `app.error` | error | err: a logger call without an event | |
| `server.started` | info | port, release | |
| `server.boot_failed`, `server.listen_failed` | fatal | err | T4, T5, T6 |
| `process.crash` | fatal | err | |
| `monitoring.on`, `monitoring.off` | info | | |
| `monitoring.invalid_dsn` | warn | | |
| `monitoring.delivery_failed` | warn | reason | |
| `monitoring.alerts_capped` | Sentry only | kind, hour | |
| `webhook.signature_invalid` | warn | reason only | L3 |
| `webhook.received` | info | stripeEventId, type, paymentIntentId | |
| `checkout.intent_created` | info, after commit | orderId, paymentIntentId, totalCents | |
| `order.status_changed` | info, after commit | orderId, paymentIntentId, from, to, actorType, reason | |
| `payment.fulfilled` | info, after commit | orderId, paymentIntentId, source | T2 |
| `payment.duplicate_delivery` | info | orderId, orderStatus | |
| `payment.without_fulfillable_order` | error | paymentIntentId, orderId, orderStatus, reason | T1 |
| `payment.fulfil_failed` | error | paymentIntentId, err | T8 |
| `payment.refund_queued` | warn, after commit | orderId, paymentIntentId, reason | |
| `payment.cancel_failed` | error | paymentIntentId, orderId, err | |
| `payment.cancel_skipped` | info | paymentIntentId, orderId: settled by a concurrent path | |
| `payment.supersede_failed` | warn | paymentIntentId, orderId, err: reconciliation settles it | |
| `payment.reconcile_failed` | error | paymentIntentId, orderId, err | |
| `outbox.done` | info | outboxId, type, orderId, reason if not e-mailed | |
| `outbox.retry` | warn | outboxId, type, orderId, attempt, err | T11 |
| `outbox.failed` | error | outboxId, type, orderId, err | T9 |
| `alert.admin` | error, info if already reported | type, orderId or outboxId, subject | T9 |
| `job.started` | info | job | |
| `job.completed` | info, only if it did work | job, runId, count, failedCount, durationMs | |
| `job.failed` | error | job, runId, err | |
| `job.skipped_still_running` | warn | job, runningForMs | T3 |
| `job.stuck` | error | job, runningForMs: outbox after 15 min, reconciliation after 45 | T3 |
| `job.skipped_lock_held` | info | job | |
| `job.lock_release_failed` | warn | job, err | |
| `email.welcome_failed` | error | userId, err | |
| `promotions.init_failed` | error | err | |
| `promotions.backfilled` | info | codesLinked, codesSnapshotted, redemptionsCreated | |
| `promotions.backfill_raced` | warn | | |
| `schema.column_not_dropped` | warn, one per column | columns | |
| `schema.column_fixed` | info | columns | |
| `http.failed` | web, Sentry only | method, route, status, requestId | T12 |
| `browser.error`, `browser.bootstrap_failed` | web, Sentry only | err | T12 |
| `checkout.failed`, `checkout.confirm_failed` | web, Sentry only | orderId, err | |

`fulfilOrder` returns `ignored` for both a harmless duplicate and T1. **Cancelled alone is not T1:**
an order cancelled after payment (no stock, admin) has a refund queued, and Stripe may deliver again.
T1 is: no order, or Cancelled **without** a `refund-order-<id>` outbox row.

**Never log success from `t.afterCommit()`:** Sequelize runs those hooks also when COMMIT fails
(reproduced). `orders.service.ts` logs through `whenCommitted`, which runs only after a real commit.

---

## 4. Implementation steps

All steps were reviewed in the working tree and committed together. No migrations.

Every step was tested locally:

- on a separate database and separate ports, never the development database;
- Sentry is tested against a local Sentry-compatible server (Bugsink) with a local mail catcher;
- the key checks become Vitest tests, which need no internet.

### Step 1: Stop the current leaks (S, no new packages): done
New: `lib/sanitize.ts` and tests. Changed: every place that logged an error
- [x] `logging: false` for Sequelize
- [x] All error logging goes through `formatError()`: type, safe message, code, stack frames
- [x] No query string in the 500 line, the reason only in the webhook line
- [x] Outbox log lines and the admin alert e-mail use the safe message. `Outbox.lastError` keeps the
      raw one.
- [x] An error after headers were sent is logged safely (Express printed the raw stack)

**Tested:** all 16 error-logging sites triggered with planted secrets: none printed (the old code
leaked). API responses unchanged.
### Step 2: Pino foundation (S): done
Packages: `pino@^10`, dev `pino-pretty@^13`
New: `lib/logger.ts`, `lib/logFields.ts`, `lib/logContext.ts` and tests. Changed: `lib/sanitize.ts`
- [x] Logger, context, field allow-list
- [x] `LOG_LEVEL` and `LOG_FORMAT=pretty|json` in `.env.example`
- [x] `sourceMap` in tsconfig, `node --enable-source-maps` in `npm start`
- [x] `engines`: Node >= 22.12 (Sentry v11, Vitest 5; Node 20 is end of life)
- [x] Fixed the Step 1 scrubber: 19 of 28 disguised test values got through (encoded, non-ASCII,
      labelled or cut values). An encoded e-mail or token in a URL reached the log.

**Tested:** misuse does not compile, no lines lost on immediate exit, production install works
without pino-pretty, stack traces show `.ts` lines, random e-mail fuzzing.
`instrument.ts` must load dotenv before the logger is imported.

### Step 3: Sentry backend and process lifecycle (S): done
Package: `@sentry/node@^11`
New: `instrument.ts`, `lib/{reportError,throttle,lifecycle,sendBlocking,output}.ts` and tests.
Changed: `server.ts`, `app.ts`, `token.service.ts`, `lib/logger.ts`, `lib/sanitize.ts`
- [x] Init, reporting, throttle and hourly caps
- [x] B2 (listen failure), B3 (failed DB startup), B4 (missing `JWT_SECRET`): fatal, exit code 1
- [x] Crash handlers. ts-node type errors stay readable.
- [x] `SENTRY_DSN`, `SENTRY_ENVIRONMENT` in `.env.example`
- [x] Scrubber gaps: value after a label, escaped quotes, messages that quote a value

**Tested:** Vitest starts the real server for each fatal case against a fake Sentry, end to end with
Bugsink and e-mail, and `npm run dev` through type errors, rapid saves and a database outage.
**Corrected after review:** no work after a crash or failed listen, budgets per kind, jobs and
payments kept apart, wider labels, and stdout that cannot freeze the app (full disk, unread pipe).

### Step 4: Requests and error handler (S): done
New: `middlewares/requestContext.ts`, `validation/query.schemas.ts`, `lib/lookup.ts`, `app.test.ts`.
Changed: `app.ts`, `errorHandler.ts`, authenticate, rate limit, token service, query guards
- [x] Request id in header, 500 body, log and alert. Request line (D3). `userId` in the context.
- [x] Levels per 3.4: 500s alert, CORS / 429 / DB-rejected writes warn. JSON 404.
- [x] B5: only values that crashed are rejected. The storefront sends `sortBy=undefined`, so never
      tighten these schemas without capturing what the browser sends.
- [x] B8, B9, B11
- [x] R1 (invalid DSN not printed), R2 (rare scrubber formats)

**Tested:** 24,110 hostile requests without a 5xx, 17,600 old-against-new comparisons without a
difference except the fixes, 134 real browser requests all 200, 500 concurrent requests without mixed ids.

### Step 5: Payments and background jobs (M): done
New: `lib/jobs.ts`, `money.test.ts`. Changed: `order.controller`, `orders.service`, `outbox.service`,
reconciliation, `bootstrap`, `schemaSync`, `auth.controller`, ESLint config
- [x] All runtime `console.*` calls replaced by catalogue events, ESLint `no-console`
- [x] Success logs only after a real commit (T2)
- [x] Duplicate and paid-without-order told apart (T1)
- [x] Job contexts, B1, alert when a job is stuck
- [x] `alert.admin` carries ids and reaches Sentry, once per problem. The e-mail stays.

**Tested:** every money scenario on a real database, old against new: same responses and same rows.
18 bugs re-introduced on purpose, all caught by the tests.
**Not changed, only visible now:** B6 (webhook still returns 200) and B7.

### Step 6: Sentry frontend (M): done
Package: `@sentry/angular@^11`
New in `FE/src/app/shared`: `monitoring/`, `errors/`, `components/load-error/`,
`interceptors/api-failure.interceptor.ts`, and the first two spec files.
- [x] Lazy Sentry, error handler, interceptor
- [x] Reference in toasts and inline errors, `handlePayment` and Stripe setup errors reported
- [x] The 9 bare subscriptions
- [x] Outages no longer look like "cart is empty", "No orders" or "product no longer available"

**Tested:** 17 pages in four failure modes, checkout and login failures, every "Try again", browser
and API events with one id, production build within budget.

### Step 7: Document (XS): done
- [x] `LOGGING.md`: how to search, and what to do for each error event
- [x] README and FIXES-AND-NEXT-STEPS updated
- [x] Redeploy checklist finalized (section 8)

---

## 5. Decisions

| # | Question | Decision |
|---|---|---|
| D1 | Alerts | Sentry, EU region. |
| D2 | Bugs found on the way | Fix B1-B4 here. B5, B8, B9, B11 in Step 4. B6, B7, B10 and B12 are separate changes. |
| D3 | Request lines | Writes, status >= 400, slower than 1 s. |
| D4 | Frontend | Yes, Step 6. |
| D5 | Existing Railway logs | Nothing is deployed. Check whether old logs remain (section 8). |
| D6 | Retention | Postponed until redeploy. |
| D7 | Logger | Pino. |
| D8 | Base branch | `BYO-project`. |

---

## 6. Risks and limits

| Risk | Handling |
|---|---|
| Scrubbing free text is pattern based | Allow-list and fixed messages first, patterns last. Tests. |
| An SDK update collects new data | `beforeSend` deletes it, the fake-server test catches it, review on major updates. |
| Free-tier quota | Throttle, errors only, no tracing or replay. Check the current limits at signup. |
| Restart loop while the DB is down | Intended. Railway's restart policy limits it, but may need a manual restart after a long outage. |
| `stripe trigger` creates payments without orders | They alert as T1 by design. Resolve them in Sentry. |
| Sentry or the whole process is down | Railway still has the logs. Only an uptime check detects a dead host. |
| More than 60 different failing payments in an hour | One "alerts capped" alert, the rest are only in the logs. |
| Unhandled rejection | Node reports it after the current microtasks, so those still run. Nothing runs after the fatal line. |
| Exit can take longer than 3 s | Node waits for a running DNS lookup or bcrypt before exiting (about 10 s seen with hanging DNS). No app code runs meanwhile. |
| Rejected promises created outside Angular (third-party scripts) | zone.js only prints them, they are not reported. App code is covered. |
| Admin lists and re-order | Admin tables still show "No ... found" under the failure toast. Re-order calls every failure "out of stock". |
| Stripe's own error text is shown to the customer | For setup errors it can quote ids. It is never sent to Sentry. |
| A few third-party lines are plain text | dotenv's tips at boot, and Sequelize's warning when a COMMIT fails (our event follows it). |
| Throttle is in memory | Fine for one instance, like the rate limiters. |
| `LOG_FORMAT=pretty` in production | `pino-pretty` is a dev dependency: use json there. |

---

## 7. How this was verified

Each step lists its own tests in section 4. Everything ran locally, on copies outside the repo:
seeded MariaDB 10.11, stubbed Stripe and Brevo, Chromium, a fake Sentry server and Bugsink (a
Sentry-compatible server) with a mail catcher.

| Repeatable check | Command |
|---|---|
| Backend: sanitizer, alerts, crashes, requests, money paths | `cd BE && npm test` |
| Frontend: failure handling, scrubber | `cd FE && npx ng test --watch=false` |
| No `console.*` in backend code | `cd BE && npx eslint src` (rule `no-console`) |
| Bundle budget | `cd FE && npx ng build` |

Not verified: real Sentry (delivery, grouping, notifications, pricing), Railway, Vercel, MySQL 8,
Windows, Firefox and Safari.

---

## 8. When you redeploy

**Before merging**
- [ ] Check whether Railway and Vercel still auto-deploy from master
- [ ] Merge `BYO-project` into master, then `error-logging`
- [ ] Check whether old Railway logs remain. They may hold e-mails and hashes (L1, L2).

**Sentry**
- [ ] Create an account in the **EU** region (cannot be changed later) with two projects,
      `vendo-api` (Node.js) and `vendo-web` (Angular)
- [ ] In both: alert on new issue and regression, server-side scrubbing on, no IP storage

**Railway**
- [ ] Node 22.12 or newer
- [ ] `SENTRY_DSN`, `SENTRY_ENVIRONMENT=production`, `LOG_FORMAT=json`
- [ ] All required variables are set: the server now refuses to start without them or without MySQL
- [ ] First boot with `DB_SYNC=true` (FIXES-AND-NEXT-STEPS section 1)

**Vercel**
- [ ] The web DSN as `SENTRY_DSN` in `environments.prod.ts` (public, not a secret)
- [ ] `STRIPE_PUBLISHABLE_KEY` in `environments.prod.ts`: it is empty, checkout cannot work

**After the deploy**
- [ ] The three checks in `LOGGING.md` section 7: backend alert, browser alert, request id
- [ ] One test-card payment: its payment id finds checkout, webhook and fulfilment in the log
- [ ] Choose log retention and add an external uptime check
- [ ] Optional: frontend source-map upload (the token is a secret, keep it in Vercel)
