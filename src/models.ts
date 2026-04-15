import { DurableObject } from 'cloudflare:workers';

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

  getRecentExpenses(limit: number): Expense[] {
    const rows = this.sql
      .exec(
        `SELECT id, description, amount_cents, paid_by, created_at
         FROM expenses
         ORDER BY created_at DESC
         LIMIT ?`,
        limit,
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

  getTrip(): TripData | null {
    const rows = this.sql.exec(`SELECT id, name, created_at FROM trip LIMIT 1`).toArray();
    return rows.length > 0 ? (rows[0] as unknown as TripData) : null;
  }

  getTripSummary(previewCount: number): { trip: TripData | null; participantPreview: string[]; participantCount: number } {
    const trip = this.getTrip();
    const participantPreview = this.sql
      .exec(`SELECT name FROM participants ORDER BY id LIMIT ?`, previewCount)
      .toArray()
      .map((r) => (r as { name: string }).name);
    const { total: participantCount } = this.sql.exec(`SELECT COUNT(*) as total from participants`).one() as unknown as { total: number };
    return { trip, participantPreview, participantCount };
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

  deleteExpense(id: number): void {
    this.sql.exec(`DELETE FROM expense_splits WHERE expense_id = ?`, id);
    this.sql.exec(`DELETE FROM expenses WHERE id = ?`, id);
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
