import mysql from 'mysql2/promise';
import { env } from './env';

// Create an authoritative connection pool to MySQL configured explicitly with Asia/Jakarta (+07:00) timezone
export const pool = mysql.createPool({
  host: env.DB_HOST,
  port: env.DB_PORT,
  user: env.DB_USER,
  password: env.DB_PASSWORD,
  database: env.DB_NAME,
  timezone: '+07:00',
  waitForConnections: true,
  connectionLimit: 10,
  queueLimit: 0,
});

/**
 * Actively tests database connectivity with retries on startup,
 * allowing containerized backend to cleanly wait for MySQL to become ready.
 */
export const waitForDatabase = async (maxRetries = 15, delayMs = 2000): Promise<boolean> => {
  for (let attempt = 1; attempt <= maxRetries; attempt++) {
    try {
      const connection = await pool.getConnection();
      await connection.ping();
      connection.release();
      console.log(`[Database] Successfully connected to MySQL at ${env.DB_HOST}:${env.DB_PORT}/${env.DB_NAME}`);
      return true;
    } catch (err: any) {
      console.warn(`[Database] Waiting for database (attempt ${attempt}/${maxRetries}): ${err.message}`);
      if (attempt === maxRetries) throw err;
      await new Promise(res => setTimeout(res, delayMs));
    }
  }
  return false;
};

