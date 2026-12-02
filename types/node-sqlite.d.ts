// Minimal ambient types for Node's built-in `node:sqlite`, which @types/node@20
// predates. Drop once @types/node ships these declarations.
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
