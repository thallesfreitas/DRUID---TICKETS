/**
 * Database Client - Abstração para PostgreSQL (pg)
 */

import pg from 'pg';
const { Pool } = pg;

export interface QueryObject {
  sql: string;
  args?: (string | number | boolean | null)[];
}

export type QueryInput = string | QueryObject;

export interface TransactionClient {
  execute<T = any>(query: QueryInput): Promise<T[]>;
}

export class DatabaseClient {
  private pool: pg.Pool | null = null;
  private connected = false;

  /**
   * Inicializa conexão com o banco de dados PostgreSQL
   */
  async connect(): Promise<void> {
    if (this.connected) return;

    const databaseUrl = process.env.DATABASE_URL;

    const config: pg.PoolConfig = databaseUrl
      ? { connectionString: databaseUrl }
      : {
        host: process.env.DB_HOST || 'localhost',
        port: Number(process.env.DB_PORT) || 5432,
        database: process.env.DB_NAME || 'promocode',
        user: process.env.DB_USER || 'postgres',
        password: process.env.DB_PASSWORD || 'postgres',
      };

    try {
      console.log('Connecting to PostgreSQL...');
      this.pool = new Pool(config);

      // Test connection
      const client = await this.pool.connect();
      client.release();
      this.connected = true;
      console.log('PostgreSQL connected successfully.');
    } catch (error) {
      console.error('CRITICAL: PostgreSQL connection failed:', error);
      throw error;
    }
  }

  /**
   * Executa uma query e retorna resultados tipados
   */
  async execute<T = any>(query: QueryInput): Promise<T[]> {
    if (!this.pool) {
      throw new Error('Database not connected. Call connect() first.');
    }

    try {
      const { text, values } = this.normalizeQuery(query);
      const result = await this.pool.query(text, values);
      return (result.rows as T[]) || [];
    } catch (error) {
      console.error('Query execution failed:', error);
      throw error;
    }
  }

  /**
   * Executa múltiplas queries em uma transação
   */
  async batch(statements: QueryInput[], _mode: 'read' | 'write' = 'write'): Promise<any[]> {
    if (!this.pool) {
      throw new Error('Database not connected. Call connect() first.');
    }

    const client = await this.pool.connect();
    const results: any[] = [];

    try {
      await client.query('BEGIN');

      for (const stmt of statements) {
        const { text, values } = this.normalizeQuery(stmt);
        const result = await client.query(text, values);
        results.push({
          rows: result.rows,
          rowsAffected: result.rowCount ?? 0,
        });
      }

      await client.query('COMMIT');
      return results;
    } catch (error) {
      await client.query('ROLLBACK');
      console.error('Batch execution failed:', error);
      throw error;
    } finally {
      client.release();
    }
  }

  /**
   * Executa operações dentro de uma transação compartilhando a mesma conexão
   */
  async withTransaction<T>(callback: (client: TransactionClient) => Promise<T>): Promise<T> {
    if (!this.pool) {
      throw new Error('Database not connected. Call connect() first.');
    }

    const client = await this.pool.connect();

    const transactionClient: TransactionClient = {
      execute: async <R = any>(query: QueryInput): Promise<R[]> => {
        const { text, values } = this.normalizeQuery(query);
        const result = await client.query(text, values);
        return (result.rows as R[]) || [];
      },
    };

    try {
      await client.query('BEGIN');
      const result = await callback(transactionClient);
      await client.query('COMMIT');
      return result;
    } catch (error) {
      await client.query('ROLLBACK');
      console.error('Transaction execution failed:', error);
      throw error;
    } finally {
      client.release();
    }
  }

  /**
   * Executa schema initialization (PostgreSQL)
   */
  async initializeSchema(): Promise<void> {
    const statements: QueryObject[] = [
      {
        sql: `CREATE TABLE IF NOT EXISTS codes (
          id SERIAL PRIMARY KEY,
          code TEXT UNIQUE NOT NULL,
          link TEXT NOT NULL,
          is_used BOOLEAN DEFAULT false,
          used_at TIMESTAMPTZ,
           used_out BOOLEAN DEFAULT false,
           used_out_at TIMESTAMPTZ,
          ip_address TEXT
        )`,
      },
      { sql: `CREATE INDEX IF NOT EXISTS idx_code ON codes(code)` },
      {
        sql: `CREATE TABLE IF NOT EXISTS settings (
          key TEXT PRIMARY KEY,
          value TEXT
        )`,
      },
      {
        sql: `CREATE TABLE IF NOT EXISTS brute_force_attempts (
          ip TEXT PRIMARY KEY,
          attempts INTEGER DEFAULT 0,
          last_attempt TIMESTAMPTZ,
          blocked_until TIMESTAMPTZ
        )`,
      },
      {
        sql: `CREATE TABLE IF NOT EXISTS import_jobs (
          id TEXT PRIMARY KEY,
          status TEXT DEFAULT 'pending',
          total_lines INTEGER DEFAULT 0,
          processed_lines INTEGER DEFAULT 0,
          successful_lines INTEGER DEFAULT 0,
          failed_lines INTEGER DEFAULT 0,
          created_at TIMESTAMPTZ DEFAULT NOW(),
          completed_at TIMESTAMPTZ,
          error_message TEXT
        )`,
      },
      {
        sql: `CREATE TABLE IF NOT EXISTS user_admin (
          id SERIAL PRIMARY KEY,
          nome TEXT NOT NULL,
          email TEXT UNIQUE NOT NULL,
          created_at TIMESTAMPTZ DEFAULT NOW(),
          updated_at TIMESTAMPTZ DEFAULT NOW()
        )`,
      },
      {
        sql: `CREATE TABLE IF NOT EXISTS admin_login_codes (
          id SERIAL PRIMARY KEY,
          email TEXT NOT NULL,
          code TEXT NOT NULL,
          expires_at TIMESTAMPTZ NOT NULL,
          created_at TIMESTAMPTZ DEFAULT NOW()
        )`,
      },
      {
        sql: `CREATE TABLE IF NOT EXISTS email_redemptions (
          id SERIAL PRIMARY KEY,
          email TEXT UNIQUE NOT NULL,
          code_id INTEGER NOT NULL REFERENCES codes(id),
          redeemed_at TIMESTAMPTZ DEFAULT NOW()
        )`,
      },
      {
        sql: `CREATE TABLE IF NOT EXISTS verification_codes (
          email TEXT PRIMARY KEY,
          verification_code TEXT NOT NULL,
          expires_at TIMESTAMPTZ NOT NULL,
          attempts INTEGER DEFAULT 0,
          created_at TIMESTAMPTZ DEFAULT NOW()
        )`,
      },
      { sql: `CREATE INDEX IF NOT EXISTS idx_admin_login_codes_email ON admin_login_codes(email)` },
      { sql: `CREATE INDEX IF NOT EXISTS idx_admin_login_codes_expires ON admin_login_codes(expires_at)` },
      { sql: `CREATE INDEX IF NOT EXISTS idx_email_redemptions_code_id ON email_redemptions(code_id)` },
      { sql: `CREATE INDEX IF NOT EXISTS idx_verification_codes_expires_at ON verification_codes(expires_at)` },
      {
        sql: `SELECT setval(
                pg_get_serial_sequence('user_admin', 'id')::regclass,
                GREATEST(COALESCE((SELECT MAX(id) FROM user_admin), 1), 1),
                EXISTS (SELECT 1 FROM user_admin)
              )`,
      },
      {
        sql: `INSERT INTO user_admin (nome, email)
              SELECT 'Admin Default', 'admin@example.com'
              WHERE NOT EXISTS (SELECT 1 FROM user_admin LIMIT 1)`,
      },
      {
        sql: `INSERT INTO user_admin (nome, email)
              SELECT 'Admin Backup', 'admin2@example.com'
              WHERE NOT EXISTS (
                SELECT 1 FROM user_admin WHERE email = 'admin2@example.com'
              )`,
      },
      {
        sql: `INSERT INTO settings (key, value)
              SELECT 'start_date', ''
              WHERE NOT EXISTS (SELECT 1 FROM settings WHERE key = 'start_date')`,
      },
      {
        sql: `INSERT INTO settings (key, value)
              SELECT 'end_date', ''
              WHERE NOT EXISTS (SELECT 1 FROM settings WHERE key = 'end_date')`,
      },
    ];

    try {
      await this.batch(statements, 'write');
      console.log('Database schema initialized successfully.');
    } catch (error) {
      console.error('Schema initialization failed:', error);
      throw error;
    }
  }

  /**
   * Verifica se está conectado
   */
  isConnected(): boolean {
    return this.connected;
  }

  /**
   * Fecha conexão
   */
  async disconnect(): Promise<void> {
    if (this.pool) {
      await this.pool.end();
      this.connected = false;
      this.pool = null;
    }
  }

  /**
   * Normaliza query para formato pg: { text, values }
   */
  private normalizeQuery(query: QueryInput): { text: string; values?: any[] } {
    if (typeof query === 'string') {
      return { text: query };
    }
    return {
      text: query.sql,
      values: query.args ?? undefined,
    };
  }
}

// Singleton instance
export const dbClient = new DatabaseClient();
