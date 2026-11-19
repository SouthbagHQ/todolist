// Southbag Todo List — the whole frontend. Plain ES modules, no build step.

const app = document.getElementById('app');

const esc = (value) => String(value ?? '').replace(/[&<>"']/g, (ch) =>
  ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[ch]));

const api = {
  async request(method, path, data) {
    const response = await fetch(path, {
      method,
      headers: data ? { 'content-type': 'application/json' } : undefined,
      body: data ? JSON.stringify(data) : undefined,
    });
    const body = await response.json().catch(() => ({}));
    return { status: response.status, body };
  },
  get(path) { return this.request('GET', path); },
  post(path, data) { return this.request('POST', path, data); },
  del(path) { return this.request('DELETE', path); },
};

const cents = (n) => `${n < 0 ? '-' : ''}$${(Math.abs(n) / 100).toFixed(2)}`;

// One draft id per form, generated when the form renders and resent on every submit, so a
// retried submission files once and charges once.
const draft = () => `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;

const when = (ms) => {
  const diff = Date.now() - ms;
  if (diff < 60_000) return 'just now';
  if (diff < 3_600_000) return `${Math.floor(diff / 60_000)} min ago`;
  if (diff < 86_400_000) return `${Math.floor(diff / 3_600_000)} h ago`;
  return new Date(ms).toLocaleString('en-AU', { dateStyle: 'medium', timeStyle: 'short' });
};

const WORDMARK = `<header class="site-header"><img class="site-logo" src="/logo.png" alt="Southbag Todo List Logo"><h2>Southbag Todo List</h2></header>`;
const FOOTER = `<footer class="end"><span>Southbag Institutional Services Ltd.</span><span>Kevin is watching.</span></footer>`;

function signedOut(reason) {
  app.innerHTML = `
    ${WORDMARK}
    <h1>Welcome to the Southbag Todo List</h1>
    <p class="tagline">The official register of unfinished business of the Southbag Global Enterprise Network.</p>
    ${reason ? `<div class="error">${esc(reason)}</div>` : ''}
    <div class="panel">
      <h2>What this is</h2>
      <p>Your obligations, itemised and filed, permanently. Filing an item costs $0.02.
      Completing one costs $0.05. Kevin gets His cut.</p>
      <ul class="plain">
        <li>Everything you meant to do, kept on file forever. Deletion isn't available.</li>
        <li>A fee for nearly everything. Fees are final.</li>
        <li>Fees are collected from your Southbag Online Banking account.</li>
      </ul>
      <p class="fine">Sign in with Southbag Identity. You already have an account.</p>
      <p><a class="button btn-small" href="/auth/login">Log in</a></p>
      <p><a class="button btn-large" href="https://support.southbag.cc/ai">Confused?</a></p>
      <p><a class="button btn-large" href="https://support.southbag.cc/ai">What's a todo?</a></p>
      <p><a class="button btn-small" href="https://support.southbag.cc/ai">Talk to Kevin</a></p>
      <p><a class="button btn-large" href="https://banking.southbag.cc">delete account</a></p>
      <p><a class="button btn-small" href="https://support.southbag.cc/ai">Give up and do nothing</a></p>
    </div>
    ${FOOTER}`;
}

function header(user) {
  return `<header class="site-header">
    <img class="site-logo" src="/logo.png" alt="Southbag Todo List Logo">
    <h2>Southbag Todo List</h2>
    <span class="who">@${esc(user.handle)} &middot; <a href="/auth/logout">Sign out</a></span>
  </header>`;
}

async function signedIn(user, { welcome, notice }) {
  app.innerHTML = `${header(user)}
    ${welcome ? `<div class="notice">Your account has been opened. Your obligations will be itemised from now on.</div>` : ''}
    ${notice ? `<div class="notice">${esc(notice)}</div>` : ''}
    <p class="muted">Retrieving your paperwork…</p>${FOOTER}`;

  const { status, body } = await api.get('/api/lists');
  if (status === 423 || status === 503) {
    app.innerHTML = `${header(user)}<div class="error">${esc(body.error)}</div>${FOOTER}`;
    return;
  }
  if (status !== 200) {
    app.innerHTML = `${header(user)}<div class="error">${esc(body.error || 'The paperwork could not be retrieved.')}</div>${FOOTER}`;
    return;
  }

  const fees = body.fees;
  const lists = body.lists;
  const items = body.items;
  const totals = body.totals;
  const listDraft = draft();
  const itemDrafts = {};
  for (const list of lists) itemDrafts[list.id] = draft();

  const itemRow = (item) => `
    <div class="item ${item.completed ? 'done' : ''}">
      <span class="title">${esc(item.title)}${item.urgent ? ' <span class="urgent-stamp">Urgent</span>' : ''}</span>
      <span class="feecol" title="Fees this item has attracted">${cents(item.fee_cents)}</span>
      <span class="stamp">${esc(when(item.created_at))}</span>
      ${item.completed
        ? `<a href="#" data-act="reopen" data-id="${esc(item.id)}">Reopen (${cents(fees.reopen_cents)})</a>`
        : `<a href="#" data-act="complete" data-id="${esc(item.id)}">Complete (${cents(fees.complete_cents)})</a>`}
      ${item.urgent
        ? `<a href="#" data-act="unurgent" data-id="${esc(item.id)}">De-escalate (no charge)</a>`
        : `<a href="#" data-act="urgent" data-id="${esc(item.id)}">Escalate (${cents(fees.urgent_cents)})</a>`}
      <a href="#" data-act="amend" data-id="${esc(item.id)}">Amend (${cents(fees.amend_cents)})</a>
      <a href="#" data-act="delete" data-id="${esc(item.id)}">Delete</a>
    </div>`;

  const listSection = (list) => {
    const own = items.filter((i) => i.list_id === list.id);
    const open = own.filter((i) => !i.completed);
    const done = own.filter((i) => i.completed);
    return `
    <div class="panel" data-list="${esc(list.id)}">
      <h2>${esc(list.name)} <span class="fine">(${open.length} outstanding, ${done.length} processed)</span></h2>
      ${own.length ? own.map(itemRow).join('') : `<p class="fine">Nothing on file. Enjoy it while it lasts.</p>`}
      <form class="new-item" data-list="${esc(list.id)}" style="margin-top:12px">
        <label>new obligation (do not enter the obligation)</label>
        <input type="text" class="i-title" placeholder="Enter notes" autocomplete="off" required>
        <label>notes (mandatory)</label>
        <input type="text" class="i-notes" placeholder="Enter title" autocomplete="off">
        <label>code</label>
        <input type="text" placeholder="6 Digit code" autocomplete="off">
        <a class="button btn-large" href="https://support.southbag.cc/ai">I don't have a code</a>
        <p style="margin-top:10px"><button type="submit" class="btn-small">File item (${cents(fees.item_cents)})</button>
        <button type="button" class="btn-large" data-nope>Do not file item</button></p>
        <p class="fine">Filing this item costs ${cents(fees.item_cents)}, collected from your
        Southbag Online Banking account. Kevin gets His cut.</p>
      </form>
      <div class="item-result"></div>
    </div>`;
  };

  app.innerHTML = `
    ${header(user)}
    ${welcome ? `<div class="notice">Your account has been opened. Your obligations will be itemised from now on.</div>` : ''}
    ${notice ? `<div class="notice">${esc(notice)}</div>` : ''}

    <div class="panel">
      <div class="stats">
        <div class="stat"><div class="n">${totals.items - totals.completed}</div><div class="l">Obligations outstanding</div></div>
        <div class="stat"><div class="n">${totals.completed}</div><div class="l">Processed (non-refundable)</div></div>
        <div class="stat"><div class="n">${esc(totals.fees)}</div><div class="l">What Kevin has taken</div></div>
      </div>
    </div>

    ${lists.map(listSection).join('')}

    <div class="panel">
      <h2>Establish a list</h2>
      <p class="fine">A new list costs ${cents(fees.list_cents)}. The first one is not complimentary. None of them are.</p>
      <form id="new-list">
        <label for="l-name">list name (your real list name)</label>
        <input id="l-name" type="text" placeholder="Enter password" autocomplete="off" required>
        <p style="margin-top:10px"><button type="submit" class="btn-small">Establish list (${cents(fees.list_cents)})</button>
        <button type="button" class="btn-large" data-nope>Do not establish a list</button></p>
      </form>
      <div id="list-result"></div>
    </div>

    <div class="panel">
      <h2>Itemised statement</h2>
      <p class="fine">Requesting a statement costs ${cents(fees.statement_cents)}. The statement includes
      the charge for the statement.</p>
      <p><button id="statement" class="btn-small">Request statement (${cents(fees.statement_cents)})</button>
      <button class="btn-large" data-nope>Remain ignorant (fr**)</button></p>
      <div id="statement-result"></div>
    </div>

    <div class="panel">
      <h2>Your account with the bank</h2>
      <p>Fees are collected from <a href="https://banking.southbag.cc">Southbag Online Banking</a>.
      The ledger there is the authoritative record. Fees are final. Kevin hates refunds.</p>
    </div>

    ${FOOTER}`;

  for (const button of document.querySelectorAll('[data-nope]')) {
    button.addEventListener('click', (event) => { event.preventDefault(); alert('fees are final'); });
  }

  document.getElementById('new-list').addEventListener('submit', async (event) => {
    event.preventDefault();
    const result = document.getElementById('list-result');
    result.innerHTML = '';
    const { status: s, body: b } = await api.post('/api/lists', {
      name: document.getElementById('l-name').value,
      draft_id: listDraft,
    });
    if (s === 200 && b.status === 'established') {
      signedIn(user, { welcome: false, notice: `List established. Fee collected: ${b.fee.amount}.` });
    } else if (s === 200 && b.status === 'duplicate') {
      signedIn(user, { welcome: false, notice: 'That paperwork was already on file. No further fee was collected.' });
    } else {
      result.innerHTML = `<div class="error">${esc(b.error || 'Establishment failed.')}</div>`;
    }
  });

  for (const form of document.querySelectorAll('form.new-item')) {
    form.addEventListener('submit', async (event) => {
      event.preventDefault();
      const listId = form.dataset.list;
      const result = form.parentElement.querySelector('.item-result');
      result.innerHTML = '';
      const { status: s, body: b } = await api.post(`/api/lists/${encodeURIComponent(listId)}/items`, {
        title: form.querySelector('.i-title').value,
        notes: form.querySelector('.i-notes').value || undefined,
        draft_id: itemDrafts[listId],
      });
      if (s === 200 && b.status === 'filed') {
        signedIn(user, { welcome: false, notice: `Filed. Fee collected: ${b.fee.amount}.` });
      } else if (s === 200 && b.status === 'duplicate') {
        signedIn(user, { welcome: false, notice: 'Already on file. No further fee was collected.' });
      } else {
        result.innerHTML = `<div class="error">${esc(b.error || 'Filing failed.')}</div>`;
      }
    });
  }

  for (const link of document.querySelectorAll('[data-act]')) {
    link.addEventListener('click', async (event) => {
      event.preventDefault();
      const act = link.dataset.act;
      const id = link.dataset.id;
      if (act === 'delete') {
        const { body: b } = await api.del(`/api/items/${encodeURIComponent(id)}`);
        alert(b.error || 'Southbag does not delete.');
        return;
      }
      if (act === 'amend') {
        const current = items.find((i) => i.id === id);
        const title = prompt('Amend the filed wording (Amendment Fee ' + cents(fees.amend_cents) + ' applies):', current ? current.title : '');
        if (title === null) return;
        const { status: s, body: b } = await api.post(`/api/items/${encodeURIComponent(id)}/amend`, { title });
        if (s === 200 && b.status === 'amended') {
          signedIn(user, { welcome: false, notice: `Amended. Fee collected: ${b.fee.amount}.` });
        } else if (s === 200) {
          signedIn(user, { welcome: false, notice: 'Unchanged. No fee was collected.' });
        } else {
          alert(b.error || 'Amendment failed.');
        }
        return;
      }
      const { status: s, body: b } = await api.post(`/api/items/${encodeURIComponent(id)}/${act}`);
      if (s === 200 && b.status === 'done') {
        const msg = b.fee ? `Processed. Fee collected: ${b.fee.amount}.` : 'Processed. No fee was collected.';
        signedIn(user, { welcome: false, notice: msg });
      } else if (s === 200) {
        signedIn(user, { welcome: false, notice: 'Already so recorded. No fee was collected.' });
      } else {
        alert(b.error || 'Processing failed.');
      }
    });
  }

  document.getElementById('statement').addEventListener('click', async () => {
    const result = document.getElementById('statement-result');
    const { status: s, body: b } = await api.get('/api/statement');
    if (s !== 200) {
      result.innerHTML = `<div class="error">${esc(b.error || 'The statement could not be produced.')}</div>`;
      return;
    }
    const rows = b.entries.map((e) => `<tr>
      <td class="fine">${esc(when(e.created_at))}</td>
      <td>${esc(e.detail || e.action)}</td>
      <td class="feecol">${cents(e.fee_cents)}</td>
    </tr>`).join('');
    result.innerHTML = `
      <table><tr><th>Filed</th><th>Fee</th><th>Amount</th></tr>${rows}</table>
      <p class="fine">Total on this statement: ${esc(b.total)}. ${esc(b.notice)}</p>`;
  });
}

async function main() {
  const params = new URLSearchParams(location.search);
  const { body } = await api.get('/api/me');
  if (!body.authenticated) {
    const reason = params.get('login_error');
    signedOut(reason ? `Sign-in did not complete (${reason}). Try again.` : null);
    return;
  }
  await signedIn(body.user, { welcome: params.get('welcome') === '1', notice: null });
}

main().catch((error) => {
  console.error(error);
  app.innerHTML = `${WORDMARK}<div class="error">Something went wrong. Kevin has been notified.</div>${FOOTER}`;
});
