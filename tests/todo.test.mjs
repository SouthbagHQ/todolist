import assert from 'node:assert/strict';
import { test } from 'node:test';

const BASE = process.env.BASE || 'http://localhost:8799';

const json = async (response) => ({ status: response.status, body: await response.json().catch(() => ({})) });

const call = (method, path, { cookie, data } = {}) => {
  const headers = {};
  if (cookie) headers.cookie = `southbag_todolist_session=${cookie}`;
  if (data) headers['content-type'] = 'application/json';
  return fetch(BASE + path, { method, headers, body: data ? JSON.stringify(data) : undefined }).then(json);
};

const as = (who) => ({
  get: (path) => call('GET', path, { cookie: `dev-${who}` }),
  post: (path, data) => call('POST', path, { cookie: `dev-${who}`, data }),
  del: (path) => call('DELETE', path, { cookie: `dev-${who}` }),
});

const alice = as('alice'), bob = as('bob'), erin = as('erin'), frank = as('frank');

test('/api/me answers signed-out and signed-in', async () => {
  const out = await call('GET', '/api/me');
  assert.equal(out.body.authenticated, false);
  const ina = await alice.get('/api/me');
  assert.equal(ina.body.authenticated, true);
  assert.equal(ina.body.user.handle, 'alice');
  assert.equal(ina.body.fees.list_cents, 25);
  assert.equal(ina.body.fees.item_cents, 2);
});

test('establish a list, then file an item; fees are recorded', async () => {
  const list = await alice.post('/api/lists', { name: 'Chores', draft_id: 'd-list-1' });
  assert.equal(list.status, 200, JSON.stringify(list.body));
  assert.equal(list.body.status, 'established');
  assert.equal(list.body.list.name, 'Chores');
  assert.equal(list.body.fee.amount, '$0.25');

  const item = await alice.post(`/api/lists/${list.body.list.id}/items`, { title: 'Buy milk', notes: 'Full cream', draft_id: 'd-item-1' });
  assert.equal(item.status, 200, JSON.stringify(item.body));
  assert.equal(item.body.status, 'filed');
  assert.equal(item.body.fee.amount, '$0.02');

  const state = await alice.get('/api/lists');
  assert.equal(state.body.lists.length, 1);
  assert.equal(state.body.items.length, 1);
  assert.equal(state.body.items[0].title, 'Buy milk');
  assert.equal(state.body.items[0].notes, 'Full cream');
  assert.equal(state.body.totals.fees_cents, 27);
});

test('resubmitting the same draft is a no-op, never a second fee', async () => {
  const again = await alice.post('/api/lists', { name: 'Chores', draft_id: 'd-list-1' });
  assert.equal(again.status, 200);
  assert.equal(again.body.status, 'duplicate');
  assert.equal(again.body.fee, null);

  const lists = await alice.get('/api/lists');
  assert.equal(lists.body.lists.length, 1);
  assert.equal(lists.body.totals.fees_cents, 27, 'no second charge');

  const itemAgain = await alice.post(`/api/lists/${again.body.list.id}/items`, { title: 'Buy milk', draft_id: 'd-item-1' });
  assert.equal(itemAgain.body.status, 'duplicate');
  const after = await alice.get('/api/lists');
  assert.equal(after.body.items.length, 1);
  assert.equal(after.body.totals.fees_cents, 27);
});

test('complete, reopen, escalate, de-escalate; fees stack on the item', async () => {
  const { body: { lists } } = await alice.get('/api/lists');
  const item = (await alice.get('/api/lists')).body.items[0];

  const complete = await alice.post(`/api/items/${item.id}/complete`);
  assert.equal(complete.status, 200, JSON.stringify(complete.body));
  assert.equal(complete.body.status, 'done');
  assert.equal(complete.body.item.completed, true);
  assert.equal(complete.body.fee.amount, '$0.05');

  // Already complete: no fee, no change.
  const again = await alice.post(`/api/items/${item.id}/complete`);
  assert.equal(again.body.status, 'unchanged');
  assert.equal(again.body.fee, null);

  const reopen = await alice.post(`/api/items/${item.id}/reopen`);
  assert.equal(reopen.body.status, 'done');
  assert.equal(reopen.body.item.completed, false);
  assert.equal(reopen.body.fee.amount, '$0.10');

  const urgent = await alice.post(`/api/items/${item.id}/urgent`);
  assert.equal(urgent.body.status, 'done');
  assert.equal(urgent.body.item.urgent, true);
  assert.equal(urgent.body.fee.amount, '$0.50');

  const unurgent = await alice.post(`/api/items/${item.id}/unurgent`);
  assert.equal(unurgent.body.status, 'done');
  assert.equal(unurgent.body.fee, null, 'mercy is free');

  const state = await alice.get('/api/lists');
  const updated = state.body.items.find((i) => i.id === item.id);
  assert.equal(updated.fee_cents, 2 + 5 + 10 + 50, 'item ledger: filing + complete + reopen + escalate');
  assert.equal(state.body.totals.fees_cents, 27 + 5 + 10 + 50);
  assert.ok(lists.length === 1);
});

test('amend charges the Amendment Fee; a no-op amend is free', async () => {
  const item = (await alice.get('/api/lists')).body.items[0];
  const noop = await alice.post(`/api/items/${item.id}/amend`, { title: item.title });
  assert.equal(noop.body.status, 'unchanged');

  const amend = await alice.post(`/api/items/${item.id}/amend`, { title: 'Buy oat milk', notes: null });
  assert.equal(amend.status, 200, JSON.stringify(amend.body));
  assert.equal(amend.body.status, 'amended');
  assert.equal(amend.body.item.title, 'Buy oat milk');
  assert.equal(amend.body.item.notes, null);
  assert.equal(amend.body.fee.amount, '$0.01');
});

test('deletion is refused: Southbag does not delete', async () => {
  const item = (await alice.get('/api/lists')).body.items[0];
  const del = await alice.del(`/api/items/${item.id}`);
  assert.equal(del.status, 403);
  assert.match(del.body.error, /does not delete/);
  const list = (await alice.get('/api/lists')).body.lists[0];
  const delList = await alice.del(`/api/lists/${list.id}`);
  assert.equal(delList.status, 403);
});

test('the itemised statement costs $0.10 and includes its own charge', async () => {
  const statement = await alice.get('/api/statement');
  assert.equal(statement.status, 200, JSON.stringify(statement.body));
  assert.equal(statement.body.statement_fee.amount, '$0.10');
  const actions = statement.body.entries.map((e) => e.action);
  assert.ok(actions.includes('list.establish'));
  assert.ok(actions.includes('item.file'));
  assert.ok(actions.includes('item.complete'));
  assert.ok(actions.includes('item.reopen'));
  assert.ok(actions.includes('item.urgent'));
  assert.ok(actions.includes('item.amend'));
  assert.ok(actions.includes('account.statement'), 'the statement bills itself');
  const total = statement.body.entries.reduce((s, e) => s + e.fee_cents, 0);
  assert.equal(total, 25 + 2 + 5 + 10 + 50 + 1 + 10);
});

test('lists and items are private: strangers get 401, other users get 404', async () => {
  const anon = await call('GET', '/api/lists');
  assert.equal(anon.status, 401);
  const aliceList = (await alice.get('/api/lists')).body.lists[0];
  const bobSees = await bob.post(`/api/lists/${aliceList.id}/items`, { title: 'intrude', draft_id: 'd-bob-1' });
  assert.equal(bobSees.status, 404);
  const aliceItem = (await alice.get('/api/lists')).body.items[0];
  const bobActs = await bob.post(`/api/items/${aliceItem.id}/complete`);
  assert.equal(bobActs.status, 404);
});

test('a frozen account cannot file (423); unknown status fails closed (503)', async () => {
  const frozen = await erin.post('/api/lists', { name: 'Nope', draft_id: 'd-erin-1' });
  assert.equal(frozen.status, 423);
  assert.match(frozen.body.error, /frozen/);
  const frozenRead = await erin.get('/api/lists');
  assert.equal(frozenRead.status, 423);
  const unknown = await frank.get('/api/lists');
  assert.equal(unknown.status, 503);
  const unknownWrite = await frank.post('/api/lists', { name: 'Nope', draft_id: 'd-frank-1' });
  assert.equal(unknownWrite.status, 503);
});

test('input validation: name/title required, due date sane, list cap paperwork', async () => {
  const noName = await alice.post('/api/lists', { name: '  ', draft_id: 'd-x-1' });
  assert.equal(noName.status, 400);
  const list = (await alice.get('/api/lists')).body.lists[0];
  const noTitle = await alice.post(`/api/lists/${list.id}/items`, { title: '', draft_id: 'd-x-2' });
  assert.equal(noTitle.status, 400);
  const badDue = await alice.post(`/api/lists/${list.id}/items`, { title: 'Time travel', due_at: -5, draft_id: 'd-x-3' });
  assert.equal(badDue.status, 400);
});

test('a second list and due dates work', async () => {
  const list = await bob.post('/api/lists', { name: 'Work', draft_id: 'd-bob-list' });
  assert.equal(list.status, 200);
  const due = Date.now() + 86400000;
  const item = await bob.post(`/api/lists/${list.body.list.id}/items`, { title: 'File Form TODO-1', due_at: due, draft_id: 'd-bob-item' });
  assert.equal(item.status, 200);
  assert.equal(item.body.item.due_at, due);
});
