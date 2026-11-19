# Southbag Todo List

Obligations, the Southbag way: your unfinished business, itemised and filed permanently.
Fees are collected from your [Southbag Online Banking](https://github.com/SouthbagHQ/banking)
account for nearly everything. Kevin gets His cut. Fees are final.

The fee schedule:

- **$0.25** to establish a list. The first one is not complimentary. None of them are.
- **$0.02** to file an item (Form TODO-1 Lodging Fee).
- **$0.05** to complete an item (Completion Processing Fee).
- **$0.10** to reopen one (un-completing is more paperwork than completing).
- **$0.50** to escalate an item to Urgent. De-escalation carries no charge; Kevin does not charge for mercy.
- **$0.01** to amend the filed wording.
- **$0.10** for an itemised statement of the fees. The statement includes the charge for the statement.
- **Deletion is not offered.** A deleted item would be an admission the paperwork was unnecessary.

It signs in with **Southbag Identity** and follows the look of the other Southbag products
([Social](https://github.com/SouthbagHQ/social), [Identity](https://github.com/SouthbagHQ/identity),
[Scrobbler](https://scrobbler.southbag.cc)).

## How it runs (Cloudflare free plan)

- **One Worker** (`src/`, [Hono](https://hono.dev)) plus **Workers Assets** for the frontend
  (`public/`, plain ES modules, no build step). Only `/api/*` and `/auth/*` wake the Worker;
  every other request is a free static file.
- **One D1 database** for users, sessions, lists, items and the fee ledger.
- **The fees are real (fake) money.** Each fee is charged to the user's Southbag Online Banking
  account through Banking's `Billing` entrypoint over a service binding (`BANKING`; RPC between
  the two Workers, not reachable from the internet) - see `src/lib/banking.ts`. The fee is
  collected BEFORE the paperwork is filed; if the bank refuses (frozen account) or can't be
  reached, nothing is written. Retries are safe: creations dedupe on the client's draft id
  (unique index plus a deterministic bank idempotency key), and state changes dedupe on the
  item's transition counter, so a retried click is a no-op instead of a second debit. Locally
  there is no bank; `scripts/test.sh` sets `BANKING_DEV=1`, which makes charges succeed without one.
- **The account-level freeze is enforced** on every private request, checked fresh against
  Southbag Identity (`src/lib/identity.ts`, fail closed). A frozen account cannot even read
  its own paperwork.
- An hourly cron expires OAuth states and sessions.

## Deploying

```sh
npm install
wrangler d1 create southbag-todolist       # put the id in wrangler.jsonc
wrangler secret put IDENTITY_INTERNAL_SECRET   # Todo List's entry from Identity's INTERNAL_API_SECRETS (key "southbag-todolist")
npm run deploy                              # checks the freeze secret, migrates, deploys
```

## Testing

```sh
npm test        # wrangler dev + local D1 + a mock Identity freeze API; node --test
npm run check   # tsc + syntax-check the frontend
```

Seeded local accounts: `southbag_todolist_session=dev-alice` (bob, erin, frank).
dev-erin is frozen; dev-frank makes Identity fail, so the fail-closed path is covered.

Kevin is watching.
