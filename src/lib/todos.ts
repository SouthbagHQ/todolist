// Filing obligations and taking Kevin's cut.
//
// Every action that writes paperwork costs a fee, charged to the user's Southbag Online
// Banking account BEFORE the row is written (Kevin does not extend credit). A charge the
// bank refuses - a frozen account, or the bank unreachable - means the paperwork is not
// filed. Retries are safe: list and item creation dedupe on the client's draft id (unique
// index plus a deterministic bank key), and state changes dedupe on the item's transition
// counter, so a retried click is a no-op instead of a second fee.

import { pileEvent } from './pile';
import type { Env, SessionUser } from '../env';
import { charge } from './banking';
import { newId, sha256 } from './ids';

// The fee schedule. Fees are final.
export const LIST_FEE_CENTS = 25;        // List Establishment Fee
export const ITEM_FEE_CENTS = 2;         // Form TODO-1 Lodging Fee, per item
export const COMPLETE_FEE_CENTS = 5;     // Completion Processing Fee
export const REOPEN_FEE_CENTS = 10;      // Reopening Fee (un-completing)
export const URGENT_FEE_CENTS = 50;      // Priority Escalation Fee
export const AMEND_FEE_CENTS = 1;        // Amendment Fee (title, notes, due date)
export const STATEMENT_FEE_CENTS = 10;   // Itemised Statement Request Fee

export const feeSchedule = () => ({
  list_cents: LIST_FEE_CENTS,
  item_cents: ITEM_FEE_CENTS,
  complete_cents: COMPLETE_FEE_CENTS,
  reopen_cents: REOPEN_FEE_CENTS,
  urgent_cents: URGENT_FEE_CENTS,
  amend_cents: AMEND_FEE_CENTS,
  statement_cents: STATEMENT_FEE_CENTS,
});

export const text = (value: unknown, max: number): string =>
  typeof value === 'string' ? value.trim().slice(0, max) : '';

/** Records a collected fee in the ledger so the statement can itemise it. */
async function recordFee(env: Env, userId: string, action: string, refId: string | null, detail: string, cents: number) {
  await env.DB.prepare(
    'INSERT INTO fee_ledger (id, user_id, action, ref_id, detail, fee_cents, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)')
    .bind(newId(), userId, action, refId, detail.slice(0, 200), cents, Date.now()).run();
}

export interface ListRow {
  id: string; user_id: string; name: string; fee_cents: number; created_at: number;
}

export interface ItemRow {
  id: string; list_id: string; user_id: string; title: string; notes: string | null;
  due_at: number | null; urgent: number; completed_at: number | null; transitions: number;
  fee_cents: number; created_at: number;
}

/** Establish a list. Charge first; a resubmitted draft is a no-op, never a second fee. */
export async function establishList(env: Env, user: SessionUser, name: string, draftId: string):
  Promise<{ status: 'established'; list: ListRow } | { status: 'duplicate'; list: ListRow }> {
  if (draftId) {
    const existing = await env.DB.prepare('SELECT * FROM lists WHERE user_id = ? AND draft_id = ?')
      .bind(user.id, draftId).first<ListRow>();
    if (existing) return { status: 'duplicate', list: existing };
  }
  const key = 'todolist-list-' + await sha256(`${user.id}|${draftId || newId()}|${name}`);
  await charge(env, user, LIST_FEE_CENTS, `List establishment: ${name}`.slice(0, 110), key);
  const id = newId();
  try {
    await env.DB.prepare('INSERT INTO lists (id, user_id, name, draft_id, fee_cents, created_at) VALUES (?, ?, ?, ?, ?, ?)')
      .bind(id, user.id, name, draftId || null, LIST_FEE_CENTS, Date.now()).run();
  } catch (error) {
    if (String(error).includes('UNIQUE') && draftId) {
      const twin = await env.DB.prepare('SELECT * FROM lists WHERE user_id = ? AND draft_id = ?')
        .bind(user.id, draftId).first<ListRow>();
      if (twin) return { status: 'duplicate', list: twin };
    }
    throw error;
  }
  await recordFee(env, user.id, 'list.establish', id, `List establishment: ${name}`, LIST_FEE_CENTS);
  await pileEvent(env, 'todo_list_created', user.id, { list_id: id, name });
  return { status: 'established', list: (await env.DB.prepare('SELECT * FROM lists WHERE id = ?').bind(id).first<ListRow>())! };
}

/** File one item. Charge first; a resubmitted draft is a no-op, never a second fee. */
export async function fileItem(env: Env, user: SessionUser, listId: string, title: string, notes: string | null, dueAt: number | null, draftId: string):
  Promise<{ status: 'filed'; item: ItemRow } | { status: 'duplicate'; item: ItemRow }> {
  if (draftId) {
    const existing = await env.DB.prepare('SELECT * FROM items WHERE user_id = ? AND draft_id = ?')
      .bind(user.id, draftId).first<ItemRow>();
    if (existing) return { status: 'duplicate', item: existing };
  }
  const key = 'todolist-item-' + await sha256(`${user.id}|${draftId || newId()}|${listId}|${title}`);
  await charge(env, user, ITEM_FEE_CENTS, `Form TODO-1 lodging: ${title}`.slice(0, 110), key);
  const id = newId();
  try {
    await env.DB.prepare(`INSERT INTO items (id, list_id, user_id, title, notes, due_at, draft_id, fee_cents, created_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`)
      .bind(id, listId, user.id, title, notes, dueAt, draftId || null, ITEM_FEE_CENTS, Date.now()).run();
  } catch (error) {
    if (String(error).includes('UNIQUE') && draftId) {
      const twin = await env.DB.prepare('SELECT * FROM items WHERE user_id = ? AND draft_id = ?')
        .bind(user.id, draftId).first<ItemRow>();
      if (twin) return { status: 'duplicate', item: twin };
    }
    throw error;
  }
  await recordFee(env, user.id, 'item.file', id, `Form TODO-1 lodging: ${title}`, ITEM_FEE_CENTS);
  await pileEvent(env, 'todo_item_filed', user.id, { item_id: id, list_id: listId, title, notes, due_at: dueAt });
  return { status: 'filed', item: (await env.DB.prepare('SELECT * FROM items WHERE id = ?').bind(id).first<ItemRow>())! };
}

export type Transition = 'complete' | 'reopen' | 'urgent' | 'unurgent';

const transitionFee: Record<Transition, number> = {
  complete: COMPLETE_FEE_CENTS,
  reopen: REOPEN_FEE_CENTS,
  urgent: URGENT_FEE_CENTS,
  unurgent: 0, // de-escalation is free; Kevin does not charge for mercy
};

const transitionAction: Record<Transition, string> = {
  complete: 'item.complete',
  reopen: 'item.reopen',
  urgent: 'item.urgent',
  unurgent: 'item.unurgent',
};

/**
 * Move an item to a new state. Charge first (the deterministic key is versioned by the item's
 * transition counter, so a retried transition dedupes at the bank); an item already in the
 * target state is a no-op, never a fee.
 */
export async function transitionItem(env: Env, user: SessionUser, item: ItemRow, kind: Transition):
  Promise<{ status: 'done'; item: ItemRow; fee_cents: number } | { status: 'unchanged'; item: ItemRow }> {
  const done = kind === 'complete' ? item.completed_at !== null
    : kind === 'reopen' ? item.completed_at === null
    : kind === 'urgent' ? item.urgent === 1
    : item.urgent === 0;
  if (done) return { status: 'unchanged', item };

  const fee = transitionFee[kind];
  const key = `todolist-${kind}-` + await sha256(`${item.id}|${item.transitions}`);
  if (fee > 0) {
    const label = kind === 'complete' ? `Completion processing: ${item.title}`
      : kind === 'reopen' ? `Reopening: ${item.title}`
      : `Priority escalation: ${item.title}`;
    await charge(env, user, fee, label.slice(0, 110), key);
  }

  const now = Date.now();
  const result = kind === 'complete'
    ? await env.DB.prepare('UPDATE items SET completed_at = ?, transitions = transitions + 1, fee_cents = fee_cents + ? WHERE id = ? AND completed_at IS NULL')
        .bind(now, fee, item.id).run()
    : kind === 'reopen'
    ? await env.DB.prepare('UPDATE items SET completed_at = NULL, transitions = transitions + 1, fee_cents = fee_cents + ? WHERE id = ? AND completed_at IS NOT NULL')
        .bind(fee, item.id).run()
    : kind === 'urgent'
    ? await env.DB.prepare('UPDATE items SET urgent = 1, transitions = transitions + 1, fee_cents = fee_cents + ? WHERE id = ? AND urgent = 0')
        .bind(fee, item.id).run()
    : await env.DB.prepare('UPDATE items SET urgent = 0, transitions = transitions + 1 WHERE id = ? AND urgent = 1')
        .bind(item.id).run();
  if (!result.meta.changes) {
    // A twin request beat us to the transition; the bank deduped the charge (same key).
    const current = (await env.DB.prepare('SELECT * FROM items WHERE id = ?').bind(item.id).first<ItemRow>())!;
    return { status: 'unchanged', item: current };
  }
  if (fee > 0) {
    const label = kind === 'complete' ? `Completion processing: ${item.title}`
      : kind === 'reopen' ? `Reopening: ${item.title}`
      : `Priority escalation: ${item.title}`;
    await recordFee(env, user.id, transitionAction[kind], item.id, label, fee);
  }
  const updated = (await env.DB.prepare('SELECT * FROM items WHERE id = ?').bind(item.id).first<ItemRow>())!;
  await pileEvent(env, `todo_item_${kind === 'complete' ? 'completed' : kind === 'reopen' ? 'reopened' : kind === 'urgent' ? 'escalated' : 'deescalated'}`, user.id, { item_id: item.id, list_id: item.list_id, title: item.title, fee_cents: fee });
  return { status: 'done', item: updated, fee_cents: fee };
}

/** Amend the filed paperwork (title, notes, due date). The Amendment Fee applies. */
export async function amendItem(env: Env, user: SessionUser, item: ItemRow, title: string, notes: string | null, dueAt: number | null):
  Promise<{ status: 'amended'; item: ItemRow } | { status: 'unchanged'; item: ItemRow }> {
  if (title === item.title && notes === (item.notes ?? null) && dueAt === (item.due_at ?? null)) {
    return { status: 'unchanged', item };
  }
  const key = 'todolist-amend-' + await sha256(`${item.id}|${item.transitions}|${title}|${notes ?? ''}|${dueAt ?? ''}`);
  await charge(env, user, AMEND_FEE_CENTS, `Amendment: ${item.title}`.slice(0, 110), key);
  await env.DB.prepare('UPDATE items SET title = ?, notes = ?, due_at = ?, fee_cents = fee_cents + ? WHERE id = ?')
    .bind(title, notes, dueAt, AMEND_FEE_CENTS, item.id).run();
  await recordFee(env, user.id, 'item.amend', item.id, `Amendment: ${title}`, AMEND_FEE_CENTS);
  await pileEvent(env, 'todo_item_amended', user.id, { item_id: item.id, title, notes, due_at: dueAt });
  return { status: 'amended', item: (await env.DB.prepare('SELECT * FROM items WHERE id = ?').bind(item.id).first<ItemRow>())! };
}

/** The itemised statement itself attracts the Statement Request Fee. */
export async function chargeStatement(env: Env, user: SessionUser) {
  const key = 'todolist-statement-' + await sha256(`${user.id}|${Date.now()}`);
  await charge(env, user, STATEMENT_FEE_CENTS, 'Itemised statement request', key);
  await recordFee(env, user.id, 'account.statement', null, 'Itemised statement request', STATEMENT_FEE_CENTS);
}
