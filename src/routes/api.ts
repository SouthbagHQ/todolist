// The website's own API: who you are, your lists and items, the fee ledger, and the
// paperwork actions (establish, file, complete, reopen, escalate, amend). Deletion is refused.

import { Hono } from 'hono';
import type { AppEnv, Env, SessionUser } from '../env';
import { session } from '../lib/auth';
import { body, fail, str } from '../lib/http';
import { centralStatus, FROZEN_TEXT, STATUS_UNKNOWN_TEXT } from '../lib/identity';
import {
  amendItem, chargeStatement, establishList, feeSchedule, fileItem, transitionItem,
  type ItemRow, type ListRow, type Transition,
} from '../lib/todos';
import { money } from '../lib/banking';

const app = new Hono<AppEnv>();

/** Session user with the central freeze answer enforced fresh. */
async function requireFreshUser(request: Request, env: Env): Promise<SessionUser> {
  const user = await session(request, env);
  if (!user) fail(401, 'Log in to do that.');
  const central = await centralStatus(env, user.id);
  if (central === 'unknown') fail(503, STATUS_UNKNOWN_TEXT);
  if (central !== 'off' && central.frozen) fail(423, FROZEN_TEXT);
  return user;
}

/** Turns a bank refusal into the right refusal of our own. */
function chargeFailed(error: unknown): never {
  const message = error instanceof Error ? error.message : String(error);
  if (message.includes('frozen')) fail(423, FROZEN_TEXT);
  console.error('charge failed', error);
  fail(503, 'Southbag Online Banking could not collect the fee, so the paperwork was not filed. Try again shortly.');
}

const listJson = (row: ListRow) => ({
  id: row.id,
  name: row.name,
  fee_cents: row.fee_cents,
  created_at: row.created_at,
});

const itemJson = (row: ItemRow) => ({
  id: row.id,
  list_id: row.list_id,
  title: row.title,
  notes: row.notes,
  due_at: row.due_at,
  urgent: !!row.urgent,
  completed: row.completed_at !== null,
  completed_at: row.completed_at,
  fee_cents: row.fee_cents,
  created_at: row.created_at,
});

app.get('/me', async c => {
  const user = await session(c.req.raw, c.env);
  if (!user) return c.json({ authenticated: false });
  return c.json({
    authenticated: true,
    user: { id: user.id, handle: user.handle, name: user.name, email: user.email },
    fees: feeSchedule(),
  });
});

/** The user's lists with their items, plus the running totals. Free: even Southbag lets you read your own sentence. */
app.get('/lists', async c => {
  const user = await requireFreshUser(c.req.raw, c.env);
  const db = c.env.DB;
  const lists = (await db.prepare('SELECT * FROM lists WHERE user_id = ? ORDER BY created_at ASC')
    .bind(user.id).all<ListRow>()).results;
  const items = (await db.prepare('SELECT * FROM items WHERE user_id = ? ORDER BY created_at ASC')
    .bind(user.id).all<ItemRow>()).results;
  const totals = await db.prepare(
    `SELECT (SELECT COUNT(*) FROM items WHERE user_id = ?) AS items,
            (SELECT COUNT(*) FROM items WHERE user_id = ? AND completed_at IS NOT NULL) AS completed,
            (SELECT COALESCE(SUM(fee_cents), 0) FROM fee_ledger WHERE user_id = ?) AS fees_cents`)
    .bind(user.id, user.id, user.id)
    .first<{ items: number; completed: number; fees_cents: number }>();
  return c.json({
    lists: lists.map(listJson),
    items: items.map(itemJson),
    totals: {
      items: totals?.items ?? 0,
      completed: totals?.completed ?? 0,
      fees_cents: totals?.fees_cents ?? 0,
      fees: money(totals?.fees_cents ?? 0),
    },
    fees: feeSchedule(),
  });
});

/** Establish a list. The List Establishment Fee applies. */
app.post('/lists', async c => {
  const user = await requireFreshUser(c.req.raw, c.env);
  const doc = await body<{ name?: string; draft_id?: string }>(c);
  const name = str(doc.name, 80);
  if (!name) fail(400, 'A list needs a name.');
  const draftId = str(doc.draft_id, 80);
  const count = await c.env.DB.prepare('SELECT COUNT(*) AS count FROM lists WHERE user_id = ?')
    .bind(user.id).first<{ count: number }>();
  if ((count?.count ?? 0) >= 50) fail(409, 'Fifty lists is enough paperwork for anyone.');
  let outcome;
  try {
    outcome = await establishList(c.env, user, name, draftId);
  } catch (error) { chargeFailed(error); }
  return c.json({
    status: outcome!.status,
    list: listJson(outcome!.list),
    fee: outcome!.status === 'established' ? { amount_cents: 25, amount: money(25) } : null,
  });
});

async function ownList(env: Env, userId: string, listId: string): Promise<ListRow> {
  const list = await env.DB.prepare('SELECT * FROM lists WHERE id = ? AND user_id = ?')
    .bind(listId, userId).first<ListRow>();
  if (!list) fail(404, 'No such list.');
  return list;
}

async function ownItem(env: Env, userId: string, itemId: string): Promise<ItemRow> {
  const item = await env.DB.prepare('SELECT * FROM items WHERE id = ? AND user_id = ?')
    .bind(itemId, userId).first<ItemRow>();
  if (!item) fail(404, 'No such item.');
  return item;
}

const parseDue = (value: unknown): number | null => {
  if (value === undefined || value === null || value === '') return null;
  const ts = Number(value);
  if (!Number.isFinite(ts) || ts <= 0) fail(400, 'due_at must be a UNIX epoch timestamp in milliseconds.');
  if (ts > Date.now() + 100 * 365 * 86400000) fail(400, 'Even Southbag cannot process a due date that far away.');
  return Math.floor(ts);
};

/** File an item on a list. Form TODO-1 Lodging Fee applies. */
app.post('/lists/:id/items', async c => {
  const user = await requireFreshUser(c.req.raw, c.env);
  const list = await ownList(c.env, user.id, c.req.param('id'));
  const doc = await body<{ title?: string; notes?: string; due_at?: unknown; draft_id?: string }>(c);
  const title = str(doc.title, 200);
  if (!title) fail(400, 'An item needs a title.');
  const notes = str(doc.notes, 2000) || null;
  const dueAt = parseDue(doc.due_at);
  const draftId = str(doc.draft_id, 80);
  let outcome;
  try {
    outcome = await fileItem(c.env, user, list.id, title, notes, dueAt, draftId);
  } catch (error) { chargeFailed(error); }
  return c.json({
    status: outcome!.status,
    item: itemJson(outcome!.item),
    fee: outcome!.status === 'filed' ? { amount_cents: 2, amount: money(2) } : null,
  });
});

/** Amend an item's title, notes or due date. The Amendment Fee applies. */
app.post('/items/:id/amend', async c => {
  const user = await requireFreshUser(c.req.raw, c.env);
  const item = await ownItem(c.env, user.id, c.req.param('id'));
  const doc = await body<{ title?: string; notes?: string; due_at?: unknown }>(c);
  const title = str(doc.title, 200) || item.title;
  const notes = doc.notes === undefined ? item.notes : str(doc.notes, 2000) || null;
  const dueAt = doc.due_at === undefined ? item.due_at : parseDue(doc.due_at);
  let outcome;
  try {
    outcome = await amendItem(c.env, user, item, title, notes, dueAt);
  } catch (error) { chargeFailed(error); }
  return c.json({
    status: outcome!.status,
    item: itemJson(outcome!.item),
    fee: outcome!.status === 'amended' ? { amount_cents: 1, amount: money(1) } : null,
  });
});

/** Complete, reopen, escalate or de-escalate an item. Each has its fee (mercy is free). */
app.post('/items/:id/:action', async c => {
  const user = await requireFreshUser(c.req.raw, c.env);
  const action = c.req.param('action') as Transition;
  if (!['complete', 'reopen', 'urgent', 'unurgent'].includes(action)) fail(404, 'Not found.');
  const item = await ownItem(c.env, user.id, c.req.param('id'));
  let outcome;
  try {
    outcome = await transitionItem(c.env, user, item, action);
  } catch (error) { chargeFailed(error); }
  return c.json({
    status: outcome!.status,
    item: itemJson(outcome!.item),
    fee: outcome!.status === 'done' && outcome!.fee_cents > 0
      ? { amount_cents: outcome!.fee_cents, amount: money(outcome!.fee_cents) } : null,
  });
});

/** The itemised statement of everything Kevin has taken. The statement itself costs $0.10. */
app.get('/statement', async c => {
  const user = await requireFreshUser(c.req.raw, c.env);
  try {
    await chargeStatement(c.env, user);
  } catch (error) { chargeFailed(error); }
  const rows = (await c.env.DB.prepare(
    'SELECT action, ref_id, detail, fee_cents, created_at FROM fee_ledger WHERE user_id = ? ORDER BY created_at DESC LIMIT 200')
    .bind(user.id).all()).results;
  const total = rows.reduce((sum, row) => sum + (row.fee_cents as number), 0);
  return c.json({
    entries: rows,
    total_cents: total,
    total: money(total),
    statement_fee: { amount_cents: 10, amount: money(10) },
    notice: 'This statement was itself charged. It appears above. Fees are final.',
  });
});

/** Southbag does not delete. A deleted item would be an admission the paperwork was unnecessary. */
app.delete('/items/:id', c => {
  fail(403, 'Southbag does not delete. The item remains on file. Fees are final.');
});
app.delete('/lists/:id', c => {
  fail(403, 'Southbag does not delete. The list remains on file. Fees are final.');
});

export default app;
