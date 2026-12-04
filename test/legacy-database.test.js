import assert from 'node:assert/strict';
import {mkdtempSync, rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {DatabaseSync} from 'node:sqlite';
import test from 'node:test';
import {sqliteAccountDeletion} from '../firebase-functions/account-deletion.js';
import {openDatabase} from '../server/database.js';

test('databases whose foreign keys still point at students are repaired so accounts can be deleted', async t => {
  const directory = mkdtempSync(join(tmpdir(), 'legacy-db-'));
  let db;
  t.after(() => {
    db?.close();
    rmSync(directory, {recursive: true, force: true});
  });
  const path = join(directory, 'legacy.sqlite');
  const legacy = new DatabaseSync(path);
  legacy.exec(`
    PRAGMA foreign_keys=OFF;
    CREATE TABLE users (uid TEXT PRIMARY KEY, phone TEXT NOT NULL, name TEXT NOT NULL DEFAULT '') STRICT;
    CREATE TABLE tickets (id INTEGER PRIMARY KEY, uid TEXT NOT NULL REFERENCES students, text TEXT NOT NULL) STRICT;
    CREATE INDEX tickets_uid ON tickets (uid);
    CREATE TABLE student_schedules (id TEXT PRIMARY KEY, uid TEXT NOT NULL, title TEXT NOT NULL, day TEXT NOT NULL,
      starts_at TEXT NOT NULL, duration INTEGER NOT NULL, description TEXT NOT NULL) STRICT;
    INSERT INTO users (uid, phone, name) VALUES ('asha', '+919000000001', 'Asha');
    INSERT INTO tickets (uid, text) VALUES ('asha', 'help');
    INSERT INTO student_schedules VALUES ('s1', 'asha', 'Revision', 'Monday', '07:00', 60, 'Polity');
  `);
  legacy.close();

  db = openDatabase(path);
  assert.equal(db.prepare("SELECT COUNT(*) AS n FROM sqlite_master WHERE sql LIKE '%REFERENCES students%'").get().n, 0);
  assert.equal(db.prepare('SELECT text FROM tickets WHERE uid=?').get('asha').text, 'help');
  assert.equal(db.prepare("SELECT title FROM user_schedules WHERE uid='asha'").get().title, 'Revision');
  assert.equal(db.prepare("SELECT COUNT(*) AS n FROM sqlite_master WHERE name='student_schedules'").get().n, 0);

  await sqliteAccountDeletion(db).deleteAccount('asha');
  assert.equal(db.prepare("SELECT COUNT(*) AS n FROM users WHERE uid='asha'").get().n, 0);
  assert.equal(db.prepare("SELECT COUNT(*) AS n FROM tickets WHERE uid='asha'").get().n, 0);
});
