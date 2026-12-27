# Vendo — Logging and Alerts Runbook

What to do when something goes wrong. For why it works this way see `ERROR-LOGGING-PLAN.md`.

- [1. How it fits together](#1-how-it-fits-together)
- [2. Settings](#2-settings)
- [3. Find out what happened](#3-find-out-what-happened)
- [4. What to do for each alert](#4-what-to-do-for-each-alert)
- [5. Warnings worth a look](#5-warnings-worth-a-look)
- [6. Rules when you write code](#6-rules-when-you-write-code)
- [7. Check that alerts work](#7-check-that-alerts-work)

---

## 1. How it fits together

```
backend  logger.* ──► stdout (Pino): everything             Railway logs: "what happened"
             └──────► Sentry "vendo-api": error and fatal   e-mail:       "something is broken"
browser  errors, failed API calls ──► Sentry "vendo-web"    same requestId as the backend
```

Every response has an `X-Request-Id` header. A user who sees `(Reference: 6f1c2a3b)` is giving you
the first 8 characters of that id.

## 2. Settings

| Setting | Where | Default | Notes |
|---|---|---|---|
| `LOG_LEVEL` | backend env | `info` | `debug`, `info`, `warn`, `error`, `fatal`, `silent`. Does not affect alerts. |
| `LOG_FORMAT` | backend env | `json` | `pretty` for development. Keep `json` on Railway. |
| `SENTRY_DSN` | backend env | empty = off | Project `vendo-api` |
| `SENTRY_ENVIRONMENT` | backend env | `development` | `production` on Railway |
| `ADMIN_ALERT_EMAIL` | backend env | empty = off | Second channel for admin alerts |
| `SENTRY_DSN` | `FE/src/environments/*.ts` | empty = off | Project `vendo-web`. Public, not a secret. |

## 3. Find out what happened

Search the text of the log (JSON format, one event per line):

| You have | Search for | You get |
|---|---|---|
| A reference from a user | `"requestId":"6f1c2a3b` | The error with its stack, and the request line |
| A payment | `pi_...` | Checkout, webhook, fulfilment or failure, refund |
| An order | `"orderId":812,` | The same, plus its e-mails |
| A Stripe event | `evt_...` | What that delivery did |
| A job run | `"runId":"a1b2c3d4"` | Everything that run logged |
| All errors | `"level":"error"` and `"level":"fatal"` | |

With a log file:

```bash
grep '"requestId":"6f1c2a3b' app.log
grep 'pi_3AbC' app.log
grep -E '"level":"(error|fatal)"' app.log
```

In Sentry search the tags: `requestId:6f1c2a3b*`, `paymentIntentId:pi_...`, `orderId:812`,
`event:outbox.failed`.

An order's history is also in the database, independent of log retention:

```sql
SELECT fromStatus, toStatus, actorType, reason, createdAt FROM OrderStatusHistory WHERE orderId = 812;
SELECT id, type, status, attempts, lastError FROM Outbox WHERE JSON_EXTRACT(payload, '$.orderId') = 812;
```

Status numbers: 0 Pending, 1 Paid, 2 Shipped, 3 Delivered, 4 Cancelled. `Outbox.lastError` is the
raw, unsanitized error: do not paste it into tickets.

## 4. What to do for each alert

### Money: act the same day

| Event | Meaning | Do |
|---|---|---|
| `payment.without_fulfillable_order` | Paid, and no order will use the money. `reason`: `no_order` or `cancelled_without_refund` (known bug B7). | Find the payment in Stripe. If it is real, **refund it there**, nothing does it automatically. `no_order` also comes from `stripe trigger` or a webhook of another environment. |
| `payment.fulfil_failed` | The webhook could not complete a paid order. Stripe will not retry (known bug B6). | Fix the cause (see the stack). Reconciliation completes orders that are still Pending within about 45 minutes: look for `payment.fulfilled` with the same payment id. |
| `payment.reconcile_failed` | The job could not settle a stale order. It retries every 15 minutes. | Read the stack: Stripe key, network, or a payment of another Stripe account. If it repeats, settle the order by hand. |
| `payment.cancel_failed` | A payment or its order could not be cancelled. | `reason: orphaned_payment_intent`: cancel it in Stripe (the customer never received it). Otherwise reconciliation cancels the order. |
| `outbox.failed`, type `refund.order` | **A refund did not happen**, after 6 attempts. | Refund in the Stripe Dashboard, then requeue the row (below). An already refunded charge just completes it. |
| `checkout.failed` (web) | Checkout crashed in the browser. **The card may have been charged.** | Look up the `orderId` tag: its log and its status. |
| `checkout.confirm_failed` (web) | Stripe refused for a reason other than the card. | Usually our setup: the publishable key does not match the secret key, or is empty. |

### The system

| Event | Meaning | Do |
|---|---|---|
| `server.boot_failed` | The server did not start and exited. | Read `err.message`: a missing variable, MySQL down, or a failed schema sync (`DB_SYNC`). |
| `server.listen_failed` | Port in use, exited. | Stop the other process. |
| `process.crash` | Unexpected crash, exited. | Fix from the stack. The platform restarts it. |
| `http.unhandled_error` | A 500. | Search its `requestId`, fix from the stack. |
| `job.failed` | An outbox or reconciliation run failed. It runs again. | Usually the database. Act if it keeps coming. |
| `job.stuck` | A run hangs. **That job will not run again.** | Restart the backend, then look at what the run logged last (`runId`). |
| `promotions.init_failed` | Discount codes and registration may not work. | Usually missing tables: boot once with `DB_SYNC=true`. |
| `outbox.failed`, other types | An e-mail or admin alert was not sent. | Check Brevo (key, quota, sender), then requeue. |
| `alert.admin` | Reconciliation repaired or refunded an order because a webhook was missed. | Check the webhook endpoint and secret in Stripe. |
| `email.welcome_failed` | No welcome e-mail, and there is no retry. | Check Brevo. The customer still has the code under My Discounts. |
| `app.error` | `logger.error()` was called without an event. | Fix the call. |
| `monitoring.alerts_capped` | Too many alerts of one kind, the rest of the hour is only in the log. | Search the log for that event. |

### The browser (`vendo-web`)

| Event | Meaning | Do |
|---|---|---|
| `http.failed`, status 5xx | The user saw a server error. | Follow its `requestId` to the backend's alert. |
| `http.failed`, status 0 | API unreachable, or no answer in 30 s. | Is the backend up? Is `FRONTEND_URL` right (then the log has `http.cors_rejected`)? |
| `browser.error` | An uncaught error. | Fix from the stack. Chunk loading errors right after a deploy fix themselves on reload. |
| `browser.bootstrap_failed` | The app did not start. | Urgent: the site is blank for that user. |

### Requeue a failed side effect

Only after fixing the cause. The worker picks it up within 10 seconds.

```sql
UPDATE Outbox
   SET status = 'pending', attempts = 0, nextAttemptAt = UTC_TIMESTAMP()
 WHERE id = 55 AND status = 'failed';
```

For refunds use the Dashboard first: a retry within 24 hours reuses the idempotency key, so Stripe
can answer with the stored failure.

## 5. Warnings worth a look

These never alert.

| Event | Worth a look when |
|---|---|
| `webhook.signature_invalid` | It appears for real payments: the webhook secret is wrong, and **no order gets fulfilled by the webhook**. |
| `http.cors_rejected` | The origin is your own site: fix `FRONTEND_URL`. |
| `http.rate_limited` | One IP keeps coming (attack), or everybody does (`TRUST_PROXY` is wrong). |
| `http.db_rejected` | It repeats: usually a validation that is missing in our code. |
| `monitoring.delivery_failed`, `monitoring.invalid_dsn` | Always: **alerts are not arriving**. |
| `job.skipped_still_running` | It repeats: `job.stuck` follows. |
| `job.skipped_lock_held` (info) | On a single instance: the lock leaked, restart. |
| `schema.column_not_dropped` | After a rename: drop the old column by hand. |
| `job.lock_release_failed` | It repeats: the database connection is unstable. |
| `outbox.retry`, `payment.supersede_failed` | Rarely: both are retried. |

## 6. Rules when you write code

```ts
logger.error({ event: "payment.fulfil_failed", orderId, paymentIntentId, err }, "Fulfilment failed");
```

- **Data goes in fields, never in the message.** A new field is added to `BE/src/lib/logFields.ts`,
  and never one for a body, header, e-mail, address, code, password or token.
- **No `console.*`** in the backend (ESLint enforces it, except seed and scripts).
- `error` means someone must act, and notifies. A client's mistake is never an error.
- Log where an error is handled. Code that rethrows does not log.
- Success is logged **after commit**, and not from `t.afterCommit()`: that runs when COMMIT fails too.
  See `whenCommitted` in `orders.service.ts`.
- Background work runs in `runAsJob()`.
- Never put an `await` into `fatalExit()`, and never call `logger.fatal` elsewhere.
- A new event gets a row here and in the plan's catalogue (3.7).
- Frontend: do not show "empty" for a failed load (`<app-load-error>`). Optional requests use
  `{ context: quietly() }`.
- The scrubber exists twice: `BE/src/lib/sanitize.ts` and `FE/src/app/shared/monitoring/scrub.ts`.
- Query schemas reject only what would crash. The storefront really sends `sortBy=undefined`.

## 7. Check that alerts work

Backend (needs no database, sends one real alert to the DSN you give it):

```bash
cd BE
SENTRY_DSN='<vendo-api DSN>' npx ts-node -e 'require("./src/instrument"); require("./src/lib/logger").logger.error({ event: "monitoring.test" }, "Test alert"); require("./src/lib/reportError").flushMonitoring(5000)'
```

No `monitoring.delivery_failed` line and an issue "Test alert" in Sentry means it works.

Browser (on a build that has a DSN), in the DevTools console:

```js
setTimeout(() => { throw new Error("Vendo test alert") })
```

Request ids: send `curl -i "<api>/app/products?categories=abc"` and search the log for the returned
`X-Request-Id`.

Tests:

```bash
cd BE && npm test
cd FE && npx ng test --watch=false    # needs Chrome, or CHROME_BIN
```
