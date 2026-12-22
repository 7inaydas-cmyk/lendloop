# LendLoop

A neighbourhood tool-lending board with automated workflows. Neighbours list tools they are happy to lend, ask to borrow from each other, and get notifications and overdue reminders from n8n.

Stack: Next.js (App Router) and TypeScript, Tailwind CSS, Clerk for sign-in, Convex for data and backend logic, n8n (self-hosted with Docker) for automation.

## What it does

- **Public page**: name, tagline, a read-only list of available tools (name and category only) and a "Sign in to lend or borrow" button wired to Clerk.
- **Signed in**: list, edit and delete your own tools (name, category, condition, short description); browse all tools with availability and a category filter; request a tool for a date range; approve or decline requests on your own tools; cancel your own pending request, or your own booking before it starts; cancel a booking on your tool if you did not hand it over; mark a loan returned. Views: All tools, My listings, My requests, Incoming requests.
- **Admin** (extra tab): remove any listing, see all loans, mark a lender as Trusted Lender, and see recent automation activity including failures. The badge shows next to the lender in the UI.
- **Automation**: n8n sends a (mock, logged) notification when a request is created or changes status, including cancellation, and runs a daily overdue reminder. Each loan shows lines such as "Reminder sent 2 days ago".

## Architecture

```
                    sign-in (JWT, template/aud "convex")
  Browser  <------------------------------------------>  Clerk
     |  Convex React client (queries, mutations)
     v
  +-----------------------------  Convex  -----------------------------+
  | users, tools, loans, automationEvents                               |
  | queries/mutations: role checks from ctx.auth.getUserIdentity()      |
  | mutation -> scheduler -> action notifications.send                  |
  | HTTP actions: GET /n8n/overdue, POST /n8n/reminder-status,          |
  |               POST /n8n/workflow-failure   (HMAC verified)          |
  +-------+---------------------------------------------^---------------+
          | 1. signed POST (retried with backoff)       | 2. signed GET/POST
          v                                             |
  +------------------------------  n8n  ------------------------------+
  | Workflow 1: Webhook -> verify (Code) -> mock notification -> 200   |
  | Workflow 2: daily Schedule -> GET overdue -> reminder -> write-back|
  | Error workflow: Error Trigger -> POST failure to Convex            |
  +--------------------------------------------------------------------+
```

Folder layout:

```
app/, components/, lib/     Next.js UI (client components talk to Convex directly)
convex/                     schema, functions, HTTP routes, auth.config.ts
convex/lib/loanRules.ts     the lending rules: loan states, who can do what, bookable dates
convex/lib/                 auth helpers, date checks, HMAC, constants
n8n/workflows/              exported workflow JSON (no secrets)
tests/                      Vitest + convex-test
docker-compose.yml          self-hosted n8n
scripts/check-n8n.mjs       end-to-end check of the Docker setup, run by .github/workflows/docker.yml
```

## Local setup, step by step

Requirements: Node 22, npm, Docker with Compose v2.

### 1. Install

```bash
npm install
cp .env.example .env     # only used by docker compose; fill in the values (see below)
```

### 2. Convex, running locally

No Convex account is needed. Run an anonymous local deployment:

```bash
CONVEX_AGENT_MODE=anonymous npx convex dev
```

This downloads the local backend, serves it at `http://127.0.0.1:3210` (functions) and `http://127.0.0.1:3211` (HTTP actions), and writes `NEXT_PUBLIC_CONVEX_URL` to `.env.local`. Leave it running. (With a Convex account you can simply run `npx convex dev` instead.)

Set the deployment environment variables (in another terminal, with the same `CONVEX_AGENT_MODE`):

```bash
export CONVEX_AGENT_MODE=anonymous
npx convex env set LENDLOOP_SHARED_SECRET "$(openssl rand -hex 32)"
npx convex env set N8N_WEBHOOK_URL http://localhost:5678/webhook/lendloop-request-events
npx convex env get LENDLOOP_SHARED_SECRET   # copy this into .env for n8n
npx convex env set CLERK_JWT_ISSUER_DOMAIN https://your-app.clerk.accounts.dev
```

With a Convex cloud deployment, the URLs change: Convex cannot reach `localhost` on your machine, so `N8N_WEBHOOK_URL` must be a public n8n URL (a hosted n8n, n8n Cloud or a tunnel), and `CONVEX_SITE_URL` (in n8n's environment) must be the deployment's `.convex.site` URL, not `.convex.cloud`.

`convex dev` will refuse to push until `CLERK_JWT_ISSUER_DOMAIN` is set, because `convex/auth.config.ts` reads it. Set it last: the push starts as soon as it is there, and setting another variable during a push can fail.

### 3. Clerk

For a first look you can run Clerk in keyless mode: leave the Clerk keys empty, run `npm run dev` and Clerk creates a temporary development instance for you. For Convex to accept its tokens you still need the Clerk and Convex connection below, so for the full flow use a normal Clerk application:

1. Create a Clerk application and copy the publishable and secret keys into `.env.local` as `NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY` and `CLERK_SECRET_KEY`.
2. Connect Clerk to Convex by activating Clerk's **Convex integration** in the Clerk dashboard. It only adds the `aud` claim (`convex`) to the session token.
3. Add the name and email claims. Default session tokens carry neither, and LendLoop needs them to greet people and to send notifications. In the Clerk dashboard open **Sessions**, then **Customize session token**, and save:

   ```json
   {"name": "{{user.full_name}}", "email": "{{user.primary_email_address}}"}
   ```

   People who sign up with only an email address have no name, and show as "A neighbour". To collect names, open **User & authentication** and, under **User model**, let people set their first and last name.

4. Copy the **Frontend API URL** (for example `https://your-app.clerk.accounts.dev`) and set it as `CLERK_JWT_ISSUER_DOMAIN` on the Convex deployment (step 2). The `aud` claim must be `convex`, which matches `applicationID` in `convex/auth.config.ts`.

As an alternative to steps 2 and 3, create a **JWT template named `convex`** (Clerk dashboard, JWT templates, Convex), keep the audience `convex` and make sure it includes the `name` and `email` claims. The app asks for that template when the session token has no `convex` audience.

If someone's token has no email, the app tells them so when they are signed in, the Admin tab shows **No email** next to their name, and messages to them are recorded as failed. Sign out and in again after changing the claims.

### 4. Start the app

```bash
npm run dev
```

Open http://localhost:3000. If port 3000 is taken, Next.js moves to another port and prints the address. `localhost` and `127.0.0.1` hold separate sessions, so one browser can be the lender on one and the borrower on the other.

The first time someone signs in, a `users` row is created with the role `user`.

### 5. Make an admin

Admins are never set from the UI. Sign in once, find your Clerk user id (the `sub` claim, shown in the Clerk dashboard as the user ID, `user_...`), then run:

```bash
CONVEX_AGENT_MODE=anonymous npx convex run users:setRole '{"clerkId":"user_xxxxxxxx","role":"admin"}'
```

`setRole` is an internal mutation, so no client can call it. Reload the app and the Admin tab appears.

### 6. n8n with Docker

Edit `.env` (copied in step 1) so it contains:

```
LENDLOOP_SHARED_SECRET=<same value as on Convex>
N8N_ENCRYPTION_KEY=<any long random string>
CONVEX_SITE_URL=http://host.docker.internal:3211
```

Then:

```bash
docker compose up -d
```

n8n is at http://localhost:5678 (create the local owner account on first visit; it lives only in your Docker volume). `host.docker.internal` lets the container reach Convex running on your machine.

### 7. Import the workflows

Import the error handler first, because the other two point to it by id:

```bash
docker compose exec n8n n8n import:workflow --input=/workflows/00-error-handler.json
docker compose exec n8n n8n import:workflow --input=/workflows/01-request-notification.json
docker compose exec n8n n8n import:workflow --input=/workflows/02-overdue-reminders.json
docker compose exec n8n n8n update:workflow --id=lendloop-request-notification --active=true
docker compose exec n8n n8n update:workflow --id=lendloop-overdue-reminders --active=true
docker compose restart n8n
```

The two `update:workflow` commands switch the workflows on, which you can also do with the **Active** toggle in the n8n UI. Leave the error handler off: n8n runs it by itself when one of the others fails. The notification webhook then listens at the production URL in `N8N_WEBHOOK_URL`.

The workflows hold no secrets. They read `$env.LENDLOOP_SHARED_SECRET` and `$env.CONVEX_SITE_URL`, which `docker-compose.yml` passes in. Three flags make that work: `NODE_FUNCTION_ALLOW_BUILTIN=crypto` (the Code nodes use Node's `crypto`), `N8N_BLOCK_ENV_ACCESS_IN_NODE=false` (lets nodes read `$env`) and `CODE_ENABLE_STDOUT=true` (prints the mock notification and reminder lines to the container log, except for runs started by hand).

### 8. Try it

Sign in as two different people (two browsers, one normal and one private window, or `localhost` and `127.0.0.1`). Person A lists a tool, person B requests it, and A approves. Watch the n8n **Executions** list and `docker compose logs -f n8n` for the logged notification.

To try the overdue reminder without waiting for a loan to run late, approve a request and then make that loan two days overdue from the command line:

```bash
CONVEX_AGENT_MODE=anonymous npx convex run demo:makeNewestLoanOverdue
```

Then open workflow 2 in n8n and use **Execute workflow**. The loan shows "Reminder sent just now", and running it again the same day sends nothing. n8n prints the log lines of a run started by hand to your browser's developer console (F12). Scheduled runs print to the container log.

### Tests and checks

```bash
npm test             # Vitest + convex-test
npm run typecheck    # tsc --noEmit, for the app and for convex/
npm run lint
npm run build        # needs a Clerk publishable key; any well-formed test key is enough to build
```

On every push, GitHub Actions follows steps 2, 6 and 7 on a clean Linux machine (`.github/workflows/docker.yml`). It starts Convex and the n8n container, then runs `scripts/check-n8n.mjs`: an unsigned message is refused, a request and its approval reach n8n, and an overdue loan gets one reminder that is written back. The check runs the reminder workflow every five seconds instead of daily and uses made-up people, so it does not cover the Clerk sign-in.

## Environment variables

| Variable | Where | Purpose |
| --- | --- | --- |
| `NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY` | `.env.local` | Clerk publishable key. Empty means keyless development mode. |
| `CLERK_SECRET_KEY` | `.env.local` | Clerk secret key, server side only. |
| `NEXT_PUBLIC_CONVEX_URL` | `.env.local` | Written by `convex dev`. The Convex client URL. |
| `CLERK_JWT_ISSUER_DOMAIN` | Convex env | Clerk Frontend API URL. Read by `convex/auth.config.ts`. |
| `LENDLOOP_SHARED_SECRET` | Convex env and n8n env | Shared HMAC secret. Same value on both sides. |
| `N8N_WEBHOOK_URL` | Convex env | Production URL of the notification webhook. Must be public for a Convex cloud deployment. If unset, notifications are skipped and logged as such. |
| `CONVEX_SITE_URL` | n8n env | Base URL of Convex HTTP actions, as seen from the n8n container. On Convex cloud, the `.convex.site` URL. |
| `N8N_ENCRYPTION_KEY` | n8n env | Encrypts credentials stored in n8n. |
| `NODE_FUNCTION_ALLOW_BUILTIN`, `N8N_BLOCK_ENV_ACCESS_IN_NODE`, `CODE_ENABLE_STDOUT` | n8n env | Let Code nodes use `crypto`, read `$env` and log to stdout (already set in `docker-compose.yml`). |

`.env.example` lists the ones you set, with placeholder values. Real values are never committed.

## Access rules

Every rule is enforced in Convex functions. They read the caller from `ctx.auth.getUserIdentity()` and look the user up by Clerk subject in the `users` table. No function accepts a user id to act as.

| Action | Rule |
| --- | --- |
| Create a listing | Any signed-in user. The owner is always the caller. |
| Edit a listing | Owner only (admins included; they remove, they do not rewrite). |
| Delete a listing | Owner (not while it is out on loan), or an admin. Pending requests and future bookings are cancelled and the borrowers told. |
| Cancel a request or booking | The borrower: while pending, before the start date, or while the tool has not reached them because it came back late. The lender is told. The tool's owner: an approved booking that was not handed over, after a confirmation. The borrower is told. |
| Request a loan | Signed in, not your own tool, valid dates, no overlap with an approved loan, and fewer than ten open (pending or approved) requests and loans. While the tool is overdue, the start date must be after today. |
| Approve or decline | The tool's owner only, for pending requests. Approval re-checks overlap and is refused while the tool is overdue. |
| Mark returned | The tool's owner only, for approved loans that have started and are not waiting. |
| Confirm a handover | The tool's owner only, for a booking that had begun before the tool came back, and until a later booking starts. |
| See requests | Borrowers see their own requests, owners see requests on their tools. |
| All loans, people list, automation log, Trusted Lender | Admin only. |
| Set a role | Internal mutation, run from the command line only. |

**Queued bookings.** While a tool has not come back from a loan that is past its end date, later approved loans on it are *waiting*: they are never overdue, get no reminders, and both sides are told the tool has not come back yet. When the earlier loan is closed, a booking that had already begun is not assumed to have gone ahead: only the lender knows. It stays open, with no reminders, until the lender presses **Handed over** (it is then an ordinary loan) or cancels it. A booking that had not begun simply goes ahead. The rules live in `convex/lib/loanRules.ts`. The mutations refuse from it and the screens show their buttons from it, so the two cannot disagree.

Loan lists always show every pending and approved loan; closed ones are limited to the latest 100. The signed-in tool list shows the newest 200 tools, or the newest 200 in the chosen category, and the public page shows the newest 100 that are available.

Removing a listing whose tool is out keeps that loan open, so reminders continue and the lender can still mark it returned. A booking waiting for a handover answer stays open too.

A missing request and one that belongs to someone else give the same "not found" error, so ids cannot be probed.

## Integration design

**Request notification (workflow 1).** A mutation that creates or changes a loan schedules `notifications.send`. That action builds a small payload, signs it and POSTs it to the n8n webhook. A Code node in n8n verifies the signature over the raw bytes received (the Webhook node's Raw Body option) and checks the timestamp, then an IF node routes valid calls past the duplicate check to a mock notification (a log line) and answers 200, and invalid ones to a 401. The recipient is the lender when the borrower creates or cancels something, and the borrower for every other change.

**Overdue reminders (workflow 2).** A Schedule Trigger runs daily at 09:00. It calls the signed `GET /n8n/overdue`, logs a reminder for each overdue loan, and POSTs each result (`sent` or `failed`) to the signed `POST /n8n/reminder-status`. A borrower with no email address is reported as `failed` with that reason, and the loan shows "Reminder could not be sent".

**Signing.** Both directions use `HMAC-SHA256(secret, timestamp + "." + purpose + "." + body)`, sent as `x-lendloop-signature` (hex) and `x-lendloop-timestamp` (Unix seconds). The purpose is a fixed label per destination (`request-event`, `overdue-list`, `reminder-status`, `workflow-failure`), so a message captured on one route is refused at every other. It is not sent; each receiver supplies its own. The receiver rejects anything with a missing or malformed header, a timestamp more than five minutes from its own clock, or a signature that does not match. Convex compares in constant time (`convex/lib/hmac.ts`); n8n uses `crypto.timingSafeEqual`. The secret comes from environment variables on both sides.

**Idempotency.** Convex issues an `idempotencyKey` with each overdue loan (loan id plus the UTC day). A loan already reminded that day is not returned again, so running the workflow twice sends one reminder. `recordReminder` looks the key up on an index in `automationEvents`: a repeat changes nothing, except that a success replaces an earlier failure. Failure reports are keyed by n8n execution id and outbound attempts by loan, event and attempt number. The notification workflow passes each `eventId` through n8n's Remove Duplicates node, which stores what it has seen in the n8n database (up to 10,000), and answers a repeat with 200 without notifying again. The id is stored before the notification step runs, which is acceptable for a mock that only writes a log line; a real sender should record it after a successful send. Likewise, if a reminder is sent but its write-back never reaches Convex, the next run sends it again. It should also pass these keys to the email or chat provider.

**Failure handling.**
- The HTTP Request nodes have Retry On Fail with four tries and five seconds between them.
- The two main workflows use the error workflow `LendLoop - Error handler`, which POSTs a signed failure report to Convex. It appears under "Recent automation activity" in the Admin tab, and in n8n's own Executions list. n8n runs it only for automatic executions, not for **Execute workflow**. To see it work, add `throw new Error("test");` as the first line of the "Build mock notification" node, save, and request a tool in the app.
- Outbound calls from Convex to n8n are retried with backoff (5 s, 30 s, 2 min) up to four attempts. A retry that a later change has overtaken, such as "approved" after the booking was cancelled, is dropped. A 200 counts as sent only if the body says `{"ok": true}`, because n8n also answers 200 when a workflow fails half way. That case is recorded as failed without a retry, since n8n has normally stored the event id by then and would skip a repeat. The failure report names the node to fix. Every attempt is stored in `automationEvents` as `retrying`, `sent`, `failed` or `skipped`, and a lender or borrower sees "Notification could not be delivered" on the loan if the most recently sent event finally fails.

**Activity on each loan.** Loans show "Reminder sent 2 days ago", taken from `automationEvents`.

**Dates on an open page.** Convex caches query results until data or arguments change. The client passes a key that changes at midnight UTC, and again ten minutes later in case its clock runs fast, so that "available" and "overdue" refresh; the server ignores the value and uses its own clock.

## Security and data minimisation

- **Public data**: the public query returns `{ name, category }` and nothing else: no ids, no owner, no description. A test asserts the exact keys. Tools that are out on loan are left out.
- **Webhook payload** to n8n contains only: event and event id, loan id, tool name, status, dates and the recipient's email. No names, descriptions, Clerk ids or the other party's details.
- **Overdue endpoint** returns only loan id, tool name, borrower email (or null), due date, days overdue and the idempotency key.
- **Authorisation** lives in Convex, derived from the verified token. The UI hides buttons for convenience only.
- **Roles** are stored server side and can only be granted by an internal function run from the command line.
- **Input validation**: category and condition come from fixed lists, lengths are capped, dates must be real calendar days, not in the past, in order, and at most 60 days long.
- **Secrets**: the shared secret and encryption key live in environment variables only. The exported workflow JSON contains no secret values, and `.env` files are git-ignored. n8n is bound to `127.0.0.1` in the compose file.
- **Replay and tampering**: the signed message includes the timestamp, the destination and the body, with a five-minute window. Rejections return one generic 401.
- **User-facing errors** use `ConvexError`, so messages reach the UI without leaking internals.

## What I would change for production

- Put n8n behind HTTPS with real authentication (or use n8n Cloud), and run it in queue mode with Postgres rather than the default SQLite.
- Use a proper secret manager and rotate the shared secret. Support two active secrets during rotation, and move the secret from `$env` into an n8n credential.
- Add a nonce store so a request cannot be replayed within the time window.
- Send real notifications (email or chat) with consent and unsubscribe handling, and send fewer personal details, for example a Convex-hosted link instead of an email address in the payload.
- Use Clerk webhooks to create and delete user records, rather than creating them on first visit, and keep admin assignment audited.
- Replace the self-scheduled retries with a durable workflow or work-pool component, add a dead-letter view with a manual "retry" action, and alert on repeated failures.
- Handle time zones per neighbourhood (dates are UTC days now), add pagination to the lists (open loans are read in full, and tool lists stop at a fixed number), rate limiting on requests, and a cleanup job for old events.
- Add end-to-end browser tests with a Clerk test instance, CI that runs the checks above, and monitoring and log shipping for Convex and n8n.

## Notes on n8n versions

The workflows were exercised against n8n 1.123. On n8n 2.x, Code nodes run in task runners by default; if `require('crypto')` or `$env` is blocked there, set `NODE_FUNCTION_ALLOW_BUILTIN=crypto` on the task runner as well, or run with `N8N_RUNNERS_ENABLED=false`. `docker-compose.yml` pins the tested version.
