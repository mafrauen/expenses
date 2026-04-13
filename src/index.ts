import { DurableObject } from 'cloudflare:workers';
import { nanoid } from 'nanoid';

// ---- Types ----

export interface TripData {
  id: string;
  name: string;
  created_at: number;
}

export interface Participant {
  id: number;
  name: string;
}

export interface Expense {
  id: number;
  description: string;
  amount_cents: number;
  paid_by: number; // participant id
  splits: number[]; // participant ids
  created_at: number;
}

export interface Settlement {
  from_id: number;
  to_id: number;
  amount_cents: number;
}

// ---- Durable Object ----

export class Trip extends DurableObject {
  private sql: SqlStorage;

  constructor(ctx: DurableObjectState, env: Env) {
    super(ctx, env);
    this.sql = ctx.storage.sql;
    this.initSchema();
  }

  private initSchema(): void {
    this.sql.exec(`
      CREATE TABLE IF NOT EXISTS trip (
        id   TEXT PRIMARY KEY,
        name TEXT NOT NULL,
        created_at INTEGER NOT NULL DEFAULT (unixepoch())
      );

      CREATE TABLE IF NOT EXISTS participants (
        id   INTEGER PRIMARY KEY AUTOINCREMENT,
        name TEXT NOT NULL,
        created_at INTEGER NOT NULL DEFAULT (unixepoch())
      );

      CREATE TABLE IF NOT EXISTS expenses (
        id           INTEGER PRIMARY KEY AUTOINCREMENT,
        description  TEXT    NOT NULL,
        amount_cents INTEGER NOT NULL,
        paid_by      INTEGER NOT NULL REFERENCES participants(id),
        created_at   INTEGER NOT NULL DEFAULT (unixepoch())
      );

      CREATE TABLE IF NOT EXISTS expense_splits (
        expense_id     INTEGER NOT NULL REFERENCES expenses(id),
        participant_id INTEGER NOT NULL REFERENCES participants(id),
        PRIMARY KEY (expense_id, participant_id)
      );
    `);
  }

  // ---- Trip ----

  initTrip(id: string, name: string): TripData {
    this.sql.exec(`INSERT OR IGNORE INTO trip (id, name) VALUES (?, ?)`, id, name);
    return this.sql.exec(`SELECT id, name, created_at FROM trip LIMIT 1`).one() as unknown as TripData;
  }

  getTrip(): TripData | null {
    const rows = this.sql.exec(`SELECT id, name, created_at FROM trip LIMIT 1`).toArray();
    return rows.length > 0 ? (rows[0] as unknown as TripData) : null;
  }

  // ---- Participants ----

  addParticipant(name: string): Participant {
    return this.sql.exec(`INSERT INTO participants (name) VALUES (?) RETURNING id, name`, name).one() as unknown as Participant;
  }

  getParticipants(): Participant[] {
    return this.sql.exec(`SELECT id, name FROM participants ORDER BY id`).toArray() as unknown as Participant[];
  }

  // ---- Expenses ----

  addExpense(description: string, amount_cents: number, paid_by: number, split_with: number[]): Expense {
    const row = this.sql
      .exec(
        `INSERT INTO expenses (description, amount_cents, paid_by)
         VALUES (?, ?, ?)
         RETURNING id, description, amount_cents, paid_by, created_at`,
        description,
        amount_cents,
        paid_by,
      )
      .one() as unknown as Omit<Expense, 'splits'>;

    for (const participantId of split_with) {
      this.sql.exec(`INSERT INTO expense_splits (expense_id, participant_id) VALUES (?, ?)`, row.id, participantId);
    }

    return { ...row, splits: split_with };
  }

  getExpenses(): Expense[] {
    const rows = this.sql
      .exec(
        `SELECT id, description, amount_cents, paid_by, created_at
         FROM expenses
         ORDER BY created_at DESC`,
      )
      .toArray() as unknown as Omit<Expense, 'splits'>[];

    return rows.map((expense) => {
      const splits = this.sql
        .exec(`SELECT participant_id FROM expense_splits WHERE expense_id = ?`, expense.id)
        .toArray()
        .map((r) => (r as { participant_id: number }).participant_id);
      return { ...expense, splits };
    });
  }

  // ---- Settlement ----

  getSettlements(): Settlement[] {
    const participants = this.getParticipants();
    const expenses = this.getExpenses();

    // Net balance per participant: positive = is owed money, negative = owes money
    const balance = new Map<number, number>(participants.map((p) => [p.id, 0]));

    for (const expense of expenses) {
      if (expense.splits.length === 0) continue;
      const share = Math.round(expense.amount_cents / expense.splits.length);

      balance.set(expense.paid_by, (balance.get(expense.paid_by) ?? 0) + expense.amount_cents);
      for (const id of expense.splits) {
        balance.set(id, (balance.get(id) ?? 0) - share);
      }
    }

    // Greedy two-pointer minimization of transactions
    const creditors = participants.filter((p) => (balance.get(p.id) ?? 0) > 0).map((p) => ({ id: p.id, amount: balance.get(p.id)! }));
    const debtors = participants.filter((p) => (balance.get(p.id) ?? 0) < 0).map((p) => ({ id: p.id, amount: -balance.get(p.id)! }));

    const settlements: Settlement[] = [];
    let i = 0;
    let j = 0;

    while (i < creditors.length && j < debtors.length) {
      const amount = Math.min(creditors[i].amount, debtors[j].amount);
      if (amount > 0) {
        settlements.push({ from_id: debtors[j].id, to_id: creditors[i].id, amount_cents: amount });
      }
      creditors[i].amount -= amount;
      debtors[j].amount -= amount;
      if (creditors[i].amount === 0) i++;
      if (debtors[j].amount === 0) j++;
    }

    return settlements;
  }
}

// ---- Worker ----

function getTripStub(env: Env, tripId: string) {
  return env.TRIP.get(env.TRIP.idFromName(tripId));
}

export default {
  async fetch(request: Request, env: Env): Promise<Response> {
    const url = new URL(request.url);
    const { method, pathname } = { method: request.method, pathname: url.pathname };
    console.log('well then', url, method, pathname);

    // POST /trips — create a new trip
    if (method === 'POST' && pathname === '/trips') {
      const form = await request.formData();
      console.log('HI', form);
      const name = (form.get('name') as string | null)?.trim();
      if (!name) return new Response('Name required', { status: 400 });

      const tripId = nanoid();
      const stub = getTripStub(env, tripId);
      await stub.initTrip(tripId, name);

      return Response.redirect(new URL(`/trips/${tripId}`, url).toString(), 303);
    }

    // All other routes are under /trips/:id
    const match = pathname.match(/^\/trips\/([\w-]+)(\/[^/]+)?$/);
    if (!match) return new Response('Not found', { status: 404 });

    const tripId = match[1];
    const subpath = match[2] ?? '';
    const stub = getTripStub(env, tripId);

    const trip = await stub.getTrip();
    if (!trip) return new Response('Trip not found', { status: 404 });

    // GET /trips/:id — full page
    if (method === 'GET' && subpath === '') {
      const [participants, expenses] = await Promise.all([stub.getParticipants(), stub.getExpenses()]);
      const settlements = await stub.getSettlements();
      return html(renderTripPage(tripId, trip, participants, expenses, settlements));
    }

    // POST /trips/:id/participants — add a participant, return updated section
    if (method === 'POST' && subpath === '/participants') {
      const form = await request.formData();
      const name = (form.get('name') as string | null)?.trim();
      if (!name) return new Response('Name required', { status: 400 });

      await stub.addParticipant(name);
      const [participants, expenses] = await Promise.all([stub.getParticipants(), stub.getExpenses()]);
      return html(renderParticipantsSection(tripId, participants) + renderExpensesSection(tripId, expenses, participants, true));
    }

    // POST /trips/:id/expenses — add an expense, return updated section + OOB settlements
    if (method === 'POST' && subpath === '/expenses') {
      const form = await request.formData();
      const description = (form.get('description') as string | null)?.trim();
      const amountStr = form.get('amount') as string | null;
      const paidByStr = form.get('paid_by') as string | null;
      const splitWith = form.getAll('split_with').map((v) => parseInt(v as string, 10));

      if (!description || !amountStr || !paidByStr) {
        return new Response('Missing required fields', { status: 400 });
      }

      const amount_cents = Math.round(parseFloat(amountStr) * 100);
      const paid_by = parseInt(paidByStr, 10);

      if (isNaN(amount_cents) || isNaN(paid_by)) {
        return new Response('Invalid amount or payer', { status: 400 });
      }

      const participants = await stub.getParticipants();
      await stub.addExpense(description, amount_cents, paid_by, splitWith);
      const [expenses, settlements] = await Promise.all([stub.getExpenses(), stub.getSettlements()]);

      // Return the expenses section as the primary swap target, plus settlements OOB
      return html(renderExpensesSection(tripId, expenses, participants) + renderSettlementsSection(settlements, participants, true));
    }

    // GET /trips/:id/settlements — fetch settlements partial (e.g. for manual refresh)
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

function renderTripPage(
  tripId: string,
  trip: TripData,
  participants: Participant[],
  expenses: Expense[],
  settlements: Settlement[],
): string {
  return `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8">
  <meta name="viewport" content="width=device-width, initial-scale=1.0">
  <title>${trip.name}</title>
  <script src="https://unpkg.com/htmx.org@2/dist/htmx.min.js"></script>
</head>
<body>
  <h1>${trip.name}</h1>
  ${renderParticipantsSection(tripId, participants)}
  ${renderExpensesSection(tripId, expenses, participants)}
  ${renderSettlementsSection(settlements, participants, false)}
</body>
</html>`;
}

function renderParticipantsSection(tripId: string, participants: Participant[]): string {
  const items = participants.map((p) => `<li>${p.name}</li>`).join('');

  return `<section id="participants">
  <h2>People</h2>
  <ul>${items}</ul>
  <form hx-post="/trips/${tripId}/participants" hx-target="#participants" hx-swap="outerHTML">
    <input name="name" placeholder="Name" required>
    <button type="submit">Add person</button>
  </form>
</section>`;
}

function renderExpensesSection(tripId: string, expenses: Expense[], participants: Participant[], oob = false): string {
  const byId = new Map(participants.map((p) => [p.id, p.name]));

  const items = expenses
    .map((e) => {
      const splitNames = e.splits.map((id) => byId.get(id) ?? '?').join(', ');
      return `<li>${e.description} — ${formatCents(e.amount_cents)} paid by ${byId.get(e.paid_by) ?? '?'} (split with: ${splitNames})</li>`;
    })
    .join('');

  const payerOptions = participants.map((p) => `<option value="${p.id}">${p.name}</option>`).join('');
  const splitCheckboxes = participants
    .map((p) => `<label><input type="checkbox" name="split_with" value="${p.id}" checked> ${p.name}</label>`)
    .join('');

  const oobAttr = oob ? ' hx-swap-oob="true"' : '';

  return `<section id="expenses"${oobAttr}>
  <h2>Expenses</h2>
  <ul>${items}</ul>
  <form hx-post="/trips/${tripId}/expenses" hx-target="#expenses" hx-swap="outerHTML">
    <input name="description" placeholder="Description" required>
    <input name="amount" type="number" step="0.01" min="0.01" placeholder="Amount" required>
    <select name="paid_by">${payerOptions}</select>
    <fieldset>
      <legend>Split with</legend>
      ${splitCheckboxes}
    </fieldset>
    <button type="submit">Add expense</button>
  </form>
</section>`;
}

function renderSettlementsSection(settlements: Settlement[], participants: Participant[], oob: boolean): string {
  const byId = new Map(participants.map((p) => [p.id, p.name]));

  const content =
    settlements.length === 0
      ? '<p>All settled up!</p>'
      : `<ul>${settlements.map((s) => `<li>${byId.get(s.from_id)} owes ${byId.get(s.to_id)} ${formatCents(s.amount_cents)}</li>`).join('')}</ul>`;

  // oob=true lets HTMX swap this element out-of-band alongside another primary swap
  const oobAttr = oob ? ' hx-swap-oob="true"' : '';

  return `<section id="settlements"${oobAttr}>
  <h2>Settlements</h2>
  ${content}
</section>`;
}
