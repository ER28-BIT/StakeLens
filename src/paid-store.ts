import { DatabaseSync } from 'node:sqlite';

type CompletedPayment = { body: string; responseHeader: string };

export function openPaidStore(path: string) {
  const db = new DatabaseSync(path);
  db.exec(`
    PRAGMA busy_timeout = 5000;
    PRAGMA synchronous = FULL;
    CREATE TABLE IF NOT EXISTS paid_assessments (
      payment_key TEXT PRIMARY KEY,
      assessment_key TEXT NOT NULL,
      authorization TEXT NOT NULL,
      report TEXT NOT NULL,
      body TEXT,
      response_header TEXT
    );
  `);
  const find = db.prepare('SELECT assessment_key, authorization, body, response_header FROM paid_assessments WHERE payment_key = ?');
  const insert = db.prepare('INSERT OR IGNORE INTO paid_assessments (payment_key, assessment_key, report, authorization) VALUES (?, ?, ?, ?)');
  const complete = db.prepare('UPDATE paid_assessments SET body = ?, response_header = ? WHERE payment_key = ? AND body IS NULL');
  return {
    find(key: string) {
      const row = find.get(key);
      if (!row) return undefined;
      return {
        assessmentKey: String(row.assessment_key),
        authorization: String(row.authorization),
        completed: typeof row.body === 'string' && typeof row.response_header === 'string'
          ? { body: row.body, responseHeader: row.response_header } : undefined,
      };
    },
    reserve(key: string, assessmentKey: string, report: string, authorization: string) {
      return insert.run(key, assessmentKey, report, authorization).changes === 1;
    },
    complete(key: string, result: CompletedPayment) {
      if (complete.run(result.body, result.responseHeader, key).changes !== 1) {
        throw new Error('Paid assessment reservation is missing');
      }
    },
    close() {
      db.close();
    },
  };
}
