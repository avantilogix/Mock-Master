import { DatabaseSync } from 'node:sqlite';

// Databases created before accounts moved to `users` still point their foreign keys at a `students` table that no
// longer exists, which makes every write to `users` fail (for example deleting an account). Repoint them in place.
function repairLegacyStudentReferences(db) {
  const stale = db.prepare("SELECT name, sql FROM sqlite_master WHERE type='table' AND sql LIKE '%REFERENCES students%'").all();
  if (stale.length) {
    db.exec('PRAGMA foreign_keys=OFF');
    try {
      db.exec('BEGIN');
      for (const {name, sql} of stale) {
        const indexes = db.prepare("SELECT sql FROM sqlite_master WHERE type='index' AND tbl_name=? AND sql IS NOT NULL").all(name);
        const fixed = sql.replaceAll('REFERENCES students', 'REFERENCES users').replace(/^CREATE TABLE\s+\S+/i, `CREATE TABLE "${name}__new"`);
        db.exec(fixed);
        db.exec(`INSERT INTO "${name}__new" SELECT * FROM "${name}"`);
        db.exec(`DROP TABLE "${name}"`);
        db.exec(`ALTER TABLE "${name}__new" RENAME TO "${name}"`);
        for (const index of indexes) db.exec(index.sql);
      }
      db.exec('COMMIT');
    } catch (error) {
      db.exec('ROLLBACK');
      throw error;
    } finally {
      db.exec('PRAGMA foreign_keys=ON');
    }
  }
  const hasLegacySchedules = db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='student_schedules'").get();
  if (hasLegacySchedules) {
    const existing = new Set(db.prepare('PRAGMA table_info(student_schedules)').all().map(column => column.name));
    const value = (column, fallback) => existing.has(column) ? column : fallback;
    db.exec(`INSERT OR IGNORE INTO user_schedules (id, uid, title, day, starts_at, duration, description, created_at, updated_at)
      SELECT id, uid, title, day, starts_at, duration, ${value('description', "''")}, ${value('created_at', "''")},
        ${value('updated_at', value('created_at', "''"))} FROM student_schedules;
      DROP TABLE student_schedules;`);
  }
}

export function openDatabase(path) {
  const db = new DatabaseSync(path);
  db.exec(`
    PRAGMA foreign_keys=ON;
    PRAGMA journal_mode=WAL;
    CREATE TABLE IF NOT EXISTS users (
      uid TEXT PRIMARY KEY, phone TEXT NOT NULL, name TEXT NOT NULL DEFAULT ''
    ) STRICT;
    CREATE TABLE IF NOT EXISTS courses (
      id TEXT PRIMARY KEY, title TEXT NOT NULL, description TEXT NOT NULL, price INTEGER NOT NULL
    ) STRICT;
    CREATE TABLE IF NOT EXISTS orders (
      id TEXT PRIMARY KEY, uid TEXT NOT NULL REFERENCES users, course TEXT NOT NULL REFERENCES courses,
      amount INTEGER NOT NULL, payment TEXT UNIQUE, UNIQUE (uid, course)
    ) STRICT;
    CREATE TABLE IF NOT EXISTS coupons (
      code TEXT PRIMARY KEY, data TEXT NOT NULL, used_count INTEGER NOT NULL DEFAULT 0 CHECK(used_count>=0)
    ) STRICT;
    CREATE TABLE IF NOT EXISTS coupon_redemptions (
      code TEXT NOT NULL REFERENCES coupons, uid TEXT NOT NULL REFERENCES users,
      order_id TEXT NOT NULL UNIQUE, PRIMARY KEY(code,uid)
    ) STRICT;
    CREATE TABLE IF NOT EXISTS tests (
      id TEXT PRIMARY KEY, course TEXT NOT NULL REFERENCES courses, title TEXT NOT NULL,
      questions TEXT NOT NULL
    ) STRICT;
    CREATE TABLE IF NOT EXISTS books (
      id TEXT PRIMARY KEY, course TEXT NOT NULL REFERENCES courses, title TEXT NOT NULL,
      pages INTEGER NOT NULL, pdf BLOB NOT NULL
    ) STRICT;
    CREATE TABLE IF NOT EXISTS ebooks (
      id TEXT PRIMARY KEY, title TEXT NOT NULL, description TEXT NOT NULL, price INTEGER NOT NULL,
      pages INTEGER NOT NULL, pdf BLOB NOT NULL, created_at TEXT NOT NULL
    ) STRICT;
    CREATE TABLE IF NOT EXISTS free_materials (
      id TEXT PRIMARY KEY, title TEXT NOT NULL, pages INTEGER NOT NULL, pdf BLOB NOT NULL,
      downloads_enabled INTEGER NOT NULL DEFAULT 0, created_at TEXT NOT NULL
    ) STRICT;
    CREATE TABLE IF NOT EXISTS ebook_orders (
      id TEXT PRIMARY KEY, uid TEXT NOT NULL REFERENCES users, ebook TEXT NOT NULL REFERENCES ebooks,
      amount INTEGER NOT NULL, transaction_ref TEXT NOT NULL DEFAULT '', payment_note TEXT NOT NULL DEFAULT '',
      payment TEXT NOT NULL DEFAULT '', payment_status TEXT NOT NULL DEFAULT 'pending',
      review_note TEXT NOT NULL DEFAULT '', submitted_at TEXT NOT NULL, reviewed_at TEXT NOT NULL DEFAULT '',
      reviewed_by TEXT NOT NULL DEFAULT '', UNIQUE (uid, ebook)
    ) STRICT;
    CREATE TABLE IF NOT EXISTS messages (
      id INTEGER PRIMARY KEY, course TEXT NOT NULL REFERENCES courses,
      uid TEXT NOT NULL REFERENCES users, text TEXT NOT NULL
    ) STRICT;
    CREATE TABLE IF NOT EXISTS reviews (
      course TEXT NOT NULL REFERENCES courses, uid TEXT NOT NULL REFERENCES users,
      rating INTEGER NOT NULL, text TEXT NOT NULL, PRIMARY KEY (course, uid)
    ) STRICT;
    CREATE TABLE IF NOT EXISTS tickets (
      id INTEGER PRIMARY KEY, uid TEXT NOT NULL REFERENCES users, text TEXT NOT NULL
    ) STRICT;
    CREATE TABLE IF NOT EXISTS attempts (
      id TEXT PRIMARY KEY, uid TEXT NOT NULL REFERENCES users, course TEXT NOT NULL REFERENCES courses,
      test TEXT NOT NULL REFERENCES tests, title TEXT NOT NULL, score INTEGER NOT NULL, total INTEGER NOT NULL,
      created_at TEXT NOT NULL
    ) STRICT;
    CREATE TABLE IF NOT EXISTS resources (
      id TEXT PRIMARY KEY, kind TEXT NOT NULL, title TEXT NOT NULL, summary TEXT NOT NULL,
      body TEXT NOT NULL, created_at TEXT NOT NULL
    ) STRICT;
    CREATE TABLE IF NOT EXISTS schedules (
      id TEXT PRIMARY KEY, title TEXT NOT NULL, day TEXT NOT NULL, starts_at TEXT NOT NULL,
      duration TEXT NOT NULL, description TEXT NOT NULL, created_at TEXT NOT NULL
    ) STRICT;
    CREATE TABLE IF NOT EXISTS referrals (
      uid TEXT PRIMARY KEY REFERENCES users, code TEXT NOT NULL UNIQUE, referred_by TEXT NOT NULL DEFAULT '',
      credits INTEGER NOT NULL DEFAULT 0
    ) STRICT;
    CREATE TABLE IF NOT EXISTS settings (
      key TEXT PRIMARY KEY, value TEXT NOT NULL
    ) STRICT;
    CREATE TABLE IF NOT EXISTS publishing_images (
      id TEXT PRIMARY KEY, image BLOB NOT NULL
    ) STRICT;
    CREATE TABLE IF NOT EXISTS payment_settings (
      id INTEGER PRIMARY KEY CHECK (id=1), upi_id TEXT NOT NULL DEFAULT '',
      payee_name TEXT NOT NULL DEFAULT '', method TEXT NOT NULL DEFAULT 'upi',
      qr BLOB, qr_type TEXT NOT NULL DEFAULT ''
    ) STRICT;
    CREATE TABLE IF NOT EXISTS razorpay_orders (
      id TEXT PRIMARY KEY, uid TEXT NOT NULL REFERENCES users, course TEXT NOT NULL REFERENCES courses,
      amount INTEGER NOT NULL, original_amount INTEGER NOT NULL, credits_used INTEGER NOT NULL DEFAULT 0,
      coupon_code TEXT NOT NULL DEFAULT '', discount_amount INTEGER NOT NULL DEFAULT 0,
      status TEXT NOT NULL DEFAULT 'created', payment_id TEXT NOT NULL DEFAULT '', created_at TEXT NOT NULL
    ) STRICT;
    CREATE TABLE IF NOT EXISTS razorpay_ebook_orders (
      id TEXT PRIMARY KEY, uid TEXT NOT NULL REFERENCES users, ebook TEXT NOT NULL REFERENCES ebooks,
      amount INTEGER NOT NULL, status TEXT NOT NULL DEFAULT 'created', payment_id TEXT NOT NULL DEFAULT '',
      created_at TEXT NOT NULL
    ) STRICT;
    CREATE TABLE IF NOT EXISTS videos (
      id TEXT PRIMARY KEY, title TEXT NOT NULL, description TEXT NOT NULL,
      video_id TEXT NOT NULL, course TEXT NOT NULL DEFAULT '', created_at TEXT NOT NULL
    ) STRICT;
    CREATE TABLE IF NOT EXISTS chapter_videos (
      id TEXT PRIMARY KEY, course TEXT NOT NULL REFERENCES courses, title TEXT NOT NULL,
      subject TEXT NOT NULL, chapter TEXT NOT NULL, type TEXT NOT NULL, size INTEGER NOT NULL,
      created_at TEXT NOT NULL
    ) STRICT;
    CREATE TABLE IF NOT EXISTS course_folders (
      id TEXT PRIMARY KEY, course TEXT REFERENCES courses, kind TEXT NOT NULL CHECK(kind IN ('content', 'tests')),
      name TEXT NOT NULL, parent_id TEXT
    ) STRICT;
    CREATE UNIQUE INDEX IF NOT EXISTS course_folder_siblings
      ON course_folders (course, kind, COALESCE(parent_id, ''), name);
    CREATE TABLE IF NOT EXISTS user_schedules (
      id TEXT PRIMARY KEY, uid TEXT NOT NULL REFERENCES users, title TEXT NOT NULL, day TEXT NOT NULL,
      starts_at TEXT NOT NULL, duration INTEGER NOT NULL, description TEXT NOT NULL,
      created_at TEXT NOT NULL, updated_at TEXT NOT NULL
    ) STRICT;
    CREATE TABLE IF NOT EXISTS exam_sessions (
      id TEXT PRIMARY KEY, uid TEXT NOT NULL REFERENCES users, test TEXT NOT NULL REFERENCES tests,
      started_at TEXT NOT NULL, answers TEXT NOT NULL DEFAULT '[]', marked TEXT NOT NULL DEFAULT '[]',
      active INTEGER NOT NULL DEFAULT 1, UNIQUE (uid, test, id)
    ) STRICT;
    CREATE INDEX IF NOT EXISTS user_schedules_uid ON user_schedules (uid);
    CREATE TABLE IF NOT EXISTS account_deletion_requests (
      id TEXT PRIMARY KEY, phone TEXT NOT NULL, note TEXT NOT NULL DEFAULT '',
      status TEXT NOT NULL DEFAULT 'pending' CHECK(status IN ('pending', 'completed', 'rejected')),
      resolution TEXT NOT NULL DEFAULT '', resolution_note TEXT NOT NULL DEFAULT '', resolved_by TEXT NOT NULL DEFAULT '',
      created_at TEXT NOT NULL, resolved_at TEXT NOT NULL DEFAULT ''
    ) STRICT;
  `);
  repairLegacyStudentReferences(db);
  if (db.prepare('PRAGMA table_info(course_folders)').all().find(column => column.name === 'course').notnull) {
    db.exec('BEGIN IMMEDIATE');
    try {
      db.exec(`
        ALTER TABLE course_folders RENAME TO legacy_course_folders;
        CREATE TABLE course_folders (
          id TEXT PRIMARY KEY, course TEXT REFERENCES courses, kind TEXT NOT NULL CHECK(kind IN ('content', 'tests')),
          name TEXT NOT NULL, parent_id TEXT
        ) STRICT;
        INSERT INTO course_folders (rowid, id, course, kind, name, parent_id)
          SELECT rowid, id, course, kind, name, parent_id FROM legacy_course_folders;
        DROP TABLE legacy_course_folders;
        CREATE UNIQUE INDEX course_folder_siblings
          ON course_folders (course, kind, COALESCE(parent_id, ''), name);
        COMMIT;
      `);
    } catch (error) {
      db.exec('ROLLBACK');
      db.close();
      throw error;
    }
  }
  const folderColumns = new Set(db.prepare('PRAGMA table_info(course_folders)').all().map(column => column.name));
  if (!folderColumns.has('scope')) db.exec(`ALTER TABLE course_folders ADD COLUMN scope TEXT NOT NULL DEFAULT 'course'
    CHECK((scope='course' AND course IS NOT NULL) OR (scope='free-materials' AND course IS NULL))`);
  for (const column of ['created_at', 'updated_at']) {
    if (!folderColumns.has(column)) db.exec(`ALTER TABLE course_folders ADD COLUMN ${column} TEXT NOT NULL DEFAULT ''`);
  }
  db.exec(`CREATE UNIQUE INDEX IF NOT EXISTS free_material_folder_siblings
    ON course_folders (kind, COALESCE(parent_id, ''), name) WHERE scope='free-materials'`);
  const freeColumns = new Set(db.prepare('PRAGMA table_info(free_materials)').all().map(column => column.name));
  if (!freeColumns.has('folder_id')) db.exec('ALTER TABLE free_materials ADD COLUMN folder_id TEXT');
  if (!freeColumns.has('updated_at')) {
    db.exec("ALTER TABLE free_materials ADD COLUMN updated_at TEXT NOT NULL DEFAULT ''");
    db.exec('UPDATE free_materials SET updated_at=created_at');
  }
  for (const table of ['tests', 'books', 'chapter_videos']) {
    const columns = new Set(db.prepare(`PRAGMA table_info(${table})`).all().map(column => column.name));
    if (!columns.has('folder_id')) db.exec(`ALTER TABLE ${table} ADD COLUMN folder_id TEXT`);
  }
  // Rows created before this column existed keep '' and are shown as "Date not recorded".
  for (const table of ['courses', 'tests', 'books']) {
    const columns = new Set(db.prepare(`PRAGMA table_info(${table})`).all().map(column => column.name));
    if (!columns.has('created_at')) db.exec(`ALTER TABLE ${table} ADD COLUMN created_at TEXT NOT NULL DEFAULT ''`);
  }
  db.exec(`DROP TABLE IF EXISTS razorpay_physical_orders;
    DROP TABLE IF EXISTS physical_orders;
    DROP TABLE IF EXISTS physical_books;`);
  const orderColumns = new Set(db.prepare('PRAGMA table_info(orders)').all().map(column => column.name));
  if (!orderColumns.has('coupon_code')) db.exec("ALTER TABLE orders ADD COLUMN coupon_code TEXT NOT NULL DEFAULT ''");
  if (!orderColumns.has('discount_amount')) db.exec('ALTER TABLE orders ADD COLUMN discount_amount INTEGER NOT NULL DEFAULT 0');
  if (!orderColumns.has('credits_used')) db.exec('ALTER TABLE orders ADD COLUMN credits_used INTEGER NOT NULL DEFAULT 0');
  if (!orderColumns.has('original_amount')) db.exec('ALTER TABLE orders ADD COLUMN original_amount INTEGER NOT NULL DEFAULT 0');
  const ebookOrderColumns = new Set(db.prepare('PRAGMA table_info(razorpay_ebook_orders)').all().map(column => column.name));
  if (!ebookOrderColumns.has('original_amount')) db.exec('ALTER TABLE razorpay_ebook_orders ADD COLUMN original_amount INTEGER NOT NULL DEFAULT 0');
  if (!ebookOrderColumns.has('coupon_code')) db.exec("ALTER TABLE razorpay_ebook_orders ADD COLUMN coupon_code TEXT NOT NULL DEFAULT ''");
  if (!ebookOrderColumns.has('discount_amount')) db.exec('ALTER TABLE razorpay_ebook_orders ADD COLUMN discount_amount INTEGER NOT NULL DEFAULT 0');
  const userColumns = new Set(db.prepare('PRAGMA table_info(users)').all().map(column => column.name));
  if (!userColumns.has('disabled')) db.exec("ALTER TABLE users ADD COLUMN disabled INTEGER NOT NULL DEFAULT 0");
  for (const column of ['device_id', 'device_seen_at', 'device_name']) {
    if (!userColumns.has(column)) db.exec(`ALTER TABLE users ADD COLUMN ${column} TEXT NOT NULL DEFAULT ''`);
  }
  const resourceColumns = new Set(db.prepare('PRAGMA table_info(resources)').all().map(column => column.name));
  if (!resourceColumns.has('published_at')) db.exec("ALTER TABLE resources ADD COLUMN published_at TEXT NOT NULL DEFAULT ''");
  if (!resourceColumns.has('media')) db.exec("ALTER TABLE resources ADD COLUMN media TEXT NOT NULL DEFAULT '{}'");
  if (!resourceColumns.has('downloads_enabled')) db.exec('ALTER TABLE resources ADD COLUMN downloads_enabled INTEGER NOT NULL DEFAULT 0');
  db.exec(`CREATE TABLE IF NOT EXISTS resource_uploads (
    id TEXT PRIMARY KEY, uid TEXT NOT NULL REFERENCES users, files TEXT NOT NULL, expires INTEGER NOT NULL
  ) STRICT`);
  const bookColumns = new Set(db.prepare('PRAGMA table_info(books)').all().map(column => column.name));
  if (!bookColumns.has('subject')) db.exec("ALTER TABLE books ADD COLUMN subject TEXT NOT NULL DEFAULT 'General'");
  if (!bookColumns.has('chapter')) db.exec("ALTER TABLE books ADD COLUMN chapter TEXT NOT NULL DEFAULT 'Chapter 1'");
  const chapterVideoColumns = new Set(db.prepare('PRAGMA table_info(chapter_videos)').all().map(column => column.name));
  if (!chapterVideoColumns.has('file_id')) db.exec("ALTER TABLE chapter_videos ADD COLUMN file_id TEXT NOT NULL DEFAULT ''");
  const ebookColumns = new Set(db.prepare('PRAGMA table_info(ebooks)').all().map(column => column.name));
  if (!ebookColumns.has('demo_pdf')) db.exec('ALTER TABLE ebooks ADD COLUMN demo_pdf BLOB');
  if (!ebookColumns.has('demo_pages')) db.exec('ALTER TABLE ebooks ADD COLUMN demo_pages INTEGER NOT NULL DEFAULT 0');
  if (!ebookColumns.has('archived')) db.exec('ALTER TABLE ebooks ADD COLUMN archived INTEGER NOT NULL DEFAULT 0');
  const testColumns = new Set(db.prepare('PRAGMA table_info(tests)').all().map(column => column.name));
  if (!testColumns.has('resource_id')) db.exec('ALTER TABLE tests ADD COLUMN resource_id TEXT');
  if (!testColumns.has('live')) db.exec('ALTER TABLE tests ADD COLUMN live INTEGER NOT NULL DEFAULT 0');
  if (!testColumns.has('starts_at')) db.exec("ALTER TABLE tests ADD COLUMN starts_at TEXT NOT NULL DEFAULT ''");
  if (!testColumns.has('duration_minutes')) db.exec('ALTER TABLE tests ADD COLUMN duration_minutes INTEGER NOT NULL DEFAULT 0');
  if (!testColumns.has('expires_at')) db.exec("ALTER TABLE tests ADD COLUMN expires_at TEXT NOT NULL DEFAULT ''");
  if (!testColumns.has('attempts_limit')) db.exec('ALTER TABLE tests ADD COLUMN attempts_limit INTEGER NOT NULL DEFAULT 2');
  if (!testColumns.has('marks_per_question')) db.exec('ALTER TABLE tests ADD COLUMN marks_per_question REAL NOT NULL DEFAULT 1');
  if (!testColumns.has('negative_mark')) db.exec('ALTER TABLE tests ADD COLUMN negative_mark REAL NOT NULL DEFAULT 0');
  if (!testColumns.has('sections')) db.exec("ALTER TABLE tests ADD COLUMN sections TEXT NOT NULL DEFAULT '[]'");
  if (!testColumns.has('question_paper_download')) db.exec("ALTER TABLE tests ADD COLUMN question_paper_download INTEGER NOT NULL DEFAULT 0");
  if (!testColumns.has('published')) db.exec('ALTER TABLE tests ADD COLUMN published INTEGER NOT NULL DEFAULT 1');
  const attemptColumns = new Set(db.prepare('PRAGMA table_info(attempts)').all().map(column => column.name));
  if (!attemptColumns.has('answers')) db.exec("ALTER TABLE attempts ADD COLUMN answers TEXT NOT NULL DEFAULT '[]'");
  if (!attemptColumns.has('max_marks')) db.exec('ALTER TABLE attempts ADD COLUMN max_marks REAL NOT NULL DEFAULT 0');
  if (!attemptColumns.has('negative')) db.exec('ALTER TABLE attempts ADD COLUMN negative REAL NOT NULL DEFAULT 0');
  if (!attemptColumns.has('elapsed_seconds')) db.exec('ALTER TABLE attempts ADD COLUMN elapsed_seconds INTEGER NOT NULL DEFAULT 0');
  if (!attemptColumns.has('section_scores')) db.exec("ALTER TABLE attempts ADD COLUMN section_scores TEXT NOT NULL DEFAULT '[]'");
  if (!attemptColumns.has('review_questions')) db.exec('ALTER TABLE attempts ADD COLUMN review_questions TEXT');
  if (!userColumns.has('exam_preference')) db.exec("ALTER TABLE users ADD COLUMN exam_preference TEXT NOT NULL DEFAULT ''");
  const courseColumns = new Set(db.prepare('PRAGMA table_info(courses)').all().map(column => column.name));
  if (!courseColumns.has('downloads_enabled')) db.exec('ALTER TABLE courses ADD COLUMN downloads_enabled INTEGER NOT NULL DEFAULT 0');
  if (!courseColumns.has('archived')) db.exec('ALTER TABLE courses ADD COLUMN archived INTEGER NOT NULL DEFAULT 0');
  if (!courseColumns.has('is_visible')) db.exec('ALTER TABLE courses ADD COLUMN is_visible INTEGER NOT NULL DEFAULT 1 CHECK(is_visible IN (0,1))');
  if (!testColumns.has('is_visible')) db.exec('ALTER TABLE tests ADD COLUMN is_visible INTEGER NOT NULL DEFAULT 1 CHECK(is_visible IN (0,1))');
  if (!userColumns.has('email')) db.exec("ALTER TABLE users ADD COLUMN email TEXT NOT NULL DEFAULT ''");
  if (!userColumns.has('username')) db.exec("ALTER TABLE users ADD COLUMN username TEXT NOT NULL DEFAULT ''");
  if (!userColumns.has('mobile')) db.exec("ALTER TABLE users ADD COLUMN mobile TEXT NOT NULL DEFAULT ''");
  if (!userColumns.has('first_name')) db.exec("ALTER TABLE users ADD COLUMN first_name TEXT NOT NULL DEFAULT ''");
  if (!userColumns.has('last_name')) db.exec("ALTER TABLE users ADD COLUMN last_name TEXT NOT NULL DEFAULT ''");
  if (!userColumns.has('welcome_sent_at')) db.exec("ALTER TABLE users ADD COLUMN welcome_sent_at TEXT NOT NULL DEFAULT ''");
  db.exec(`UPDATE users SET name='' WHERE lower(trim(COALESCE(name,''))) IN ('null','undefined');
    UPDATE users SET mobile=substr(phone, 4) WHERE mobile='' AND phone GLOB '+91[6-9][0-9][0-9][0-9][0-9][0-9][0-9][0-9][0-9][0-9]';
    UPDATE users SET phone='+91' || mobile WHERE mobile GLOB '[6-9][0-9][0-9][0-9][0-9][0-9][0-9][0-9][0-9][0-9]' AND phone<>'+91' || mobile;
    UPDATE users SET first_name='' WHERE lower(trim(COALESCE(first_name,''))) IN ('null','undefined');
    UPDATE users SET last_name='' WHERE lower(trim(COALESCE(last_name,''))) IN ('null','undefined');
    UPDATE users SET email='' WHERE lower(trim(COALESCE(email,''))) IN ('null','undefined');
    UPDATE users SET username='' WHERE lower(trim(COALESCE(username,''))) IN ('null','undefined');
    UPDATE users SET mobile='' WHERE lower(trim(COALESCE(mobile,''))) IN ('null','undefined');
  `);
  const additions = [
    ['payment_status', "TEXT NOT NULL DEFAULT 'pending'"],
    ['transaction_ref', 'TEXT NOT NULL DEFAULT \'\''],
    ['payment_note', "TEXT NOT NULL DEFAULT ''"],
    ['review_note', "TEXT NOT NULL DEFAULT ''"],
    ['submitted_at', "TEXT NOT NULL DEFAULT ''"],
    ['reviewed_at', "TEXT NOT NULL DEFAULT ''"],
    ['reviewed_by', "TEXT NOT NULL DEFAULT ''"],
  ];
  for (const [name, definition] of additions) {
    if (!orderColumns.has(name)) db.exec(`ALTER TABLE orders ADD COLUMN ${name} ${definition}`);
  }
  return db;
}
