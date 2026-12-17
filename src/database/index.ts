import "dotenv/config";
import { mkdirSync, readdirSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { PrismaBetterSqlite3 } from "@prisma/adapter-better-sqlite3";
import { PrismaClient } from "../generated/prisma/client.js";
import pino from "pino";

export const log = pino({ level: process.env.LOG_LEVEL ?? "info" });
export const dataDir = resolve(process.env.FSB_DATA_DIR || "data");
const databasePath = resolve(dataDir, "fsb.sqlite");
class SerializedSqlite extends PrismaBetterSqlite3 {
  override async connect() {
    const connection = await super.connect();
    let tail = Promise.resolve();
    function acquire() {
      const previous = tail;
      let release!: () => void;
      tail = new Promise<void>((resolve) => {
        release = resolve;
      });
      return previous.then(() => release);
    }
    async function exclusive<T>(operation: () => Promise<T>) {
      const release = await acquire();
      try {
        return await operation();
      } finally {
        release();
      }
    }
    // A SQLite connection has one transaction context. An outside write must
    // wait until the transaction finishes or it can be rolled back with it.
    return {
      provider: connection.provider,
      adapterName: connection.adapterName,
      dispose: () => exclusive(() => connection.dispose()),
      executeScript: (script: string) =>
        exclusive(() => connection.executeScript(script)),
      queryRaw: (query: Parameters<typeof connection.queryRaw>[0]) =>
        exclusive(() => connection.queryRaw(query)),
      executeRaw: (query: Parameters<typeof connection.executeRaw>[0]) =>
        exclusive(() => connection.executeRaw(query)),
      async startTransaction(
        isolation?: Parameters<typeof connection.startTransaction>[0],
      ) {
        const release = await acquire();
        try {
          const transaction = await connection.startTransaction(isolation);
          async function finish(operation: () => Promise<void>) {
            try {
              await operation();
            } finally {
              release();
            }
          }
          return {
            provider: transaction.provider,
            adapterName: transaction.adapterName,
            options: transaction.options,
            queryRaw: transaction.queryRaw.bind(transaction),
            executeRaw: transaction.executeRaw.bind(transaction),
            commit: () => finish(() => transaction.commit()),
            rollback: () => finish(() => transaction.rollback()),
          };
        } catch (error) {
          release();
          throw error;
        }
      },
    };
  }
}

export const db = new PrismaClient({
  adapter: new SerializedSqlite({ url: "file:" + databasePath }),
});

export function initializeDatabase() {
  const migrations = new URL("../../../prisma/migrations/", import.meta.url);
  mkdirSync(dataDir, { recursive: true });
  const local = new DatabaseSync(databasePath);
  try {
    local.exec("PRAGMA busy_timeout=5000; PRAGMA journal_mode=WAL;");
    local.exec("BEGIN IMMEDIATE");
    local.exec(
      'CREATE TABLE IF NOT EXISTS "_FSBMigration" ("name" TEXT PRIMARY KEY)',
    );
    const recorded = local.prepare(
      'SELECT 1 FROM "_FSBMigration" WHERE "name" = ?',
    );
    const record = local.prepare(
      'INSERT INTO "_FSBMigration" ("name") VALUES (?)',
    );
    for (const migration of readdirSync(migrations, { withFileTypes: true })
      .filter((entry) => entry.isDirectory())
      .map((entry) => entry.name)
      .sort()) {
      if (recorded.get(migration)) continue;
      local.exec(
        readFileSync(new URL(migration + "/migration.sql", migrations), "utf8"),
      );
      record.run(migration);
    }
    local.exec("COMMIT");
  } finally {
    local.close();
  }
}
