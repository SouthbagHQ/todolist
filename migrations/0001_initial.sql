-- Southbag Todo List: obligations, itemised and filed. A fee for nearly everything.

CREATE TABLE users (
  id TEXT PRIMARY KEY,              -- Southbag Identity sub
  handle TEXT NOT NULL UNIQUE,
  name TEXT NOT NULL,
  email TEXT,
  identity_picture TEXT,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);

-- The first login from an origin registers a public PKCE client with Southbag Identity
-- (dynamic client registration) and remembers it here. See src/lib/auth.ts.
CREATE TABLE oauth_clients (
  origin TEXT PRIMARY KEY,
  client_id TEXT NOT NULL,
  client_secret TEXT NOT NULL DEFAULT '',
  redirect_uri TEXT NOT NULL,
  scope TEXT NOT NULL,
  created_at INTEGER NOT NULL
);

CREATE TABLE oauth_states (
  state TEXT PRIMARY KEY,
  origin TEXT NOT NULL,
  verifier TEXT NOT NULL,
  nonce TEXT NOT NULL,
  return_to TEXT,
  expires_at INTEGER NOT NULL
);

-- Sessions are opaque random tokens; only the hash is stored.
CREATE TABLE sessions (
  token_hash TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users(id),
  expires_at INTEGER NOT NULL,
  created_at INTEGER NOT NULL
);
CREATE INDEX sessions_user ON sessions(user_id);

-- A list of obligations. Establishing one carries the List Establishment Fee.
-- draft_id is the client's idempotency handle: resubmitting the same form draft is a no-op.
CREATE TABLE lists (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users(id),
  name TEXT NOT NULL,
  draft_id TEXT,                  -- client-supplied, unique per user when present
  fee_cents INTEGER NOT NULL DEFAULT 0,
  created_at INTEGER NOT NULL
);
CREATE INDEX lists_user ON lists(user_id, created_at DESC);
CREATE UNIQUE INDEX lists_draft ON lists(user_id, draft_id) WHERE draft_id IS NOT NULL;

-- One item of unfinished business. Filing, completing, reopening, escalating and amending
-- each carry their own fee. Deletion is not offered: Southbag does not delete.
-- transitions counts state changes; it versions the deterministic charge keys.
CREATE TABLE items (
  id TEXT PRIMARY KEY,
  list_id TEXT NOT NULL REFERENCES lists(id),
  user_id TEXT NOT NULL REFERENCES users(id),
  title TEXT NOT NULL,
  notes TEXT,
  due_at INTEGER,                 -- unix ms, optional
  urgent INTEGER NOT NULL DEFAULT 0,
  completed_at INTEGER,
  transitions INTEGER NOT NULL DEFAULT 0,
  draft_id TEXT,                  -- client-supplied, unique per user when present
  fee_cents INTEGER NOT NULL DEFAULT 0,   -- fees this item has attracted, all in
  created_at INTEGER NOT NULL
);
CREATE INDEX items_list ON items(list_id, created_at DESC);
CREATE INDEX items_user ON items(user_id, created_at DESC);
CREATE UNIQUE INDEX items_draft ON items(user_id, draft_id) WHERE draft_id IS NOT NULL;

-- Every fee Kevin has taken, itemised. Requesting the itemisation itself costs $0.10.
CREATE TABLE fee_ledger (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL,
  action TEXT NOT NULL,           -- list.establish, item.file, item.complete, ...
  ref_id TEXT,                    -- the list or item the fee concerns
  detail TEXT NOT NULL DEFAULT '',
  fee_cents INTEGER NOT NULL,
  created_at INTEGER NOT NULL
);
CREATE INDEX fee_ledger_user ON fee_ledger(user_id, created_at DESC);
