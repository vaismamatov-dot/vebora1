import { DatabaseSync } from 'node:sqlite';
import { readFileSync, readdirSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

// Real SQL, foreign keys and transactions; external HTTP is mocked separately.
export function createTestDb({ migrate = true } = {}) {
  const sqlite = new DatabaseSync(':memory:');
  sqlite.exec('PRAGMA foreign_keys = ON');
  if (migrate) {
    const directory = fileURLToPath(new URL('../../migrations/', import.meta.url));
    for (const file of readdirSync(directory).filter((name) => /^\d+.*\.sql$/.test(name)).sort()) sqlite.exec(readFileSync(`${directory}/${file}`, 'utf8'));
  }
  function prepare(sql) {
    let parameters = [];
    const execute = () => {
      const statement = sqlite.prepare(sql);
      if (statement.columns().length) return { success: true, results: statement.all(...parameters), meta: { changes: Number(sqlite.prepare('SELECT changes() AS n').get().n) } };
      const info = statement.run(...parameters);
      return { success: true, results: [], meta: { changes: Number(info.changes), last_row_id: Number(info.lastInsertRowid) } };
    };
    return {
      bind(...values) { parameters = values; return this; },
      async first(column) { const row = sqlite.prepare(sql).get(...parameters) || null; return column ? row?.[column] ?? null : row; },
      async all() { return { success: true, results: sqlite.prepare(sql).all(...parameters) }; },
      async run() { return execute(); },
      _execute: execute,
    };
  }
  return {
    prepare,
    async batch(statements) {
      sqlite.exec('BEGIN IMMEDIATE');
      try { const results = statements.map((statement) => statement._execute()); sqlite.exec('COMMIT'); return results; }
      catch (error) { sqlite.exec('ROLLBACK'); throw error; }
    },
    async exec(sql) { sqlite.exec(sql); return { count: 1, duration: 0 }; },
    sqlite,
    close() { sqlite.close(); },
  };
}
