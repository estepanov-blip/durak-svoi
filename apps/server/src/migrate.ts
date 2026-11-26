import dotenv from 'dotenv';
dotenv.config({ path: ['.env', '../../.env'] });
import pg from 'pg';
import { migrate } from './store.js';

const url = process.env.DATABASE_URL;
if (!url) throw new Error('DATABASE_URL is required');
const pool = new pg.Pool({ connectionString: url });
const applied = await migrate(pool);
console.log(JSON.stringify({ level: 'info', msg: 'migrations applied', applied }));
await pool.end();
