import Database from 'better-sqlite3';

export default class RecordDiskSqlite extends Database {
  get isOpen(): boolean { return this.open; }
}
