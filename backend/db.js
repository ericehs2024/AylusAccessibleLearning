const path = require('path');
const fs = require('fs');
// Load base .env first, then override with .env.local if present
require('dotenv').config();
const localEnv = path.join(__dirname, '.env.local');
if (fs.existsSync(localEnv)) {
  require('dotenv').config({ path: localEnv, override: true });
}
const mysql = require('mysql2/promise');
const bcrypt = require('bcryptjs');

let pool = null;

function getPool() {
  if (pool) return pool;
  pool = mysql.createPool({
    host: process.env.DB_HOST || 'localhost',
    port: Number(process.env.DB_PORT || 3306),
    user: process.env.DB_USER,
    password: process.env.DB_PASSWORD,
    database: process.env.DB_NAME,
    waitForConnections: true,
    connectionLimit: Number(process.env.DB_CONNECTION_LIMIT || 10),
    queueLimit: 0,
    enableKeepAlive: true,
    // Store/retrieve all dates as UTC so client can render in browser timezone
    timezone: 'Z',
    dateStrings: false,
  });
  return pool;
}

// helper: serialize DB date/datetime values to UTC ISO string for JSON
function toISOStringOrNull(v) {
  if (!v) return null;
  const d = v instanceof Date ? v : new Date(v);
  if (isNaN(d.getTime())) return null;
  return d.toISOString();
}

async function ensureDatabase() {
  // Create DB if not exists (needed for localhost .env.local where DB may not exist yet)
  const tmp = await mysql.createConnection({
    host: process.env.DB_HOST || '127.0.0.1',
    port: Number(process.env.DB_PORT || 3306),
    user: process.env.DB_USER,
    password: process.env.DB_PASSWORD,
  });
  const dbName = process.env.DB_NAME;
  if (dbName) {
    await tmp.query(`CREATE DATABASE IF NOT EXISTS \`${dbName}\` CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci`);
  }
  await tmp.end();
}

async function initDb() {
  await ensureDatabase();
  const p = getPool();

  // Create tables if not exist
  await p.query(`
    CREATE TABLE IF NOT EXISTS branches (
      id VARCHAR(64) PRIMARY KEY,
      name VARCHAR(255) NOT NULL,
      username VARCHAR(255) NOT NULL UNIQUE,
      passwordHash VARCHAR(255) NOT NULL,
      email VARCHAR(255),
      homeTitle TEXT,
      homeSections JSON,
      createdAt TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
      updatedAt TIMESTAMP DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;
  `);
  // add email column if upgrading from older schema
  try { await p.query(`ALTER TABLE branches ADD COLUMN email VARCHAR(255)`); } catch (e) { /* already exists */ }
  // featured flag for the Branches tab spotlight section
  try { await p.query(`ALTER TABLE branches ADD COLUMN featured TINYINT(1) NOT NULL DEFAULT 0`); } catch (e) { /* already exists */ }

  await p.query(`
    CREATE TABLE IF NOT EXISTS password_resets (
      id INT AUTO_INCREMENT PRIMARY KEY,
      branchId VARCHAR(64) NOT NULL,
      email VARCHAR(255) NOT NULL,
      code VARCHAR(10) NOT NULL,
      expiresAt DATETIME NOT NULL,
      used TINYINT(1) DEFAULT 0,
      verified TINYINT(1) DEFAULT 0,
      createdAt TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
      INDEX idx_branch (branchId),
      INDEX idx_code (code),
      INDEX idx_expires (expiresAt),
      CONSTRAINT fk_reset_branch FOREIGN KEY (branchId) REFERENCES branches(id) ON DELETE CASCADE
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;
  `);

  await p.query(`
    CREATE TABLE IF NOT EXISTS posts (
      id VARCHAR(64) PRIMARY KEY,
      branchId VARCHAR(64) NOT NULL,
      title VARCHAR(500) NOT NULL,
      date DATETIME NOT NULL,
      sections JSON,
      requiredAges VARCHAR(255),
      location VARCHAR(500),
      signUpLink TEXT,
      volunteersNeeded INT NULL,
      volunteerStatus VARCHAR(16) NULL,
      extraDescription TEXT,
      createdAt TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
      updatedAt TIMESTAMP DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
      INDEX idx_branch_date (branchId, date),
      INDEX idx_date (date),
      CONSTRAINT fk_branch FOREIGN KEY (branchId) REFERENCES branches(id) ON DELETE CASCADE
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;
  `);
  // add wireframe columns if upgrading from older schema
  try { await p.query(`ALTER TABLE posts ADD COLUMN requiredAges VARCHAR(255)`); } catch (e) { /* already exists */ }
  try { await p.query(`ALTER TABLE posts ADD COLUMN location VARCHAR(500)`); } catch (e) { /* already exists */ }
  try { await p.query(`ALTER TABLE posts ADD COLUMN signUpLink TEXT`); } catch (e) { /* already exists */ }
  try { await p.query(`ALTER TABLE posts ADD COLUMN volunteersNeeded INT NULL`); } catch (e) { /* already exists */ }
  try { await p.query(`ALTER TABLE posts ADD COLUMN volunteerStatus VARCHAR(16) NULL`); } catch (e) { /* already exists */ }
  try { await p.query(`ALTER TABLE posts ADD COLUMN extraDescription TEXT`); } catch (e) { /* already exists */ }

  await p.query(`
    CREATE TABLE IF NOT EXISTS comments (
      id VARCHAR(64) PRIMARY KEY,
      postId VARCHAR(64) NOT NULL,
      authorName VARCHAR(255) NOT NULL,
      text TEXT NOT NULL,
      createdAt DATETIME NOT NULL,
      INDEX idx_post (postId),
      INDEX idx_created (createdAt),
      CONSTRAINT fk_comment_post FOREIGN KEY (postId) REFERENCES posts(id) ON DELETE CASCADE
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;
  `);

  await p.query(`
    CREATE TABLE IF NOT EXISTS resources (
      id VARCHAR(64) PRIMARY KEY,
      branchId VARCHAR(64) NOT NULL,
      title VARCHAR(500) NOT NULL,
      category VARCHAR(64) NOT NULL,
      description TEXT,
      fileUrl VARCHAR(500),
      fileName VARCHAR(255),
      fileType VARCHAR(100),
      createdAt TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
      updatedAt TIMESTAMP DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
      INDEX idx_branch (branchId),
      INDEX idx_category (category),
      INDEX idx_created (createdAt),
      CONSTRAINT fk_resource_branch FOREIGN KEY (branchId) REFERENCES branches(id) ON DELETE CASCADE
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;
  `);

  await p.query(`
    CREATE TABLE IF NOT EXISTS scrape_logs (
      id INT AUTO_INCREMENT PRIMARY KEY,
      branchUrl VARCHAR(1000) NOT NULL,
      status VARCHAR(16) NOT NULL,
      reason TEXT,
      elapsedSeconds DECIMAL(10,1),
      startDate VARCHAR(32),
      endDate VARCHAR(32),
      activityCount INT DEFAULT 0,
      recordCount INT DEFAULT 0,
      createdAt TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
      INDEX idx_created (createdAt),
      INDEX idx_branchUrl (branchUrl(255))
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;
  `);
  // migrate older schema that used elapsedMs (milliseconds) -> elapsedSeconds
  try { await p.query(`ALTER TABLE scrape_logs ADD COLUMN elapsedSeconds DECIMAL(10,1)`); } catch (e) { /* already exists */ }
  try { await p.query(`UPDATE scrape_logs SET elapsedSeconds = ROUND(elapsedMs/1000, 1) WHERE elapsedSeconds IS NULL AND elapsedMs IS NOT NULL`); } catch (e) { /* no legacy column */ }
  try { await p.query(`ALTER TABLE scrape_logs DROP COLUMN elapsedMs`); } catch (e) { /* already dropped */ }

  await p.query(`
    CREATE TABLE IF NOT EXISTS analytics_events (
      id INT AUTO_INCREMENT PRIMARY KEY,
      eventType VARCHAR(64) NOT NULL,
      branchId VARCHAR(64),
      path VARCHAR(500),
      meta JSON,
      createdAt TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
      INDEX idx_type_created (eventType, createdAt),
      INDEX idx_branch (branchId),
      INDEX idx_path (path(255))
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;
  `);

  await p.query(`
    CREATE TABLE IF NOT EXISTS issue_reports (
      id INT AUTO_INCREMENT PRIMARY KEY,
      email VARCHAR(255),
      branchUrl VARCHAR(1000) NOT NULL,
      issue TEXT NOT NULL,
      page VARCHAR(500),
      branchId VARCHAR(64),
      createdAt TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
      INDEX idx_created (createdAt),
      INDEX idx_branch (branchId)
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;
  `);

  try { await p.query(`ALTER TABLE issue_reports ADD COLUMN email VARCHAR(255)`); } catch (e) { /* already exists */ }

  await p.query(`
    CREATE TABLE IF NOT EXISTS contact_messages (
      id INT AUTO_INCREMENT PRIMARY KEY,
      email VARCHAR(255) NOT NULL,
      branchUrl VARCHAR(1000),
      notes TEXT NOT NULL,
      branchId VARCHAR(64),
      createdAt TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
      INDEX idx_created (createdAt)
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;
  `);

  try { await p.query(`ALTER TABLE contact_messages ADD COLUMN branchUrl VARCHAR(1000)`); } catch (e) { /* already exists */ }

  await p.query(`
    CREATE TABLE IF NOT EXISTS compiler_feedback (
      id BIGINT AUTO_INCREMENT PRIMARY KEY,
      hoursSaved DECIMAL(10,2) NULL,
      review TEXT,
      branchUrl VARCHAR(1000),
      page VARCHAR(500),
      createdAt TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
      INDEX idx_created (createdAt)
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;
  `);

  await p.query(`
    CREATE TABLE IF NOT EXISTS submission_limits (
      id BIGINT AUTO_INCREMENT PRIMARY KEY,
      scope VARCHAR(16) NOT NULL,
      value VARCHAR(191) NOT NULL,
      day DATE NOT NULL,
      hits INT NOT NULL DEFAULT 0,
      UNIQUE KEY uniq_scope_value_day (scope, value, day),
      INDEX idx_day (day)
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;
  `);

  try { await p.query(`DELETE FROM submission_limits WHERE day < DATE_SUB(CURDATE(), INTERVAL 30 DAY)`); } catch (e) { /* ignore */ }

  await p.query(`
    CREATE TABLE IF NOT EXISTS app_logs (
      id BIGINT AUTO_INCREMENT PRIMARY KEY,
      level VARCHAR(16) NOT NULL DEFAULT 'info',
      category VARCHAR(64) NOT NULL DEFAULT 'general',
      message VARCHAR(1000),
      meta JSON,
      branchId VARCHAR(64),
      method VARCHAR(10),
      path VARCHAR(500),
      status INT,
      durationMs INT,
      createdAt TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
      INDEX idx_level_created (level, createdAt),
      INDEX idx_category_created (category, createdAt),
      INDEX idx_created (createdAt)
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;
  `);

  // Seed if empty
  const [rows] = await p.query('SELECT COUNT(*) as c FROM branches');
  if (rows[0].c === 0) {
    await seed();
  }
}

async function seed() {
  const p = getPool();
  const hash1 = bcrypt.hashSync('branch1', 10);
  const hash2 = bcrypt.hashSync('branch2', 10);

  const branches = [
    {
      id: 'branch1',
      name: 'branch1',
      username: 'branch1',
      passwordHash: hash1,
      homeTitle: 'Welcome to Branch 1 - Aylus',
      homeSections: [
        { id: 's1', image: '', text: 'Branch 1 is dedicated to tutoring and volunteering in our local community. We host weekly tutoring sessions and community service events.' },
        { id: 's2', image: '', text: 'Join us to make a difference! Contact branch1 for upcoming opportunities.' }
      ]
    },
    {
      id: 'branch2',
      name: 'Branch 2 - Westside',
      username: 'branch2',
      passwordHash: hash2,
      homeTitle: 'Welcome to Branch 2 - Westside Chapter',
      homeSections: [
        { id: 's3', image: '', text: 'Westside chapter focuses on STEM volunteering and accessibility education.' }
      ]
    }
  ];

  for (const b of branches) {
    await p.query(
      'INSERT INTO branches (id, name, username, passwordHash, homeTitle, homeSections) VALUES (?,?,?,?,?,?) ON DUPLICATE KEY UPDATE name=VALUES(name)',
      [b.id, b.name, b.username, b.passwordHash, b.homeTitle, JSON.stringify(b.homeSections)]
    );
  }

  const posts = [
    {
      id: 'post1',
      branchId: 'branch1',
      title: 'Summer Tutoring Volunteers Needed',
      date: new Date(Date.now() - 86400000 * 2),
      sections: [{ id: 'ps1', image: '', text: 'We are looking for math and science tutors for summer program. 2 hours/week commitment.' }],
      requiredAges: '14-18',
      location: 'Zoom',
      signUpLink: 'https://forms.gle/example1',
      volunteersNeeded: 10,
      volunteerStatus: 'open',
      extraDescription: 'Help middle school students with math and reading. Training provided. Flexible timing.'
    },
    {
      id: 'post2',
      branchId: 'branch2',
      title: 'Beach Cleanup - Volunteers Wanted',
      date: new Date(Date.now() - 86400000),
      sections: [{ id: 'ps2', image: '', text: 'Join our beach cleanup this Saturday 9am. Community service hours provided!' }],
      requiredAges: 'All ages',
      location: 'Santa Monica Beach',
      signUpLink: '',
      volunteersNeeded: 20,
      volunteerStatus: 'open',
      extraDescription: 'Past beach cleanup - thank you to all volunteers who joined!'
    },
    {
      id: 'post3',
      branchId: 'branch1',
      title: 'Upcoming: STEM Workshop for Kids',
      date: new Date(Date.now() + 86400000 * 7),
      sections: [{ id: 'ps3', image: '', text: 'Hands-on STEM activities for elementary students. Volunteers guide small groups through experiments.' }],
      requiredAges: '16+',
      location: 'Zoom + In-person (Library)',
      signUpLink: 'https://forms.gle/example3',
      volunteersNeeded: 8,
      volunteerStatus: 'open',
      extraDescription: 'Upcoming interactive workshop covering robotics and coding basics. Volunteers needed as mentors.'
    }
  ];

  for (const post of posts) {
    await p.query(
      'INSERT INTO posts (id, branchId, title, date, sections, requiredAges, location, signUpLink, volunteersNeeded, volunteerStatus, extraDescription) VALUES (?,?,?,?,?,?,?,?,?,?,?) ON DUPLICATE KEY UPDATE title=VALUES(title), requiredAges=VALUES(requiredAges), location=VALUES(location), signUpLink=VALUES(signUpLink), volunteersNeeded=VALUES(volunteersNeeded), volunteerStatus=VALUES(volunteerStatus), extraDescription=VALUES(extraDescription)',
      [post.id, post.branchId, post.title, post.date, JSON.stringify(post.sections), post.requiredAges, post.location, post.signUpLink, post.volunteersNeeded, post.volunteerStatus, post.extraDescription]
    );
  }
}

function parseVolunteersNeeded(v) {
  if (v === null || v === undefined || v === '') return null;
  const n = parseInt(v, 10);
  if (Number.isNaN(n) || n < 0) return null;
  return n;
}

// Volunteer opportunity status: '' (blank default) | 'open' | 'closed'.
// Blank is stored as NULL. Accepts 'close' as an alias of 'closed'.
function parseVolunteerStatus(v) {
  if (v === null || v === undefined) return null;
  const s = String(v).trim().toLowerCase();
  if (!s) return null;
  if (s === 'open') return 'open';
  if (s === 'closed' || s === 'close') return 'closed';
  return null;
}

// Helpers
function parseSections(val) {
  if (!val) return [];
  if (Array.isArray(val)) return val;
  if (typeof val === 'string') {
    try { return JSON.parse(val); } catch { return []; }
  }
  return val;
}

async function getBranches() {
  const [rows] = await getPool().query('SELECT id, name, username, featured FROM branches ORDER BY id');
  return rows.map(r => ({ id: r.id, name: r.name, username: r.username, featured: !!r.featured }));
}

async function getBranchById(id) {
  const [rows] = await getPool().query('SELECT * FROM branches WHERE id=?', [id]);
  if (rows.length === 0) return null;
  const r = rows[0];
  return {
    id: r.id,
    name: r.name,
    username: r.username,
    passwordHash: r.passwordHash,
    email: r.email || '',
    featured: !!r.featured,
    home: {
      title: r.homeTitle || '',
      sections: parseSections(r.homeSections)
    }
  };
}

async function getBranchByUsername(username) {
  const [rows] = await getPool().query('SELECT * FROM branches WHERE username=?', [username]);
  return rows[0] || null;
}

async function getBranchByEmail(email) {
  const [rows] = await getPool().query('SELECT * FROM branches WHERE email=? LIMIT 1', [email]);
  return rows[0] || null;
}

async function createBranch({ id, name, username, passwordHash, email, homeTitle, homeSections }) {
  await getPool().query(
    'INSERT INTO branches (id, name, username, passwordHash, email, homeTitle, homeSections) VALUES (?,?,?,?,?,?,?)',
    [id, name, username, passwordHash, email || null, homeTitle || `Welcome to ${name}`, JSON.stringify(homeSections || [{ id: 's-' + Date.now(), image: '', text: `Welcome to ${name}!` }])]
  );
  return { id, name, username, passwordHash, email: email || '' };
}

async function updateBranchHome(id, title, sections) {
  await getPool().query('UPDATE branches SET homeTitle=?, homeSections=? WHERE id=?', [title, JSON.stringify(sections), id]);
  return { title, sections };
}

async function setBranchFeatured(id, featured) {
  const [res] = await getPool().query('UPDATE branches SET featured=? WHERE id=?', [featured ? 1 : 0, id]);
  return res.affectedRows > 0;
}

async function getBranchPosts(branchId, limit = 100, offset = 0) {
  limit = Math.max(0, parseInt(limit, 10) || 0);
  offset = Math.max(0, parseInt(offset, 10) || 0);
  const [rows] = await getPool().query(
    `SELECT * FROM posts WHERE branchId=? ORDER BY date DESC LIMIT ${limit} OFFSET ${offset}`,
    [branchId]
  );
  return rows.map(r => ({
    id: r.id,
    branchId: r.branchId,
    title: r.title,
    date: toISOStringOrNull(r.date),
    sections: parseSections(r.sections),
    requiredAges: r.requiredAges || '',
    location: r.location || '',
    signUpLink: r.signUpLink || '',
    volunteersNeeded: r.volunteersNeeded != null ? Number(r.volunteersNeeded) : null,
    volunteerStatus: r.volunteerStatus || null,
    extraDescription: r.extraDescription || ''
  }));
}

async function getAllPosts(limit = 100, offset = 0) {
  // Enriched with branch name via join, paginated - inline limit/offset for MariaDB (needs integers, not quoted strings)
  limit = Math.max(0, parseInt(limit, 10) || 0);
  offset = Math.max(0, parseInt(offset, 10) || 0);
  const [rows] = await getPool().query(
    `SELECT p.*, b.name as branchName FROM posts p
     LEFT JOIN branches b ON b.id = p.branchId
     ORDER BY p.date DESC LIMIT ${limit} OFFSET ${offset}`,
    []);
  return rows.map(r => ({
    id: r.id,
    branchId: r.branchId,
    branchName: r.branchName || r.branchId,
    title: r.title,
    date: toISOStringOrNull(r.date),
    sections: parseSections(r.sections),
    requiredAges: r.requiredAges || '',
    location: r.location || '',
    signUpLink: r.signUpLink || '',
    volunteersNeeded: r.volunteersNeeded != null ? Number(r.volunteersNeeded) : null,
    volunteerStatus: r.volunteerStatus || null,
    extraDescription: r.extraDescription || ''
  }));
}

async function createPost({ id, branchId, title, sections, requiredAges, location, signUpLink, volunteersNeeded, volunteerStatus, extraDescription, date }) {
  const postDate = date ? new Date(date) : new Date();
  const vol = parseVolunteersNeeded(volunteersNeeded);
  // Auto-rule: a headcount > 0 with a blank status opens the opportunity
  let status = parseVolunteerStatus(volunteerStatus);
  if (vol != null && vol > 0 && !status) status = 'open';
  await getPool().query('INSERT INTO posts (id, branchId, title, date, sections, requiredAges, location, signUpLink, volunteersNeeded, volunteerStatus, extraDescription) VALUES (?,?,?,?,?,?,?,?,?,?,?)', [id, branchId, title, postDate, JSON.stringify(sections || []), requiredAges || null, location || null, signUpLink || null, vol, status, extraDescription || null]);
  return { id, branchId, title, date: postDate.toISOString(), sections: sections || [], requiredAges: requiredAges || '', location: location || '', signUpLink: signUpLink || '', volunteersNeeded: vol, volunteerStatus: status, extraDescription: extraDescription || '' };
}

async function updatePost(branchId, postId, { title, sections, requiredAges, location, signUpLink, volunteersNeeded, volunteerStatus, extraDescription, date }) {
  const fields = [];
  const vals = [];
  if (title !== undefined) { fields.push('title=?'); vals.push(title); }
  if (sections !== undefined) { fields.push('sections=?'); vals.push(JSON.stringify(sections)); }
  if (requiredAges !== undefined) { fields.push('requiredAges=?'); vals.push(requiredAges); }
  if (location !== undefined) { fields.push('location=?'); vals.push(location); }
  if (signUpLink !== undefined) { fields.push('signUpLink=?'); vals.push(signUpLink); }
  if (volunteersNeeded !== undefined) { fields.push('volunteersNeeded=?'); vals.push(parseVolunteersNeeded(volunteersNeeded)); }
  if (volunteerStatus !== undefined) { fields.push('volunteerStatus=?'); vals.push(parseVolunteerStatus(volunteerStatus)); }
  if (extraDescription !== undefined) { fields.push('extraDescription=?'); vals.push(extraDescription); }
  if (date !== undefined) { fields.push('date=?'); vals.push(new Date(date)); }
  if (fields.length === 0) return null;
  vals.push(postId, branchId);
  const [res] = await getPool().query(`UPDATE posts SET ${fields.join(', ')} WHERE id=? AND branchId=?`, vals);
  if (res.affectedRows === 0) return null;
  // Auto-rule on write: headcount > 0 with blank status flips to open (organizer can close it later)
  await getPool().query(
    `UPDATE posts SET volunteerStatus='open' WHERE id=? AND branchId=? AND volunteersNeeded IS NOT NULL AND volunteersNeeded > 0 AND (volunteerStatus IS NULL OR volunteerStatus='')`,
    [postId, branchId]
  );
  const [rows] = await getPool().query('SELECT * FROM posts WHERE id=? AND branchId=?', [postId, branchId]);
  if (rows.length === 0) return null;
  const r = rows[0];
  return { id: r.id, branchId: r.branchId, title: r.title, date: toISOStringOrNull(r.date), sections: parseSections(r.sections), requiredAges: r.requiredAges || '', location: r.location || '', signUpLink: r.signUpLink || '', volunteersNeeded: r.volunteersNeeded != null ? Number(r.volunteersNeeded) : null, volunteerStatus: r.volunteerStatus || null, extraDescription: r.extraDescription || '' };
}

async function deletePost(branchId, postId) {
  const [res] = await getPool().query('DELETE FROM posts WHERE id=? AND branchId=?', [postId, branchId]);
  return res.affectedRows > 0;
}

async function updateBranchEmailAndPassword(branchId, email, passwordHash) {
  if (email) {
    await getPool().query('UPDATE branches SET email=?, passwordHash=? WHERE id=?', [email, passwordHash, branchId]);
  } else {
    await getPool().query('UPDATE branches SET passwordHash=? WHERE id=?', [passwordHash, branchId]);
  }
}

async function createPasswordReset(branchId, email, code, expiresAt) {
  // invalidate old unused codes for this branch
  await getPool().query('UPDATE password_resets SET used=1 WHERE branchId=? AND used=0', [branchId]);
  await getPool().query('INSERT INTO password_resets (branchId, email, code, expiresAt) VALUES (?,?,?,?)', [branchId, email, code, expiresAt]);
}

async function getValidReset(branchId, code) {
  const [rows] = await getPool().query(
    'SELECT * FROM password_resets WHERE branchId=? AND code=? AND used=0 AND expiresAt > NOW() ORDER BY id DESC LIMIT 1',
    [branchId, code]
  );
  return rows[0] || null;
}

async function verifyResetCode(branchId, code) {
  const reset = await getValidReset(branchId, code);
  if (!reset) return null;
  await getPool().query('UPDATE password_resets SET verified=1 WHERE id=?', [reset.id]);
  return reset;
}

async function consumeReset(branchId, code) {
  const [rows] = await getPool().query(
    'SELECT * FROM password_resets WHERE branchId=? AND code=? AND verified=1 AND used=0 AND expiresAt > NOW() ORDER BY id DESC LIMIT 1',
    [branchId, code]
  );
  const reset = rows[0];
  if (!reset) return null;
  await getPool().query('UPDATE password_resets SET used=1 WHERE id=?', [reset.id]);
  return reset;
}

async function getPostById(postId) {
  // support both raw and prefixed ids: e.g. post-178... vs 178...
  const candidates = [postId]
  if (postId.startsWith('post-')) candidates.push(postId.slice(5))
  else candidates.push('post-' + postId)
  // try each candidate
  for (const cand of candidates) {
    const [rows] = await getPool().query(
      `SELECT p.*, b.name as branchName FROM posts p LEFT JOIN branches b ON b.id = p.branchId WHERE p.id=? LIMIT 1`,
      [cand]
    );
    if (rows.length > 0) {
      const r = rows[0];
      return {
        id: r.id,
        branchId: r.branchId,
        branchName: r.branchName || r.branchId,
        title: r.title,
        date: toISOStringOrNull(r.date),
        sections: parseSections(r.sections),
        requiredAges: r.requiredAges || '',
        location: r.location || '',
        signUpLink: r.signUpLink || '',
        volunteersNeeded: r.volunteersNeeded != null ? Number(r.volunteersNeeded) : null,
        volunteerStatus: r.volunteerStatus || null,
        extraDescription: r.extraDescription || ''
      };
    }
  }
  return null;
}

async function getPostComments(postId) {
  // try both prefixed and raw ids for compatibility
  const candidates = [postId]
  if (postId.startsWith('post-')) candidates.push(postId.slice(5))
  else candidates.push('post-' + postId)
  const placeholders = candidates.map(()=>'?').join(',')
  const [rows] = await getPool().query(
    `SELECT * FROM comments WHERE postId IN (${placeholders}) ORDER BY createdAt ASC`,
    candidates
  );
  return rows.map(r => ({
    id: r.id,
    postId: r.postId,
    authorName: r.authorName,
    text: r.text,
    createdAt: toISOStringOrNull(r.createdAt)
  }));
}

async function createComment({ id, postId, authorName, text }) {
  const createdAt = new Date();
  await getPool().query(
    'INSERT INTO comments (id, postId, authorName, text, createdAt) VALUES (?,?,?,?,?)',
    [id, postId, authorName, text, createdAt]
  );
  return { id, postId, authorName, text, createdAt: createdAt.toISOString() };
}

async function deleteComment(postId, commentId) {
  const candidates = [postId]
  if (postId.startsWith('post-')) candidates.push(postId.slice(5))
  else candidates.push('post-' + postId)
  const placeholders = candidates.map(()=>'?').join(',')
  const [res] = await getPool().query(`DELETE FROM comments WHERE id=? AND postId IN (${placeholders})`, [commentId, ...candidates]);
  return res.affectedRows > 0;
}

async function countPosts() {
  const [rows] = await getPool().query('SELECT COUNT(*) as c FROM posts');
  return rows[0].c;
}

// --- Resources ---
const RESOURCE_CATEGORIES = ['powerpoints', 'lesson plans', 'teaching tips', 'worksheets', 'videos', 'other'];

function normalizeCategory(cat) {
  if (!cat) return 'other';
  const v = cat.toString().trim().toLowerCase();
  return RESOURCE_CATEGORIES.includes(v) ? v : 'other';
}

async function createResource({ id, branchId, title, category, description, fileUrl, fileName, fileType }) {
  const cat = normalizeCategory(category);
  await getPool().query(
    'INSERT INTO resources (id, branchId, title, category, description, fileUrl, fileName, fileType) VALUES (?,?,?,?,?,?,?,?)',
    [id, branchId, title, cat, description || null, fileUrl || null, fileName || null, fileType || null]
  );
  return getResourceById(id);
}

async function getResourceById(id) {
  const [rows] = await getPool().query(
    `SELECT r.*, b.name as branchName FROM resources r LEFT JOIN branches b ON b.id=r.branchId WHERE r.id=? LIMIT 1`,
    [id]
  );
  if (rows.length === 0) return null;
  const r = rows[0];
  return {
    id: r.id,
    branchId: r.branchId,
    branchName: r.branchName || r.branchId,
    title: r.title,
    category: r.category,
    description: r.description || '',
    fileUrl: r.fileUrl || '',
    fileName: r.fileName || '',
    fileType: r.fileType || '',
    createdAt: toISOStringOrNull(r.createdAt),
    updatedAt: toISOStringOrNull(r.updatedAt),
  };
}

async function getBranchResources(branchId, limit = 100, offset = 0) {
  limit = Math.max(0, parseInt(limit, 10) || 0);
  offset = Math.max(0, parseInt(offset, 10) || 0);
  const [rows] = await getPool().query(
    `SELECT r.*, b.name as branchName FROM resources r LEFT JOIN branches b ON b.id=r.branchId WHERE r.branchId=? ORDER BY r.createdAt DESC LIMIT ${limit} OFFSET ${offset}`,
    [branchId]
  );
  return rows.map(r => ({
    id: r.id,
    branchId: r.branchId,
    branchName: r.branchName || r.branchId,
    title: r.title,
    category: r.category,
    description: r.description || '',
    fileUrl: r.fileUrl || '',
    fileName: r.fileName || '',
    fileType: r.fileType || '',
    createdAt: toISOStringOrNull(r.createdAt),
    updatedAt: toISOStringOrNull(r.updatedAt),
  }));
}

async function getAllResources({ q, category, branchId, limit = 100, offset = 0 } = {}) {
  limit = Math.max(0, parseInt(limit, 10) || 0);
  offset = Math.max(0, parseInt(offset, 10) || 0);
  const where = [];
  const vals = [];
  if (category && category !== 'all') {
    where.push('r.category = ?');
    vals.push(normalizeCategory(category));
  }
  if (branchId) {
    where.push('r.branchId = ?');
    vals.push(branchId);
  }
  if (q && q.trim()) {
    const like = `%${q.trim()}%`;
    where.push('(r.title LIKE ? OR r.description LIKE ? OR r.fileName LIKE ?)');
    vals.push(like, like, like);
  }
  const whereSql = where.length ? 'WHERE ' + where.join(' AND ') : '';
  const [rows] = await getPool().query(
    `SELECT r.*, b.name as branchName FROM resources r LEFT JOIN branches b ON b.id=r.branchId ${whereSql} ORDER BY r.createdAt DESC LIMIT ${limit} OFFSET ${offset}`,
    vals
  );
  return rows.map(r => ({
    id: r.id,
    branchId: r.branchId,
    branchName: r.branchName || r.branchId,
    title: r.title,
    category: r.category,
    description: r.description || '',
    fileUrl: r.fileUrl || '',
    fileName: r.fileName || '',
    fileType: r.fileType || '',
    createdAt: toISOStringOrNull(r.createdAt),
    updatedAt: toISOStringOrNull(r.updatedAt),
  }));
}

async function updateResource(branchId, resourceId, { title, category, description, fileUrl, fileName, fileType }) {
  const fields = [];
  const vals = [];
  if (title !== undefined) { fields.push('title=?'); vals.push(title); }
  if (category !== undefined) { fields.push('category=?'); vals.push(normalizeCategory(category)); }
  if (description !== undefined) { fields.push('description=?'); vals.push(description); }
  if (fileUrl !== undefined) { fields.push('fileUrl=?'); vals.push(fileUrl); }
  if (fileName !== undefined) { fields.push('fileName=?'); vals.push(fileName); }
  if (fileType !== undefined) { fields.push('fileType=?'); vals.push(fileType); }
  if (fields.length === 0) return null;
  vals.push(resourceId, branchId);
  const [res] = await getPool().query(`UPDATE resources SET ${fields.join(', ')} WHERE id=? AND branchId=?`, vals);
  if (res.affectedRows === 0) return null;
  return getResourceById(resourceId);
}

async function deleteResource(branchId, resourceId) {
  const [res] = await getPool().query('DELETE FROM resources WHERE id=? AND branchId=?', [resourceId, branchId]);
  return res.affectedRows > 0;
}

// --- Hour Compiler run logs (for future review) ---
async function logScrapeRun({ branchUrl, status, reason, elapsedSeconds, startDate, endDate, activityCount, recordCount }) {
  try {
    await getPool().query(
      'INSERT INTO scrape_logs (branchUrl, status, reason, elapsedSeconds, startDate, endDate, activityCount, recordCount) VALUES (?,?,?,?,?,?,?,?)',
      [
        String(branchUrl || '').slice(0, 1000),
        status === 'success' ? 'success' : 'failure',
        reason ? String(reason).slice(0, 2000) : null,
        elapsedSeconds != null ? Math.max(0, Math.round(Number(elapsedSeconds) * 10) / 10) : null,
        startDate || null,
        endDate || null,
        Math.max(0, parseInt(activityCount, 10) || 0),
        Math.max(0, parseInt(recordCount, 10) || 0),
      ]
    );
  } catch (e) {
    // logging must never break a scrape response
    console.error('[scrape-log] failed to write scrape_logs:', e.message);
  }
}

async function getScrapeLogs(limit = 100, offset = 0) {
  limit = Math.min(Math.max(0, parseInt(limit, 10) || 0), 500);
  offset = Math.max(0, parseInt(offset, 10) || 0);
  const [rows] = await getPool().query(
    `SELECT id, branchUrl, status, reason, elapsedSeconds, startDate, endDate, activityCount, recordCount, createdAt
     FROM scrape_logs ORDER BY id DESC LIMIT ${limit} OFFSET ${offset}`
  );
  return rows.map(r => ({
    id: r.id,
    branchUrl: r.branchUrl,
    status: r.status,
    reason: r.reason || '',
    elapsedSeconds: r.elapsedSeconds != null ? Number(r.elapsedSeconds) : null,
    startDate: r.startDate || '',
    endDate: r.endDate || '',
    activityCount: r.activityCount || 0,
    recordCount: r.recordCount || 0,
    createdAt: toISOStringOrNull(r.createdAt),
  }));
}

// --- Site analytics (pageviews, logins, password changes) ---
const ANALYTICS_EVENT_TYPES = ['pageview', 'branch_login', 'branch_password_change', 'admin_login'];

async function logAnalyticsEvent({ eventType, branchId, path, meta }) {
  try {
    if (!ANALYTICS_EVENT_TYPES.includes(eventType)) return;
    await getPool().query(
      'INSERT INTO analytics_events (eventType, branchId, path, meta) VALUES (?,?,?,?)',
      [
        eventType,
        branchId ? String(branchId).slice(0, 64) : null,
        path ? String(path).slice(0, 500) : null,
        meta ? JSON.stringify(meta).slice(0, 2000) : null,
      ]
    );
  } catch (e) {
    // analytics must never break a user-facing response
    console.error('[analytics] failed to write event:', e.message);
  }
}

// Branch ids are encoded in the site path, e.g. /branch/lake-washington-wa/posts
const BRANCH_ID_FROM_PATH = "SUBSTRING_INDEX(SUBSTRING_INDEX(e.path, '/branch/', -1), '/', 1)";

function fmtDateOnly(d) {
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  return `${y}-${m}-${day}`;
}

// Accepts { from, to } (YYYY-MM-DD) or { days } and returns a validated inclusive range.
function normalizeAnalyticsRange(opts = {}) {
  const o = opts && typeof opts === 'object' ? opts : { days: opts };
  const isDate = (s) => /^\d{4}-\d{2}-\d{2}$/.test(String(s || '')) && !isNaN(new Date(`${s}T00:00:00`).getTime());
  const today = new Date();
  const days = Math.min(Math.max(1, parseInt(o.days, 10) || 30), 366);
  let to = isDate(o.to) ? String(o.to) : fmtDateOnly(today);
  let from = isDate(o.from) ? String(o.from) : fmtDateOnly(new Date(today.getTime() - (days - 1) * 86400000));
  if (from > to) { const t = from; from = to; to = t; }
  const fromD = new Date(`${from}T00:00:00`);
  const toD = new Date(`${to}T00:00:00`);
  if (Math.floor((toD - fromD) / 86400000) > 365) {
    from = fmtDateOnly(new Date(toD.getTime() - 365 * 86400000));
  }
  return { from, to };
}

async function getDailyCountsInRange(eventType, from, to) {
  const [rows] = await getPool().query(
    `SELECT DATE(createdAt) AS day, COUNT(*) AS count FROM analytics_events
     WHERE eventType = ? AND createdAt >= ? AND createdAt < DATE_ADD(?, INTERVAL 1 DAY)
     GROUP BY DATE(createdAt) ORDER BY day ASC`,
    [eventType, from, to]
  );
  return rows.map(r => ({
    day: r.day instanceof Date ? r.day.toISOString().slice(0, 10) : String(r.day).slice(0, 10),
    count: Number(r.count),
  }));
}

// Per-day pageviews broken down by branch (derived from path when the visitor is anonymous).
async function getDailyBranchPageviews(from, to) {
  const [rows] = await getPool().query(
    `SELECT DATE(e.createdAt) AS day,
            COALESCE(e.branchId, ${BRANCH_ID_FROM_PATH}) AS branchId,
            b.name AS branchName,
            COUNT(*) AS count
     FROM analytics_events e
     INNER JOIN branches b ON b.id = COALESCE(e.branchId, ${BRANCH_ID_FROM_PATH})
     WHERE e.eventType = 'pageview' AND e.path LIKE '/branch/%'
       AND e.createdAt >= ? AND e.createdAt < DATE_ADD(?, INTERVAL 1 DAY)
     GROUP BY DATE(e.createdAt), COALESCE(e.branchId, ${BRANCH_ID_FROM_PATH}), b.name
     ORDER BY day ASC, count DESC`,
    [from, to]
  );
  return rows
    .filter(r => r.branchId && r.branchName)
    .map(r => ({
      day: r.day instanceof Date ? r.day.toISOString().slice(0, 10) : String(r.day).slice(0, 10),
      branchId: r.branchId,
      branchName: r.branchName,
      count: Number(r.count),
    }));
}

// Branch page visits in range: pageviews, last visit and the site URL for each branch.
async function getBranchVisits(from, to, limit = 50) {
  limit = Math.min(Math.max(1, parseInt(limit, 10) || 50), 200);
  const [rows] = await getPool().query(
    `SELECT COALESCE(e.branchId, ${BRANCH_ID_FROM_PATH}) AS branchId,
            b.name AS branchName,
            COUNT(*) AS pageviews,
            MAX(e.createdAt) AS lastVisit
     FROM analytics_events e
     LEFT JOIN branches b ON b.id = COALESCE(e.branchId, ${BRANCH_ID_FROM_PATH})
     WHERE e.eventType = 'pageview' AND e.path LIKE '/branch/%'
       AND e.createdAt >= ? AND e.createdAt < DATE_ADD(?, INTERVAL 1 DAY)
     GROUP BY COALESCE(e.branchId, ${BRANCH_ID_FROM_PATH}), b.name
     ORDER BY pageviews DESC
     LIMIT ${limit}`,
    [from, to]
  );
  return rows
    .filter(r => r.branchId)
    .map(r => ({
      branchId: r.branchId,
      branchName: r.branchName || r.branchId,
      branchUrl: `/branch/${r.branchId}`,
      pageviews: Number(r.pageviews),
      lastVisit: toISOStringOrNull(r.lastVisit),
    }));
}

async function getTopPagesInRange(from, to, limit = 10) {
  limit = Math.min(Math.max(1, parseInt(limit, 10) || 10), 50);
  const [rows] = await getPool().query(
    `SELECT path, COUNT(*) AS count FROM analytics_events
     WHERE eventType = 'pageview' AND createdAt >= ? AND createdAt < DATE_ADD(?, INTERVAL 1 DAY)
     GROUP BY path ORDER BY count DESC LIMIT ${limit}`,
    [from, to]
  );
  return rows.map(r => ({ path: r.path || '(unknown)', count: Number(r.count) }));
}

async function getAnalyticsSummary(opts = {}) {
  const { from, to } = normalizeAnalyticsRange(opts);
  const [dailyPageviews, dailyPasswordChanges, dailyAdminLogins, dailyBranchPageviews, branchVisits, topPages] = await Promise.all([
    getDailyCountsInRange('pageview', from, to),
    getDailyCountsInRange('branch_password_change', from, to),
    getDailyCountsInRange('admin_login', from, to),
    getDailyBranchPageviews(from, to),
    getBranchVisits(from, to),
    getTopPagesInRange(from, to),
  ]);
  return { from, to, dailyPageviews, dailyPasswordChanges, dailyAdminLogins, dailyBranchPageviews, branchVisits, topPages };
}

// --- Issue reports (submitted from the Hour Compiler "Report Issue" form) ---
async function createIssueReport({ email, branchUrl, issue, page, branchId }) {
  const [res] = await getPool().query(
    'INSERT INTO issue_reports (email, branchUrl, issue, page, branchId) VALUES (?,?,?,?,?)',
    [
      String(email || '').slice(0, 255),
      String(branchUrl || '').slice(0, 1000),
      String(issue || '').slice(0, 5000),
      page ? String(page).slice(0, 500) : null,
      branchId ? String(branchId).slice(0, 64) : null,
    ]
  );
  return { id: res.insertId };
}

async function getIssueReports(limit = 100, offset = 0) {
  limit = Math.min(Math.max(0, parseInt(limit, 10) || 0), 500);
  offset = Math.max(0, parseInt(offset, 10) || 0);
  const [rows] = await getPool().query(
    `SELECT id, email, branchUrl, issue, page, branchId, createdAt
     FROM issue_reports ORDER BY id DESC LIMIT ${limit} OFFSET ${offset}`
  );
  return rows.map(r => ({
    id: r.id,
    email: r.email || '',
    branchUrl: r.branchUrl,
    issue: r.issue,
    page: r.page || '',
    branchId: r.branchId || null,
    createdAt: toISOStringOrNull(r.createdAt),
  }));
}

// --- Contact messages (submitted from the public "Contact us" page) ---
async function createContactMessage({ email, branchUrl, notes, branchId }) {
  const [res] = await getPool().query(
    'INSERT INTO contact_messages (email, branchUrl, notes, branchId) VALUES (?,?,?,?)',
    [
      String(email || '').trim().slice(0, 255),
      String(branchUrl || '').trim().slice(0, 1000),
      String(notes || '').trim().slice(0, 5000),
      branchId ? String(branchId).slice(0, 64) : null,
    ]
  );
  return { id: res.insertId };
}

async function getContactMessages(limit = 50, offset = 0) {
  limit = Math.min(Math.max(0, parseInt(limit, 10) || 0), 200);
  offset = Math.max(0, parseInt(offset, 10) || 0);
  const [rows] = await getPool().query(
    `SELECT id, email, branchUrl, notes, branchId, createdAt
     FROM contact_messages ORDER BY id DESC LIMIT ${limit} OFFSET ${offset}`
  );
  return rows.map(r => ({
    id: r.id,
    email: r.email,
    branchUrl: r.branchUrl || '',
    notes: r.notes,
    branchId: r.branchId || null,
    createdAt: toISOStringOrNull(r.createdAt),
  }));
}

// --- Hour Compiler feedback / likes (thumbs-up button) ---
async function createCompilerFeedback({ hoursSaved, review, branchUrl, page }) {
  const hours = hoursSaved !== null && hoursSaved !== undefined && Number.isFinite(Number(hoursSaved))
    ? Math.max(0, Math.round(Number(hoursSaved) * 100) / 100)
    : null;
  const [res] = await getPool().query(
    'INSERT INTO compiler_feedback (hoursSaved, review, branchUrl, page) VALUES (?,?,?,?)',
    [
      hours,
      review ? String(review).trim().slice(0, 5000) : null,
      branchUrl ? String(branchUrl).trim().slice(0, 1000) : null,
      page ? String(page).slice(0, 500) : null,
    ]
  );
  return { id: res.insertId };
}

async function getCompilerFeedbackStats() {
  const [rows] = await getPool().query(
    'SELECT COUNT(*) AS likes, COALESCE(SUM(hoursSaved), 0) AS hoursSaved FROM compiler_feedback'
  );
  const r = rows[0] || {};
  return {
    likes: Number(r.likes) || 0,
    hoursSaved: Math.round((Number(r.hoursSaved) || 0) * 100) / 100,
  };
}

async function getCompilerFeedback(limit = 100, offset = 0) {
  limit = Math.min(Math.max(0, parseInt(limit, 10) || 0), 500);
  offset = Math.max(0, parseInt(offset, 10) || 0);
  const [rows] = await getPool().query(
    `SELECT id, hoursSaved, review, branchUrl, page, createdAt
     FROM compiler_feedback ORDER BY id DESC LIMIT ${limit} OFFSET ${offset}`
  );
  return rows.map(r => ({
    id: r.id,
    hoursSaved: r.hoursSaved != null ? Number(r.hoursSaved) : null,
    review: r.review || '',
    branchUrl: r.branchUrl || '',
    page: r.page || '',
    createdAt: toISOStringOrNull(r.createdAt),
  }));
}

// --- Daily submission limits (per IP and per branch) ---
async function consumeSubmissionLimits(scopes, day, limit) {
  const conn = await getPool().getConnection();
  try {
    await conn.beginTransaction();
    for (const s of scopes) {
      await conn.query(
        'INSERT INTO submission_limits (scope, value, day, hits) VALUES (?,?,?,1) ON DUPLICATE KEY UPDATE hits = hits + 1',
        [s.scope, s.value, day]
      );
    }
    const rows = [];
    for (const s of scopes) {
      const [found] = await conn.query(
        'SELECT hits FROM submission_limits WHERE scope=? AND value=? AND day=?',
        [s.scope, s.value, day]
      );
      rows.push({ ...s, count: found[0] ? Number(found[0].hits) : 0 });
    }
    const blocked = rows.find(r => r.count > limit);
    if (blocked) {
      await conn.rollback();
      return { allowed: false, blockedScope: blocked.scope };
    }
    await conn.commit();
    return { allowed: true };
  } catch (e) {
    try { await conn.rollback(); } catch { /* ignore */ }
    throw e;
  } finally {
    conn.release();
  }
}

// --- General usage/error logs (site + Hour Compiler) ---
function safeJsonParse(s) {
  try { return JSON.parse(s); } catch { return s; }
}

async function logEvent({
  level = 'info', category = 'general', message = '', meta = null,
  branchId = null, method = null, path = null, status = null, durationMs = null,
} = {}) {
  try {
    const lvl = ['info', 'warn', 'error'].includes(level) ? level : 'info';
    await getPool().query(
      'INSERT INTO app_logs (level, category, message, meta, branchId, method, path, status, durationMs) VALUES (?,?,?,?,?,?,?,?,?)',
      [
        lvl,
        String(category || 'general').slice(0, 64),
        message ? String(message).slice(0, 1000) : null,
        meta ? JSON.stringify(meta).slice(0, 4000) : null,
        branchId ? String(branchId).slice(0, 64) : null,
        method ? String(method).slice(0, 10) : null,
        path ? String(path).slice(0, 500) : null,
        status != null && Number.isFinite(Number(status)) ? Number(status) : null,
        durationMs != null && Number.isFinite(Number(durationMs)) ? Math.round(Number(durationMs)) : null,
      ]
    );
  } catch (e) {
    // logging must never break a user-facing response
    console.error('[app-log] failed to write app_logs:', e.message);
  }
}

async function getAppLogs({ level, category, q, limit = 100, offset = 0 } = {}) {
  limit = Math.min(Math.max(0, parseInt(limit, 10) || 0), 500);
  offset = Math.max(0, parseInt(offset, 10) || 0);
  const where = [];
  const vals = [];
  if (level && level !== 'all') { where.push('level = ?'); vals.push(level); }
  if (category && category !== 'all') { where.push('category = ?'); vals.push(category); }
  if (q && String(q).trim()) {
    const like = `%${String(q).trim()}%`;
    where.push('(message LIKE ? OR path LIKE ? OR meta LIKE ?)');
    vals.push(like, like, like);
  }
  const whereSql = where.length ? 'WHERE ' + where.join(' AND ') : '';
  const [rows] = await getPool().query(
    `SELECT id, level, category, message, meta, branchId, method, path, status, durationMs, createdAt
     FROM app_logs ${whereSql} ORDER BY id DESC LIMIT ${limit} OFFSET ${offset}`,
    vals
  );
  return rows.map(r => ({
    id: r.id,
    level: r.level,
    category: r.category,
    message: r.message || '',
    meta: r.meta ? (typeof r.meta === 'string' ? safeJsonParse(r.meta) : r.meta) : null,
    branchId: r.branchId || null,
    method: r.method || null,
    path: r.path || null,
    status: r.status != null ? Number(r.status) : null,
    durationMs: r.durationMs != null ? Number(r.durationMs) : null,
    createdAt: toISOStringOrNull(r.createdAt),
  }));
}

module.exports = {
  getPool,
  initDb,
  seed,
  getBranches,
  getBranchById,
  getBranchByUsername,
  getBranchByEmail,
  createBranch,
  updateBranchHome,
  setBranchFeatured,
  getBranchPosts,
  getAllPosts,
  getPostById,
  getPostComments,
  createComment,
  deleteComment,
  createPost,
  updatePost,
  deletePost,
  countPosts,
  updateBranchEmailAndPassword,
  createPasswordReset,
  getValidReset,
  verifyResetCode,
  consumeReset,
  RESOURCE_CATEGORIES,
  normalizeCategory,
  createResource,
  getResourceById,
  getBranchResources,
  getAllResources,
  updateResource,
  deleteResource,
  logScrapeRun,
  getScrapeLogs,
  ANALYTICS_EVENT_TYPES,
  logAnalyticsEvent,
  getAnalyticsSummary,
  createIssueReport,
  getIssueReports,
  createContactMessage,
  getContactMessages,
  createCompilerFeedback,
  getCompilerFeedbackStats,
  getCompilerFeedback,
  consumeSubmissionLimits,
  logEvent,
  getAppLogs,
  parseVolunteersNeeded,
  parseVolunteerStatus,
};
