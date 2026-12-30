/** PostgreSQL inside the test process, so that both dialects are tested on every machine. */
import { PGlite } from "@electric-sql/pglite";
import { type Database, PG_PARSERS, type PgDriver, PostgresDatabase, type Row } from "../../../server/src/adapters/db.ts";

export async function pglite(): Promise<Database> {
  const pg = await PGlite.create({ parsers: PG_PARSERS });
  const run = (client: Pick<PGlite, "query">): PgDriver["query"] => async (sql, params) => {
    const r = await client.query<Row>(sql, [...params]);
    return { rows: r.rows, changed: r.affectedRows ?? 0 };
  };
  return PostgresDatabase.open({
    query: run(pg), transaction: (fn) => pg.transaction((tx) => fn(run(tx as unknown as PGlite))) as Promise<never>,
    script: async (sql) => void (await pg.exec(sql)), close: () => pg.close(),
  });
}
