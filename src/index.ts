import { DurableObject } from 'cloudflare:workers';
import { nanoid } from 'nanoid';

import { TripData, Participant, Expense, ExpenseSplit, Settlement } from './models';

export { Trip } from './models';

const PARTICIPANT_PREVIEW_COUNT = 3;

// ---- Worker ----

function getTripStub(env: Env, tripId: string) {
  return env.TRIP.get(env.TRIP.idFromName(tripId));
}

export default {
  async fetch(request: Request, env: Env): Promise<Response> {
    const url = new URL(request.url);
    const method = request.method;
    const pathname = url.pathname;

    // POST /trips — create a new trip
    if (method === 'POST' && pathname === '/trips') {
      const form = await request.formData();
      const name = (form.get('name') as string | null)?.trim();
      if (!name) return new Response('Name required', { status: 400 });

      const tripId = nanoid();
      const stub = getTripStub(env, tripId);
      await stub.initTrip(tripId, name);

      return Response.redirect(new URL(`/trips/${tripId}`, url).toString(), 303);
    }

    // GET /trips — trip list partial for index page
    if (method === 'GET' && pathname === '/trips') {
      const tripIds = url.searchParams.getAll('id');
      const stubs = tripIds.map((id) => getTripStub(env, id));
      const summaries = await Promise.all(stubs.map((s) => s.getTripSummary(PARTICIPANT_PREVIEW_COUNT)));
      return html(renderTripList(summaries.filter((s) => !!s.trip)));
    }

    // All other routes are under /trips/:id[/subpath]
    const match = pathname.match(/^\/trips\/([\w-]+)((?:\/[^?]+)?)$/);
    if (!match) return new Response('Not found', { status: 404 });

    const tripId = match[1];
    const subpath = match[2] ?? '';
    const stub = getTripStub(env, tripId);

    const trip = await stub.getTrip();
    if (!trip) return new Response('Trip not found', { status: 404 });

    // GET /trips/:id — main trip page
    if (method === 'GET' && subpath === '') {
      const [participants, recentExpenses, settlements] = await Promise.all([
        stub.getParticipants(),
        stub.getRecentExpenses(3),
        stub.getSettlements(),
      ]);
      return html(renderTripPage(tripId, trip, participants, recentExpenses, settlements));
    }

    // GET /trips/:id/expenses — all expenses page
    if (method === 'GET' && subpath === '/expenses') {
      const [participants, expenses] = await Promise.all([stub.getParticipants(), stub.getExpenses()]);
      return html(renderAllExpensesPage(tripId, trip, participants, expenses));
    }

    // POST /trips/:id/expenses — add expense
    if (method === 'POST' && subpath === '/expenses') {
      const form = await request.formData();
      const description = (form.get('description') as string | null)?.trim();
      const amountStr = form.get('amount') as string | null;
      const paidByStr = form.get('paid_by') as string | null;
      if (!description || !amountStr || !paidByStr) {
        return new Response('Missing required fields', { status: 400 });
      }

      const amount_cents = Math.round(parseFloat(amountStr) * 100);
      const paid_by = parseInt(paidByStr, 10);

      if (isNaN(amount_cents) || isNaN(paid_by)) {
        return new Response('Invalid amount or payer', { status: 400 });
      }

      const participants = await stub.getParticipants();
      const splitType = form.get('split_type') as string | null;

      let splits: ExpenseSplit[];
      if (splitType === 'custom') {
        splits = participants
          .map((p) => ({ participant_id: p.id, share_cents: Math.round(parseFloat((form.get(`share_${p.id}`) as string) || '0') * 100) }))
          .filter((s) => s.share_cents > 0);
      } else if (splitType === 'some') {
        const selected = form.getAll('split_with').map((v) => parseInt(v as string, 10));
        const share_cents = Math.round(amount_cents / selected.length);
        splits = selected.map((id) => ({ participant_id: id, share_cents }));
      } else {
        // everyone (default)
        const share_cents = Math.round(amount_cents / participants.length);
        splits = participants.map((p) => ({ participant_id: p.id, share_cents }));
      }

      await stub.addExpense(description, amount_cents, paid_by, splits);
      const [recentExpenses, settlements] = await Promise.all([stub.getRecentExpenses(3), stub.getSettlements()]);

      // Reset the add expense form (OOB) so it's clear for the next entry
      return html(
        renderRecentExpensesSection(tripId, recentExpenses, participants) +
          renderSettlementsSection(settlements, participants, true) +
          renderAddExpenseSection(tripId, participants, true),
      );
    }

    // DELETE /trips/:id/expenses/:expenseId
    const expenseMatch = subpath.match(/^\/expenses\/(\d+)$/);
    if (method === 'DELETE' && expenseMatch) {
      const expenseId = parseInt(expenseMatch[1], 10);
      const participants = await stub.getParticipants();
      await stub.deleteExpense(expenseId);
      const expenses = await stub.getExpenses();
      return html(renderAllExpensesSection(tripId, expenses, participants));
    }

    // GET /trips/:id/participants — participants management page
    if (method === 'GET' && subpath === '/participants') {
      const participants = await stub.getParticipants();
      return html(renderParticipantsEditPage(tripId, trip, participants));
    }

    // POST /trips/:id/participants — add a participant (called from edit page)
    if (method === 'POST' && subpath === '/participants') {
      const form = await request.formData();
      const name = (form.get('name') as string | null)?.trim();
      if (!name) return new Response('Name required', { status: 400 });

      await stub.addParticipant(name);
      const participants = await stub.getParticipants();
      return html(renderParticipantsEditSection(tripId, participants));
    }

    // GET /trips/:id/settlements — settlements partial
    if (method === 'GET' && subpath === '/settlements') {
      const [participants, settlements] = await Promise.all([stub.getParticipants(), stub.getSettlements()]);
      return html(renderSettlementsSection(settlements, participants, false));
    }

    return new Response('Not found', { status: 404 });
  },
} satisfies ExportedHandler<Env>;

// ---- HTML helpers ----

function html(content: string): Response {
  return new Response(content, { headers: { 'Content-Type': 'text/html;charset=UTF-8' } });
}

function formatCents(cents: number): string {
  return `$${(cents / 100).toFixed(2)}`;
}

function pageShell(title: string, body: string): string {
  return `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8">
  <meta name="viewport" content="width=device-width, initial-scale=1.0">
  <title>${title}</title>
  <link rel="stylesheet" href="/styles.css">
  <script src="https://unpkg.com/htmx.org@2/dist/htmx.min.js"></script>
  <script src="/trip.js"></script>
</head>
<body>
  ${body}
</body>
</html>`;
}

// ---- Trip list (index page partial) ----

function renderTripList(summaries: { trip: TripData | null; participantPreview: string[]; participantCount: number }[]) {
  const tripItems = summaries
    .filter((s) => !!s.trip)
    .map(({ trip, participantPreview, participantCount }) => {
      let preview = '';
      if (participantPreview.length > 0) {
        const participants = participantPreview.join(', ');
        const extras = participantCount - PARTICIPANT_PREVIEW_COUNT;
        const extraText = extras > 0 ? ` and ${extras} more` : '';
        preview = `<span class="trip-participants">${participants}${extraText}</span>`;
      }
      return `<li><a href="/trips/${trip!.id}"><span class="trip-name">${trip!.name}</span>${preview}</a></li>`;
    })
    .join('');

  return `<ul class="trips">${tripItems}</ul>
  ${renderTripForm()}`;
}

function renderTripForm() {
  return `<div id="new-trip-form" hx-swap-oob="true">
  <h2>Create a new trip</h2>
  <form action="/trips" method="POST">
    <label>
      Trip Name:
      <input name="name" type="text" placeholder="Best weekend ever" />
    </label>
    <button>Make it</button>
  </form>
</div>`;
}

// ---- Main trip page ----

function renderTripPage(
  tripId: string,
  trip: TripData,
  participants: Participant[],
  recentExpenses: Expense[],
  settlements: Settlement[],
): string {
  return pageShell(
    trip.name,
    `<a class="back-link" href="/">← All trips</a>
  <h1>${trip.name}</h1>
  ${participants.length ? renderRecentExpensesSection(tripId, recentExpenses, participants) : ''}
  ${participants.length ? renderAddExpenseSection(tripId, participants, false) : ''}
  ${participants.length ? renderSettlementsSection(settlements, participants, false) : ''}
  ${renderParticipantsBar(tripId, participants)}
  `,
  );
}

function renderAddExpenseSection(tripId: string, participants: Participant[], oob: boolean): string {
  const oobAttr = oob ? ' hx-swap-oob="true"' : '';
  const payerOptions = participants.map((p) => `<option value="${p.id}">${p.name}</option>`).join('');
  const splitCheckboxes = participants
    .map((p) => `<label><input type="checkbox" name="split_with" value="${p.id}" checked> ${p.name}</label>`)
    .join('');

  const shareInputs = participants
    .map((p) => `<label>${p.name}<input type="number" name="share_${p.id}" step="0.01" min="0" placeholder="0.00"></label>`)
    .join('');

  return `<section id="add-expense"${oobAttr}>
  <h2>Add expense</h2>
  <form hx-post="/trips/${tripId}/expenses" hx-target="#recent-expenses" hx-swap="outerHTML" id="add-expense-form">
    <label>Who paid?
      <select name="paid_by">${payerOptions}</select>
    </label>
    <input name="description" placeholder="Description" required>
    <input name="amount" type="number" step="0.01" min="0.01" placeholder="Amount" required>
    <fieldset class="split-options">
      <legend>Split with</legend>
      <div class="split-type">
        <label><input type="radio" name="split_type" value="everyone" checked> Everyone</label>
        <label><input type="radio" name="split_type" value="some"> Some people</label>
        <label><input type="radio" name="split_type" value="custom"> Custom amounts</label>
      </div>
      <div class="some-participants">
        ${splitCheckboxes}
      </div>
      <div class="custom-amounts">
        ${shareInputs}
        <p class="share-total">0.00 / 0.00</p>
      </div>
    </fieldset>
    <button type="submit">Add</button>
  </form>
</section>`;
}

function renderRecentExpensesSection(tripId: string, expenses: Expense[], participants: Participant[]): string {
  const byId = new Map(participants.map((p) => [p.id, p.name]));
  const items = expenses
    .map((e) => {
      const splitNames = e.splits.map((s) => byId.get(s.participant_id) ?? '?').join(', ');
      return `<li><div>${e.description} — ${formatCents(e.amount_cents)} paid by ${byId.get(e.paid_by) ?? '?'}</div><div class="participants-bar">${splitNames}</div></li>`;
    })
    .join('');

  const viewAllLink = `<a class="view-all" href="/trips/${tripId}/expenses">View all →</a>`;

  return `<section id="recent-expenses">
  <h2>Recent expenses</h2>
  <ul>${items || '<li class="empty">No expenses yet</li>'}</ul>
  ${items && viewAllLink}
</section>`;
}

function renderParticipantsBar(tripId: string, participants: Participant[]): string {
  const names = participants.map((p) => p.name).join(', ');
  return `<section class="participants-bar">
  <span>${names || 'No participants yet'}</span>
  <a href="/trips/${tripId}/participants">Add</a>
</section>`;
}

// ---- All expenses page ----

function renderAllExpensesPage(tripId: string, trip: TripData, participants: Participant[], expenses: Expense[]): string {
  return pageShell(
    `${trip.name} · Expenses`,
    `<a class="back-link" href="/trips/${tripId}">← ${trip.name}</a>
  <h1>All expenses</h1>
  ${renderAllExpensesSection(tripId, expenses, participants)}`,
  );
}

function renderAllExpensesSection(tripId: string, expenses: Expense[], participants: Participant[]): string {
  const byId = new Map(participants.map((p) => [p.id, p.name]));
  const items = expenses
    .map((e) => {
      const isCustom = e.splits.length > 0 && e.splits.some((s) => s.share_cents !== e.splits[0].share_cents);
      const splitDetail = isCustom
        ? e.splits.map((s) => `${byId.get(s.participant_id) ?? '?'} ${formatCents(s.share_cents)}`).join(', ')
        : e.splits.map((s) => byId.get(s.participant_id) ?? '?').join(', ');

      return `<li>
        <span><div>${e.description} — ${formatCents(e.amount_cents)} paid by ${byId.get(e.paid_by) ?? '?'}</div><div class="participants-bar">${splitDetail}</div></span>
        <button class="delete-btn" hx-delete="/trips/${tripId}/expenses/${e.id}" hx-target="#all-expenses" hx-swap="outerHTML" hx-confirm="Delete this expense?">Delete</button>
      </li>`;
    })
    .join('');

  return `<section id="all-expenses">
  <ul>${items || '<li class="empty">No expenses yet</li>'}</ul>
</section>`;
}

// ---- Participants edit page ----

function renderParticipantsEditPage(tripId: string, trip: TripData, participants: Participant[]): string {
  return pageShell(
    `${trip.name} · People`,
    `<a class="back-link" href="/trips/${tripId}">← ${trip.name}</a>
  <h1>People</h1>
  ${renderParticipantsEditSection(tripId, participants)}`,
  );
}

function renderParticipantsEditSection(tripId: string, participants: Participant[]): string {
  const items = participants.map((p) => `<li>${p.name}</li>`).join('');
  return `<section id="participants">
  <ul>${items || '<li class="empty">No participants yet</li>'}</ul>
  <form hx-post="/trips/${tripId}/participants" hx-target="#participants" hx-swap="outerHTML">
    <input name="name" placeholder="Name" required autofocus>
    <button type="submit">Add person</button>
  </form>
</section>`;
}

// ---- Settlements ----

function renderSettlementsSection(settlements: Settlement[], participants: Participant[], oob: boolean): string {
  const byId = new Map(participants.map((p) => [p.id, p.name]));
  const content =
    settlements.length === 0
      ? '<p>All settled up!</p>'
      : `<ul>${settlements.map((s) => `<li><span>${byId.get(s.from_id)} → ${byId.get(s.to_id)}</span><span>${formatCents(s.amount_cents)}</span></li>`).join('')}</ul>`;

  const oobAttr = oob ? ' hx-swap-oob="true"' : '';
  return `<section id="settlements"${oobAttr}>
  <h2>Settlements</h2>
  ${content}
</section>`;
}
