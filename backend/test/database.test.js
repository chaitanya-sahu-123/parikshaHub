const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { DatabaseSync } = require('node:sqlite');
const { createDatabase } = require('../dist/database/db.js');
const { allocatePendingApplications } = require('../dist/services/centreService.js');

test('database startup upgrades paid applications and seeds cities into existing databases', async (t) => {
  const tempDir = await fs.promises.mkdtemp(path.join(os.tmpdir(), 'parikshahub-migration-'));
  const databasePath = path.join(tempDir, 'legacy.sqlite');
  let activeDatabase;
  t.after(async () => {
    if (activeDatabase) activeDatabase.close();
    await fs.promises.rm(tempDir, { recursive: true, force: true });
  });

  const legacyDatabase = new DatabaseSync(databasePath);
  legacyDatabase.exec(`
    CREATE TABLE centres (
      id TEXT PRIMARY KEY,
      name TEXT NOT NULL,
      city TEXT NOT NULL,
      address TEXT NOT NULL,
      accessible INTEGER NOT NULL DEFAULT 0
    );
    CREATE TABLE shifts (
      id TEXT PRIMARY KEY,
      centre_id TEXT NOT NULL,
      name TEXT NOT NULL,
      start_time TEXT NOT NULL,
      end_time TEXT NOT NULL,
      capacity INTEGER NOT NULL
    );
    INSERT INTO centres (id, name, city, address, accessible)
      VALUES ('demo-delhi', 'Demo Examination Centre - Delhi', 'New Delhi', 'Demo location, New Delhi', 1);
    INSERT INTO shifts (id, centre_id, name, start_time, end_time, capacity)
      VALUES ('demo-delhi-morning', 'demo-delhi', 'Morning', '09:00', '12:00', 30);
    INSERT INTO shifts (id, centre_id, name, start_time, end_time, capacity)
      VALUES ('demo-delhi-afternoon', 'demo-delhi', 'Afternoon', '15:00', '18:00', 25);
    CREATE TABLE applications (
      id TEXT PRIMARY KEY,
      user_id TEXT NOT NULL UNIQUE,
      exam TEXT NOT NULL DEFAULT 'Govt Recruitment Exam',
      full_name TEXT NOT NULL,
      date_of_birth TEXT NOT NULL,
      phone TEXT NOT NULL,
      preferred_city TEXT NOT NULL,
      accommodation_required INTEGER NOT NULL DEFAULT 0,
      document_verified INTEGER NOT NULL DEFAULT 0,
      payment_status TEXT NOT NULL DEFAULT 'pending',
      transaction_id TEXT,
      centre_id TEXT,
      shift_id TEXT,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );
    INSERT INTO applications (
      id, user_id, full_name, date_of_birth, phone, preferred_city,
      payment_status, created_at, updated_at
    ) VALUES (
      'legacy-application', 'legacy-user', 'Legacy Candidate', '2000-01-01',
      '+911234567890', 'Hyderabad', 'success', '2026-01-01', '2026-01-01'
    );
    CREATE TABLE answer_keys (
      exam_day INTEGER NOT NULL,
      shift_name TEXT NOT NULL,
      version INTEGER NOT NULL,
      status TEXT NOT NULL,
      answers_json TEXT NOT NULL,
      dropped_questions_json TEXT NOT NULL DEFAULT '[]',
      updated_at TEXT NOT NULL,
      finalized_at TEXT,
      PRIMARY KEY (exam_day, shift_name)
    );
    CREATE TABLE candidate_responses (
      application_id TEXT PRIMARY KEY,
      exam_day INTEGER NOT NULL,
      shift_name TEXT NOT NULL,
      answers_json TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );
  `);
  legacyDatabase.close();

  activeDatabase = createDatabase(databasePath);
  const columns = activeDatabase.prepare('PRAGMA table_info(applications)').all().map((column) => column.name);
  assert.ok(columns.includes('second_preferred_city'));
  assert.ok(columns.includes('third_preferred_city'));
  assert.ok(columns.includes('aadhaar_last_four'));
  assert.ok(columns.includes('roll_number'));
  assert.ok(activeDatabase.prepare('PRAGMA table_info(answer_keys)').all().some((column) => column.name === 'is_demo'));
  assert.ok(activeDatabase.prepare('PRAGMA table_info(candidate_responses)').all().some((column) => column.name === 'is_demo'));
  const centreColumns = activeDatabase.prepare('PRAGMA table_info(centres)').all().map((column) => column.name);
  assert.ok(centreColumns.includes('capacity'));
  const legacyCentre = activeDatabase.prepare('SELECT name, address, capacity FROM centres WHERE id = ?').get('demo-delhi');
  assert.equal(legacyCentre.capacity, 55);
  assert.equal(legacyCentre.name, 'New Delhi Computer-Based Test Centre - Digital Zone 1');
  assert.match(legacyCentre.address, /Hauz Khas/);
  assert.equal(
    activeDatabase.prepare('SELECT name FROM centres WHERE id = ?').get('demo-delhi-2').name,
    'New Delhi Computer-Based Test Centre - Digital Zone 2',
  );
  const paidApplication = activeDatabase.prepare(
    'SELECT roll_number FROM applications WHERE id = ?',
  ).get('legacy-application');
  assert.match(paidApplication.roll_number, /^\d{10}$/);
  allocatePendingApplications(activeDatabase);
  const allocatedApplication = activeDatabase.prepare(
    'SELECT centre_id FROM applications WHERE id = ?',
  ).get('legacy-application');
  assert.equal(allocatedApplication.centre_id, 'demo-hyderabad');

  const seededCities = activeDatabase.prepare('SELECT city FROM centres').all().map((centre) => centre.city);
  assert.ok(seededCities.includes('Hyderabad'));
  assert.ok(seededCities.includes('Mumbai'));
  assert.ok(seededCities.includes('Chennai'));
  const cityCentreCounts = activeDatabase.prepare(`
    SELECT city, COUNT(*) AS count FROM centres GROUP BY city
  `).all();
  assert.ok(cityCentreCounts.every((city) => city.count === 2));
  const cityCentres = activeDatabase.prepare(
    'SELECT id, capacity FROM centres WHERE city = ? ORDER BY id',
  ).all('Hyderabad');
  assert.equal(cityCentres.length, 2);
  assert.deepEqual(cityCentres.map((centre) => centre.capacity), [110, 110]);
  const shifts = activeDatabase.prepare(`
    SELECT exam_day, name, capacity FROM shifts
    WHERE centre_id = ? ORDER BY exam_day, start_time
  `).all('demo-hyderabad');
  assert.equal(shifts.length, 6);
  assert.deepEqual(shifts.map((shift) => shift.exam_day), [1, 1, 1, 2, 2, 2]);
  assert.equal(new Set(shifts.map((shift) => shift.capacity)).size, 1);
  const persistedCapacities = cityCentres.map((centre) => centre.capacity);
  activeDatabase.prepare(
    'INSERT INTO centres (id, name, city, address, accessible) VALUES (?, ?, ?, ?, ?)',
  ).run('custom-centre', 'Custom Centre', 'Custom City', 'Demo address', 0);
  activeDatabase.prepare('DELETE FROM shifts WHERE centre_id = ?').run('demo-mumbai');
  activeDatabase.prepare('DELETE FROM centres WHERE id = ?').run('demo-mumbai');
  activeDatabase.close();
  activeDatabase = undefined;

  activeDatabase = createDatabase(databasePath);
  assert.ok(activeDatabase.prepare('SELECT id FROM centres WHERE id = ?').get('custom-centre'));
  assert.ok(activeDatabase.prepare('SELECT id FROM centres WHERE id = ?').get('demo-mumbai'));
  const reopenedCapacities = activeDatabase.prepare(
    'SELECT id, capacity FROM centres WHERE city = ? ORDER BY id',
  ).all('Hyderabad').map((centre) => centre.capacity);
  assert.deepEqual(reopenedCapacities, persistedCapacities);
  activeDatabase.close();
  activeDatabase = undefined;
});
