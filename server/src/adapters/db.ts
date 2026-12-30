/** One small SQL interface over PostgreSQL and SQLite. Statements use $1, $2 … and a common subset of SQL. */
import { mkdirSync, readFileSync } from "node:fs";
import { dirname } from "node:path";
import { DatabaseSync, type SQLInputValue, type StatementSync } from "node:sqlite";
import pg from "pg";

export type Param = string | number | boolean | null;
export type Row = Record<string, string | number | boolean | null>;

export interface Sql {
  all(sql: string, params?: readonly Param[]): Promise<Row[]>;
  get(sql: string, params?: readonly Param[]): Promise<Row | undefined>;
  /** Returns how many rows changed. */
  run(sql: string, params?: readonly Param[]): Promise<number>;
}
export interface Database extends Sql {
  readonly dialect: "sqlite" | "postgres";
  /** Run a function in one transaction; it is rolled back when the function throws. Use only the handle it receives. */
  tx<T>(fn: (sql: Sql) => Promise<T>, options?: { lock?: number }): Promise<T>;
  close(): Promise<void>;
}

const SCHEMA = readFileSync(new URL("../../db/schema.sql", import.meta.url), "utf8");

/** The same tables in SQLite's types. */
export function sqliteSchema(schema: string): string {
  return schema
    .replace(/ DEFAULT gen_random_uuid\(\)/g, "")
    .replace(/DEFAULT NOW\(\)/g, "DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))")
    .replace(/::jsonb/g, "")
    .replace(/\bJSONB\b/g, "TEXT")
    .replace(/\bTIMESTAMPTZ\b/g, "TEXT")
    .replace(/\bUUID\b/g, "TEXT")
    .replace(/\b(BOOLEAN|BIGINT|SMALLINT)\b/g, "INTEGER")
    .replace(/NUMERIC\(5,2\)/g, "REAL");
}

/** SQLite in write-ahead mode. Every statement and transaction takes its turn, so none sees another half done. */
export class SqliteDatabase implements Database {
  readonly dialect = "sqlite";
  private readonly db: DatabaseSync;
  private readonly statements = new Map<string, StatementSync>();
  private turn: Promise<unknown> = Promise.resolve();

  constructor(path: string) {
    if (path !== ":memory:") mkdirSync(dirname(path), { recursive: true, mode: 0o700 });
    this.db = new DatabaseSync(path);
    this.db.exec("PRAGMA journal_mode = WAL; PRAGMA synchronous = NORMAL; PRAGMA foreign_keys = ON; PRAGMA busy_timeout = 5000;");
    this.db.exec(sqliteSchema(SCHEMA));
  }

  private statement(sql: string): StatementSync {
    let s = this.statements.get(sql);
    if (!s) {
      s = this.db.prepare(sql.replace(/\$(\d+)/g, "?$1").replace(/ FOR (UPDATE|SHARE)\b/g, ""));
      if (this.statements.size > 400) this.statements.clear();
      this.statements.set(sql, s);
    }
    return s;
  }
  private readonly direct: Sql = {
    all: async (sql, params = []) => this.statement(sql).all(...bind(params)).map((r) => ({ ...r }) as Row),
    get: async (sql, params = []) => {
      const row = this.statement(sql).get(...bind(params));
      return row && ({ ...row } as Row);
    },
    run: async (sql, params = []) => Number(this.statement(sql).run(...bind(params)).changes),
  };
  private enqueue<T>(work: () => Promise<T>): Promise<T> {
    const result = this.turn.then(work);
    this.turn = result.then(() => undefined, () => undefined);
    return result;
  }
  all(sql: string, params?: readonly Param[]): Promise<Row[]> {
    return this.enqueue(() => this.direct.all(sql, params));
  }
  get(sql: string, params?: readonly Param[]): Promise<Row | undefined> {
    return this.enqueue(() => this.direct.get(sql, params));
  }
  run(sql: string, params?: readonly Param[]): Promise<number> {
    return this.enqueue(() => this.direct.run(sql, params));
  }
  tx<T>(fn: (sql: Sql) => Promise<T>): Promise<T> {
    return this.enqueue(async () => {
      this.db.exec("BEGIN IMMEDIATE");
      try {
        const value = await fn(this.direct);
        this.db.exec("COMMIT");
        return value;
      } catch (error) {
        this.db.exec("ROLLBACK");
        throw error;
      }
    });
  }
  async close(): Promise<void> {
    await this.turn;
    this.statements.clear();
    this.db.close();
  }
}
const bind = (params: readonly Param[]): SQLInputValue[] => params.map((p) => (typeof p === "boolean" ? (p ? 1 : 0) : p));

/** Column values as the rest of the server expects them: ISO times, plain numbers, JSON as text. */
export const PG_PARSERS: Record<number, (value: string) => string | number> = {
  20: Number,
  1700: Number,
  1184: (v) => new Date(v).toISOString(),
  114: String,
  3802: String,
};

/** What the server needs from a PostgreSQL driver; node-postgres provides it, and PGlite in the parity tests. */
export interface PgDriver {
  query(sql: string, params: readonly Param[]): Promise<{ rows: Row[]; changed: number }>;
  transaction<T>(fn: (query: PgDriver["query"]) => Promise<T>): Promise<T>;
  script(sql: string): Promise<void>;
  close(): Promise<void>;
}

export class PostgresDatabase implements Database {
  readonly dialect = "postgres";
  private readonly driver: PgDriver;
  private constructor(driver: PgDriver) {
    this.driver = driver;
  }
  static async open(driver: PgDriver): Promise<PostgresDatabase> {
    await driver.script(SCHEMA);
    return new PostgresDatabase(driver);
  }
  private wrap(query: PgDriver["query"]): Sql {
    return {
      all: async (sql, params = []) => (await query(sql, params)).rows,
      get: async (sql, params = []) => (await query(sql, params)).rows[0],
      run: async (sql, params = []) => (await query(sql, params)).changed,
    };
  }
  all(sql: string, params: readonly Param[] = []): Promise<Row[]> {
    return this.wrap((s, p) => this.driver.query(s, p)).all(sql, params);
  }
  get(sql: string, params: readonly Param[] = []): Promise<Row | undefined> {
    return this.wrap((s, p) => this.driver.query(s, p)).get(sql, params);
  }
  run(sql: string, params: readonly Param[] = []): Promise<number> {
    return this.wrap((s, p) => this.driver.query(s, p)).run(sql, params);
  }
  tx<T>(fn: (sql: Sql) => Promise<T>, options: { lock?: number } = {}): Promise<T> {
    return this.driver.transaction(async (query) => {
      if (options.lock !== undefined) await query("SELECT pg_advisory_xact_lock($1)", [options.lock]);
      return fn(this.wrap(query));
    });
  }
  close(): Promise<void> {
    return this.driver.close();
  }
}

export function nodePostgres(connectionString: string): PgDriver {
  const pool = new pg.Pool({
    connectionString, max: 10,
    types: { getTypeParser: (oid: number, format?: "text" | "binary") => PG_PARSERS[oid] ?? pg.types.getTypeParser(oid, format as "text") },
  });
  // A dropped connection is replaced by the pool; without a listener it would end the process.
  const lost = (error: Error) => console.error("PostgreSQL connection lost:", error.message);
  pool.on("error", lost);
  /** One connection for several queries. While it is out of the pool, the pool does not listen for its loss. */
  const connected = async <T>(work: (client: pg.PoolClient) => Promise<T>): Promise<T> => {
    const client = await pool.connect();
    client.on("error", lost);
    try {
      return await work(client);
    } finally {
      client.off("error", lost);
      client.release();
    }
  };
  const run = (client: pg.Pool | pg.PoolClient): PgDriver["query"] => async (sql, params) => {
    const r = await client.query(sql, [...params]);
    return { rows: r.rows as Row[], changed: r.rowCount ?? 0 };
  };
  return {
    query: run(pool),
    transaction: (fn) => connected(async (client) => {
      try {
        await client.query("BEGIN");
        const value = await fn(run(client));
        await client.query("COMMIT");
        return value;
      } catch (error) {
        // PostgreSQL takes back by itself what a lost connection had begun. The first error says what happened.
        await client.query("ROLLBACK").catch(lost);
        throw error;
      }
    }),
    // Two servers starting together must not create the tables at the same time.
    script: (sql) => connected(async (client) => {
      try {
        await client.query("SELECT pg_advisory_lock(7301)");
        await client.query(sql);
      } finally {
        await client.query("SELECT pg_advisory_unlock(7301)");
      }
    }),
    close: () => pool.end(),
  };
}

export const openDatabase = async (config: { databaseUrl?: string; sqlitePath: string }): Promise<Database> =>
  config.databaseUrl ? PostgresDatabase.open(nodePostgres(config.databaseUrl)) : new SqliteDatabase(config.sqlitePath);
