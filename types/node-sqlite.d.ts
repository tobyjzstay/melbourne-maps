// Minimal ambient types for Node's built-in `node:sqlite` (stable in Node 22.5+,
// used at runtime under Node 26). @types/node@20 predates it, so we declare the
// subset the ingest script and API handlers use. Drop this once @types/node is
// bumped to a release that ships these declarations.
declare module "node:sqlite" {
  type SQLParam = null | number | bigint | string | Uint8Array;
  type SQLRow = Record<string, unknown>;

  export class StatementSync {
    run(...params: SQLParam[]): {
      changes: number | bigint;
      lastInsertRowid: number | bigint;
    };
    get(...params: SQLParam[]): SQLRow | undefined;
    all(...params: SQLParam[]): SQLRow[];
    iterate(...params: SQLParam[]): IterableIterator<SQLRow>;
  }

  export interface DatabaseSyncOptions {
    enableForeignKeyConstraints?: boolean;
    open?: boolean;
    readOnly?: boolean;
  }

  export class DatabaseSync {
    constructor(path: string, options?: DatabaseSyncOptions);
    exec(sql: string): void;
    prepare(sql: string): StatementSync;
    close(): void;
  }
}
