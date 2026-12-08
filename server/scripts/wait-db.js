// Waits up to 60 seconds for PostgreSQL to accept connections (used when starting in Docker).
import 'dotenv/config';
import pg from 'pg';

for (let i = 1; i <= 30; i++) {
  const c = new pg.Client({ connectionString: process.env.DATABASE_URL });
  try { await c.connect(); await c.query('SELECT 1'); await c.end(); console.log('Database is ready.'); process.exit(0); }
  catch (e) { await c.end().catch(() => {}); console.log(`Waiting for the database (${i}/30): ${e.code || e.message}`); await new Promise(r => setTimeout(r, 2000)); }
}
console.error('The database did not become ready. Check DATABASE_URL.');
process.exit(1);
