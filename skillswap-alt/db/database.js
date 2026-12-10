import { readFile } from 'node:fs/promises';

export async function openDatabase() {
  const schema = await readFile(new URL('./schema.sql', import.meta.url), 'utf8');

  if (process.env.DATABASE_URL) {
    const { default: pg } = await import('pg');
    const pool = new pg.Pool({ connectionString: process.env.DATABASE_URL });
    await pool.query(schema);
    return {
      query: (sql, params) => pool.query(sql, params),
      async transaction(operation) {
        const client = await pool.connect();
        try {
          await client.query('BEGIN');
          const result = await operation(client);
          await client.query('COMMIT');
          return result;
        } catch (error) {
          await client.query('ROLLBACK');
          throw error;
        } finally {
          client.release();
        }
      }
    };
  }

  const { PGlite } = await import('@electric-sql/pglite');
  const local = new PGlite(process.env.LOCAL_DB_PATH || './.skillswap-data');
  await local.exec(schema);
  return {
    query: (sql, params) => local.query(sql, params),
    transaction: operation => local.transaction(operation)
  };
}
