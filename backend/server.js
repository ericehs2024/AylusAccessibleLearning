const path = require('path');
const fs = require('fs');
// Load base .env first, then override with .env.local if present (so SMTP from .env is retained locally unless overridden)
require('dotenv').config();
const localEnv = path.join(__dirname, '.env.local');
if (fs.existsSync(localEnv)) {
  require('dotenv').config({ path: localEnv, override: true });
}
const express = require('express');
const cors = require('cors');
const bcrypt = require('bcryptjs');
const jwt = require('jsonwebtoken');
const multer = require('multer');
const db = require('./db');
const { registerScraperRoutes } = require('./scraper');

const app = express();
const PORT = process.env.PORT || 4000;
const JWT_SECRET = process.env.JWT_SECRET || 'aylus-dev-secret-please-change';
const ADMIN_USERNAME = process.env.ADMIN_USERNAME || 'admin';
const ADMIN_PASSWORD = process.env.ADMIN_PASSWORD || 'superadmin123';

app.set('trust proxy', true);
app.use(cors());
app.use(express.json({ limit: '10mb' }));

// --- usage/error logging: record every API request (skip noisy beacon/health) ---
app.use((req, res, next) => {
  const startedAt = Date.now();
  const skipLog = () => !req.path.startsWith('/api')
    || req.path === '/api/analytics/track'
    || req.path === '/api/health'
    || req.path === '/api/admin/logs';
  const branchIdFromToken = () => {
    const header = req.headers.authorization;
    if (!header) return null;
    try { return jwt.verify(header.split(' ')[1], JWT_SECRET).branchId || null; } catch { return null; }
  };
  let finished = false;
  res.on('finish', () => {
    finished = true;
    try {
      if (skipLog()) return;
      const status = res.statusCode;
      // 4xx (client/validation errors) and 5xx (server/Gemini errors) are logged as errors
      const level = status >= 400 ? 'error' : 'info';
      const queryKeys = req.query ? Object.keys(req.query) : [];
      db.logEvent({
        level,
        category: 'http',
        message: `${req.method} ${req.path} ${status}`,
        branchId: branchIdFromToken(),
        method: req.method,
        path: req.path,
        status,
        durationMs: Date.now() - startedAt,
        meta: queryKeys.length ? { query: req.query } : null,
      });
    } catch { /* logging must never affect the request */ }
  });
  // Client disconnected or timed out before a response was sent (e.g. the 5-minute scrape limit)
  res.on('close', () => {
    if (finished || res.writableEnded) return;
    try {
      if (skipLog()) return;
      const queryKeys = req.query ? Object.keys(req.query) : [];
      db.logEvent({
        level: 'error',
        category: 'http',
        message: `${req.method} ${req.path} closed before response (timeout/abort)`,
        branchId: branchIdFromToken(),
        method: req.method,
        path: req.path,
        status: 499,
        durationMs: Date.now() - startedAt,
        meta: queryKeys.length ? { query: req.query } : null,
      });
    } catch { /* logging must never affect the request */ }
  });
  next();
});

// static for uploads — UPLOADS_PATH (prod: persistent dir outside app root), fallback to backend/uploads
function resolveUploadDir() {
  const raw = (process.env.UPLOADS_PATH || '').trim();
  if (!raw) return path.join(__dirname, 'uploads');
  if (path.isAbsolute(raw)) return raw;
  return path.join(__dirname, raw);
}
const uploadDir = resolveUploadDir();
if (!fs.existsSync(uploadDir)) fs.mkdirSync(uploadDir, { recursive: true });
console.log(`[uploads] dir: ${uploadDir}`);
app.use('/uploads', express.static(uploadDir));

const storage = multer.diskStorage({
  destination: (req, file, cb) => cb(null, uploadDir),
  filename: (req, file, cb) => {
    const ext = path.extname(file.originalname);
    const name = Date.now() + '-' + Math.round(Math.random()*1e9) + ext;
    cb(null, name);
  }
});
const upload = multer({ storage, limits: { fileSize: 10*1024*1024 } });

// --- resource upload: limit to common documents + videos ---
const ALLOWED_RESOURCE_EXTS = ['.pdf','.doc','.docx','.ppt','.pptx','.xls','.xlsx','.txt','.csv','.rtf','.odt','.ods','.odp','.mp4','.mov','.avi','.webm','.mkv'];
const ALLOWED_RESOURCE_MIMES = new Set([
  'application/pdf',
  'application/msword',
  'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  'application/vnd.ms-powerpoint',
  'application/vnd.openxmlformats-officedocument.presentationml.presentation',
  'application/vnd.ms-excel',
  'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  'text/plain','text/csv','application/csv','text/rtf','application/rtf',
  'application/vnd.oasis.opendocument.text',
  'application/vnd.oasis.opendocument.spreadsheet',
  'application/vnd.oasis.opendocument.presentation',
  'video/mp4','video/quicktime','video/x-msvideo','video/webm','video/x-matroska',
]);
function isAllowedResourceFile(file){
  const ext = path.extname(file.originalname).toLowerCase();
  if(ALLOWED_RESOURCE_EXTS.includes(ext)) return true;
  // also allow by MIME for files without extension mismatch (e.g. browser reports correctly)
  if(ALLOWED_RESOURCE_MIMES.has(file.mimetype.toLowerCase())) return true;
  // text/* with allowed ext fallback already covers txt/csv
  return false;
}
const resourceUpload = multer({
  storage,
  limits: { fileSize: 10*1024*1024 },
  fileFilter: (req, file, cb) => {
    if(isAllowedResourceFile(file)) return cb(null, true);
    req.fileValidationError = `Invalid file type. Allowed documents: ${ALLOWED_RESOURCE_EXTS.join(', ')}`;
    return cb(null, false);
  }
});

// --- auth middleware ---
function auth(req, res, next) {
  const header = req.headers.authorization;
  if (!header) return res.status(401).json({ error: 'Missing token' });
  const token = header.split(' ')[1];
  try {
    const payload = jwt.verify(token, JWT_SECRET);
    req.user = payload;
    next();
  } catch (e) {
    return res.status(401).json({ error: 'Invalid token' });
  }
}

function optionalBranchAuth(req, res, next) {
  const header = req.headers.authorization;
  if (header) {
    try {
      const payload = jwt.verify(header.split(' ')[1], JWT_SECRET);
      if (payload.branchId) req.user = payload;
    } catch (e) { /* invalid/expired token: treat as anonymous */ }
  }
  next();
}

function requireBranchOwner(req, res, next) {
  const { id } = req.params;
  if (req.user.branchId !== id && req.user.role !== 'super' && req.user.role !== 'admin') {
    return res.status(403).json({ error: 'Forbidden: not owner of this branch' });
  }
  next();
}

function adminAuth(req, res, next) {
  const header = req.headers.authorization;
  if (!header) return res.status(401).json({ error: 'Missing token' });
  const token = header.split(' ')[1];
  try {
    const payload = jwt.verify(token, JWT_SECRET);
    if (payload.role !== 'admin') return res.status(403).json({ error: 'Forbidden: admin only' });
    req.admin = payload;
    next();
  } catch (e) {
    return res.status(401).json({ error: 'Invalid token' });
  }
}

// --- daily submission limits (per branch, per IP) ---
const DAILY_SUBMISSION_LIMIT = 3;
let branchIdsCache = { at: 0, ids: [] };

function utcDay() {
  return new Date().toISOString().slice(0, 10);
}

function clientIp(req) {
  const xff = req.headers['x-forwarded-for'];
  let ip = xff ? String(xff).split(',')[0].trim() : (req.ip || (req.socket && req.socket.remoteAddress) || '');
  if (ip.startsWith('::ffff:')) ip = ip.slice(7);
  return ip || 'unknown';
}

async function getKnownBranchIds() {
  const now = Date.now();
  if (branchIdsCache.ids.length && now - branchIdsCache.at < 5 * 60 * 1000) return branchIdsCache.ids;
  try {
    const branches = await db.getBranches();
    branchIdsCache = { at: now, ids: branches.map(b => String(b.id).toLowerCase()) };
  } catch (e) { /* keep previous cache */ }
  return branchIdsCache.ids;
}

async function resolveBranchFromUrl(url) {
  let pathname = String(url || '').toLowerCase();
  try { pathname = new URL(String(url)).pathname.toLowerCase(); } catch (e) { /* keep raw */ }
  const ids = await getKnownBranchIds();
  const segments = pathname.split('/').filter(Boolean);
  for (const seg of segments) {
    if (ids.includes(seg)) return seg;
  }
  const sorted = [...ids].sort((a, b) => b.length - a.length);
  for (const id of sorted) {
    if (id && pathname.includes(id)) return id;
  }
  return null;
}

async function enforceSubmissionLimit(req, res, branchId) {
  const scopes = [{ scope: 'ip', value: clientIp(req) }];
  if (branchId) scopes.push({ scope: 'branch', value: String(branchId) });
  const result = await db.consumeSubmissionLimits(scopes, utcDay(), DAILY_SUBMISSION_LIMIT);
  if (result.allowed) return true;
  const error = result.blockedScope === 'branch'
    ? `Daily limit reached for this branch (${DAILY_SUBMISSION_LIMIT} submissions per day). Please try again tomorrow.`
    : `Daily limit reached (${DAILY_SUBMISSION_LIMIT} submissions per day per IP). Please try again tomorrow.`;
  res.status(429).json({ error });
  return false;
}

// --- routes ---

// GET branches
app.get('/api/branches', async (req, res) => {
  try {
    const branches = await db.getBranches();
    res.json(branches);
  } catch (e) {
    console.error(e);
    res.status(500).json({ error: 'DB error' });
  }
});

// GET single branch
app.get('/api/branches/:id', async (req, res) => {
  try {
    const b = await db.getBranchById(req.params.id);
    if (!b) return res.status(404).json({ error: 'Branch not found' });
    const { passwordHash, ...safe } = b;
    res.json(safe);
  } catch (e) {
    console.error(e);
    res.status(500).json({ error: 'DB error' });
  }
});

// PUT home (auth)
app.put('/api/branches/:id/home', auth, requireBranchOwner, async (req, res) => {
  try {
    const { title, sections } = req.body;
    if (typeof title !== 'string') return res.status(400).json({ error: 'title required' });
    if (!Array.isArray(sections)) return res.status(400).json({ error: 'sections must be array' });
    const b = await db.getBranchById(req.params.id);
    if (!b) return res.status(404).json({ error: 'Branch not found' });
    const home = await db.updateBranchHome(req.params.id, title, sections);
    res.json(home);
  } catch (e) {
    console.error(e);
    res.status(500).json({ error: 'DB error' });
  }
});

// helper: password strength
function validatePassword(pw) {
  if (typeof pw !== 'string' || pw.length < 8) return 'Password must be at least 8 characters';
  const digits = (pw.match(/\d/g) || []).length;
  if (digits < 2) return 'Password must contain at least 2 digits';
  if (!/[A-Z]/.test(pw)) return 'Password must contain at least one uppercase letter';
  return null;
}

function isValidEmail(email) {
  return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email);
}

async function sendVerificationEmail(to, code) {
  const { SMTP_HOST, SMTP_PORT, SMTP_USER, SMTP_PASS, SMTP_FROM } = process.env;
  // If SMTP not configured, fall back to dev mode (console log + return code to client)
  if (!SMTP_HOST || !SMTP_USER || !SMTP_PASS) {
    console.log(`[DEV EMAIL] Verification code for ${to}: ${code} (expires 5 min) — SMTP not configured, using dev mode`);
    return { devMode: true };
  }
  try {
    const nodemailer = require('nodemailer');
    const port = Number(SMTP_PORT || 465);
    const transporter = nodemailer.createTransport({
      host: SMTP_HOST,
      port,
      secure: port === 465,
      auth: { user: SMTP_USER, pass: SMTP_PASS },
      tls: { rejectUnauthorized: false },
      connectionTimeout: 10000,
      greetingTimeout: 10000,
      socketTimeout: 15000,
    });
    // verify connection before sending for clearer error
    await transporter.verify().catch(e => {
      console.warn('[EMAIL] SMTP verify warning:', e.message);
    });
    const info = await transporter.sendMail({
      from: SMTP_FROM || SMTP_USER,
      to,
      subject: 'Aylus - Password Reset Verification Code',
      text: `Your verification code is: ${code}\nIt expires in 5 minutes. Do not share it.`,
      html: `<div style="font-family:Arial,sans-serif;line-height:1.6"><p>Your verification code is:</p><p><b style="font-size:22px;letter-spacing:4px;background:#f1f3f4;padding:8px 14px;border-radius:8px">${code}</b></p><p>It expires in <b>5 minutes</b>. Do not share it.</p><p style="color:#5f6368;font-size:12px">Aylus Accessible Learning</p></div>`,
    });
    console.log(`[EMAIL] Verification code sent to ${to} via ${SMTP_HOST} (messageId: ${info.messageId})`);
    return { devMode: false };
  } catch (e) {
    console.error(`[EMAIL] Failed to send verification code to ${to}:`, e.message);
    // Don't expose code to client when SMTP is configured — throw so caller returns 500 with clear error
    throw new Error(`Failed to send email via ${SMTP_HOST}: ${e.message}`);
  }
}

function escapeHtml(s) {
  return String(s == null ? '' : s)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

// Notify admins by email when an Hour Compiler issue report is submitted.
// Failures are logged but never block or fail the user's submission.
async function sendIssueReportEmail(report) {
  const { SMTP_HOST, SMTP_PORT, SMTP_USER, SMTP_PASS, SMTP_FROM } = process.env;
  const to = 'admin@handinhandwegrow.org';
  const bcc = 'cubeandroid12@gmail.com';
  if (!SMTP_HOST || !SMTP_USER || !SMTP_PASS) {
    console.warn(`[REPORT EMAIL] SMTP not configured; issue report #${report.id} not emailed`);
    db.logEvent({ level: 'warn', category: 'report', message: 'SMTP not configured; issue report email skipped', meta: { reportId: report.id } });
    return;
  }
  try {
    const nodemailer = require('nodemailer');
    const port = Number(SMTP_PORT || 465);
    const transporter = nodemailer.createTransport({
      host: SMTP_HOST,
      port,
      secure: port === 465,
      auth: { user: SMTP_USER, pass: SMTP_PASS },
      tls: { rejectUnauthorized: false },
      connectionTimeout: 10000,
      greetingTimeout: 10000,
      socketTimeout: 15000,
    });
    const submittedAt = report.createdAt || new Date().toISOString();
    const subject = `[Aylus] Hour Compiler issue report #${report.id}`;
    const text = [
      'A new issue was reported from the Hour Compiler.',
      '',
      `Report ID: ${report.id}`,
      `Submitted: ${submittedAt}`,
      `Email: ${report.email || '(not provided)'}`,
      `Branch URL: ${report.branchUrl}`,
      `Branch ID: ${report.branchId || '(anonymous)'}`,
      `Page: ${report.page || '(unknown)'}`,
      '',
      'Issue:',
      report.issue,
    ].join('\n');
    const html = `<div style="font-family:Arial,sans-serif;line-height:1.6">
      <p>A new issue was reported from the <b>Hour Compiler</b>.</p>
      <table style="border-collapse:collapse">
        <tr><td style="padding:2px 10px 2px 0;color:#555">Report ID</td><td>${escapeHtml(report.id)}</td></tr>
        <tr><td style="padding:2px 10px 2px 0;color:#555">Submitted</td><td>${escapeHtml(submittedAt)}</td></tr>
        <tr><td style="padding:2px 10px 2px 0;color:#555">Email</td><td>${escapeHtml(report.email || '(not provided)')}</td></tr>
        <tr><td style="padding:2px 10px 2px 0;color:#555">Branch URL</td><td>${escapeHtml(report.branchUrl)}</td></tr>
        <tr><td style="padding:2px 10px 2px 0;color:#555">Branch ID</td><td>${escapeHtml(report.branchId || '(anonymous)')}</td></tr>
        <tr><td style="padding:2px 10px 2px 0;color:#555">Page</td><td>${escapeHtml(report.page || '(unknown)')}</td></tr>
      </table>
      <p style="color:#555;margin-bottom:4px">Issue:</p>
      <pre style="white-space:pre-wrap;font-family:Arial,sans-serif;background:#f6f6f6;padding:10px;border:1px solid #ddd;border-radius:6px">${escapeHtml(report.issue)}</pre>
      <p style="color:#5f6368;font-size:12px">Aylus Accessible Learning</p>
    </div>`;
    const info = await transporter.sendMail({
      from: SMTP_FROM || SMTP_USER,
      to,
      bcc,
      replyTo: report.email || undefined,
      subject,
      text,
      html,
    });
    console.log(`[REPORT EMAIL] report #${report.id} sent to ${to} (bcc ${bcc}) messageId: ${info.messageId}`);
    db.logEvent({ level: 'info', category: 'report', message: 'Issue report email sent', meta: { reportId: report.id, to, bcc } });
  } catch (e) {
    console.error(`[REPORT EMAIL] failed to send report #${report.id}:`, e.message);
    db.logEvent({ level: 'error', category: 'report', message: 'Failed to send issue report email', meta: { reportId: report.id, error: e.message } });
  }
}

// Notify admins by email when someone submits the public "Contact us" form.
// Failures are logged but never block or fail the user's submission.
async function sendContactEmail(message) {
  const { SMTP_HOST, SMTP_PORT, SMTP_USER, SMTP_PASS, SMTP_FROM } = process.env;
  const to = 'admin@handinhandwegrow.org';
  const bcc = 'cubeandroid12@gmail.com';
  const subject = 'Contact accessible learning - aylus';
  if (!SMTP_HOST || !SMTP_USER || !SMTP_PASS) {
    console.warn(`[CONTACT EMAIL] SMTP not configured; contact message #${message.id} not emailed`);
    db.logEvent({ level: 'warn', category: 'contact', message: 'SMTP not configured; contact email skipped', meta: { contactId: message.id } });
    return;
  }
  try {
    const nodemailer = require('nodemailer');
    const port = Number(SMTP_PORT || 465);
    const transporter = nodemailer.createTransport({
      host: SMTP_HOST,
      port,
      secure: port === 465,
      auth: { user: SMTP_USER, pass: SMTP_PASS },
      tls: { rejectUnauthorized: false },
      connectionTimeout: 10000,
      greetingTimeout: 10000,
      socketTimeout: 15000,
    });
    const submittedAt = message.createdAt || new Date().toISOString();
    const text = [
      'A new message was submitted from the Contact us page.',
      '',
      `Message ID: ${message.id}`,
      `Submitted: ${submittedAt}`,
      `Email: ${message.email}`,
      `Branch URL: ${message.branchUrl || '(not provided)'}`,
      `Branch ID: ${message.branchId || '(anonymous)'}`,
      '',
      'Notes:',
      message.notes,
    ].join('\n');
    const html = `<div style="font-family:Arial,sans-serif;line-height:1.6">
      <p>A new message was submitted from the <b>Contact us</b> page.</p>
      <table style="border-collapse:collapse">
        <tr><td style="padding:2px 10px 2px 0;color:#555">Message ID</td><td>${escapeHtml(message.id)}</td></tr>
        <tr><td style="padding:2px 10px 2px 0;color:#555">Submitted</td><td>${escapeHtml(submittedAt)}</td></tr>
        <tr><td style="padding:2px 10px 2px 0;color:#555">Email</td><td>${escapeHtml(message.email)}</td></tr>
        <tr><td style="padding:2px 10px 2px 0;color:#555">Branch URL</td><td>${escapeHtml(message.branchUrl || '(not provided)')}</td></tr>
        <tr><td style="padding:2px 10px 2px 0;color:#555">Branch ID</td><td>${escapeHtml(message.branchId || '(anonymous)')}</td></tr>
      </table>
      <p style="color:#555;margin-bottom:4px">Notes:</p>
      <pre style="white-space:pre-wrap;font-family:Arial,sans-serif;background:#f6f6f6;padding:10px;border:1px solid #ddd;border-radius:6px">${escapeHtml(message.notes)}</pre>
      <p style="color:#5f6368;font-size:12px">Aylus Accessible Learning</p>
    </div>`;
    const info = await transporter.sendMail({
      from: SMTP_FROM || SMTP_USER,
      to,
      bcc,
      replyTo: message.email,
      subject,
      text,
      html,
    });
    console.log(`[CONTACT EMAIL] message #${message.id} sent to ${to} (bcc ${bcc}) messageId: ${info.messageId}`);
    db.logEvent({ level: 'info', category: 'contact', message: 'Contact email sent', meta: { contactId: message.id, to, bcc } });
  } catch (e) {
    console.error(`[CONTACT EMAIL] failed to send message #${message.id}:`, e.message);
    db.logEvent({ level: 'error', category: 'contact', message: 'Failed to send contact email', meta: { contactId: message.id, error: e.message } });
  }
}

// POST login (branch) - rejects admin username to prevent conflict
app.post('/api/auth/login', async (req, res) => {
  try {
    const { username, password } = req.body;
    if (!username || !password) return res.status(400).json({ error: 'username and password required' });
    // prevent admin username from being used as branch login
    if (username.trim() === ADMIN_USERNAME) {
      return res.status(401).json({ error: 'Invalid credentials. Admin accounts must use /admin login.' });
    }
    const branch = await db.getBranchByUsername(username);
    if (!branch) return res.status(401).json({ error: 'Invalid credentials' });
    const ok = await bcrypt.compare(password, branch.passwordHash);
    if (!ok) return res.status(401).json({ error: 'Invalid credentials' });
    const token = jwt.sign({ branchId: branch.id, username: branch.username }, JWT_SECRET, { expiresIn: '7d' });
    res.json({ token, branch: { id: branch.id, name: branch.name, username: branch.username } });
  } catch (e) {
    console.error(e);
    res.status(500).json({ error: 'DB error' });
  }
});

// POST request password change - step 1: enter email twice
app.post('/api/auth/request-password-reset', auth, async (req, res) => {
  try {
    const branchId = req.user.branchId;
    const { email, confirmEmail } = req.body;
    if (!email || !confirmEmail) return res.status(400).json({ error: 'Email and confirm email required' });
    if (email !== confirmEmail) return res.status(400).json({ error: 'Emails do not match' });
    if (!isValidEmail(email)) return res.status(400).json({ error: 'Invalid email format' });

    const code = Math.floor(100000 + Math.random() * 900000).toString(); // 6 digits
    const expiresAt = new Date(Date.now() + 5 * 60 * 1000); // 5 mins

    await db.createPasswordReset(branchId, email, code, expiresAt);
    const result = await sendVerificationEmail(email, code);

    res.json({
      ok: true,
      message: 'Verification code sent to email (expires in 5 minutes)',
      expiresAt: expiresAt.toISOString(),
      // in dev mode return code for testing
      ...(result.devMode ? { devCode: code, devMode: true } : {})
    });
  } catch (e) {
    console.error('[request-password-reset] error:', e);
    // surface SMTP errors to client for debugging (contains Failed to send email prefix)
    const isEmailError = e.message && e.message.includes('Failed to send email');
    res.status(500).json({ error: isEmailError ? e.message : 'Failed to send verification code' });
  }
});

// POST verify code - step 2: waiting for verification
app.post('/api/auth/verify-reset-code', auth, async (req, res) => {
  try {
    const branchId = req.user.branchId;
    const { code } = req.body;
    if (!code) return res.status(400).json({ error: 'Code required' });
    const reset = await db.verifyResetCode(branchId, code);
    if (!reset) return res.status(400).json({ error: 'Invalid or expired code' });
    res.json({ ok: true, message: 'Code verified, you can now set new password' });
  } catch (e) {
    console.error(e);
    res.status(500).json({ error: 'DB error' });
  }
});

// POST reset password - step 3: set new password (authenticated flow)
app.post('/api/auth/reset-password', auth, async (req, res) => {
  try {
    const branchId = req.user.branchId;
    const { code, newPassword } = req.body;
    if (!code || !newPassword) return res.status(400).json({ error: 'Code and newPassword required' });
    const pwError = validatePassword(newPassword);
    if (pwError) return res.status(400).json({ error: pwError });

    const reset = await db.consumeReset(branchId, code);
    if (!reset) return res.status(400).json({ error: 'Invalid, unverified or expired code. Please request a new code and verify first.' });

    const hash = await bcrypt.hash(newPassword, 10);
    await db.updateBranchEmailAndPassword(branchId, reset.email, hash);

    res.json({ ok: true, message: 'Password updated successfully' });
  } catch (e) {
    console.error(e);
    res.status(500).json({ error: 'DB error' });
  }
});

// POST change password — authenticated, requires old password (no email)
app.post('/api/auth/change-password', auth, async (req, res) => {
  try {
    const branchId = req.user.branchId;
    const { oldPassword, newPassword } = req.body;
    if (!oldPassword || !newPassword) return res.status(400).json({ error: 'oldPassword and newPassword required' });
    const pwError = validatePassword(newPassword);
    if (pwError) return res.status(400).json({ error: pwError });
    if (oldPassword === newPassword) return res.status(400).json({ error: 'New password must differ from old password' });
    const branch = await db.getBranchById(branchId);
    if (!branch) return res.status(404).json({ error: 'Branch not found' });
    const ok = await bcrypt.compare(oldPassword, branch.passwordHash);
    if (!ok) return res.status(401).json({ error: 'Current password incorrect' });
    const hash = await bcrypt.hash(newPassword, 10);
    await db.updateBranchEmailAndPassword(branchId, null, hash);
    res.json({ ok: true, message: 'Password changed successfully' });
  } catch (e) {
    console.error(e);
    res.status(500).json({ error: 'DB error' });
  }
});

// --- unauthenticated forgot/reset password flow (for Login -> Forgot password) ---
// POST /api/auth/forgot/request { username, email, confirmEmail } -> sends verification code to email
app.post('/api/auth/forgot/request', async (req, res) => {
  try {
    const { username, email, confirmEmail } = req.body;
    if (!username || !email || !confirmEmail) return res.status(400).json({ error: 'username, email and confirmEmail required' });
    if (email !== confirmEmail) return res.status(400).json({ error: 'Emails do not match' });
    if (!isValidEmail(email)) return res.status(400).json({ error: 'Invalid email format' });
    const branch = await db.getBranchByUsername(username.trim());
    if (!branch) return res.status(404).json({ error: 'Branch username not found' });
    const code = Math.floor(100000 + Math.random() * 900000).toString();
    const expiresAt = new Date(Date.now() + 5 * 60 * 1000);
    await db.createPasswordReset(branch.id, email, code, expiresAt);
    const result = await sendVerificationEmail(email, code);
    res.json({
      ok: true,
      message: 'Verification code sent to email (expires in 5 minutes)',
      expiresAt: expiresAt.toISOString(),
      ...(result.devMode ? { devCode: code, devMode: true } : {})
    });
  } catch (e) {
    console.error('[forgot/request] error:', e);
    const isEmailError = e.message && e.message.includes('Failed to send email');
    res.status(500).json({ error: isEmailError ? e.message : 'Failed to send verification code' });
  }
});

app.post('/api/auth/forgot/verify', async (req, res) => {
  try {
    const { username, code } = req.body;
    if (!username || !code) return res.status(400).json({ error: 'username and code required' });
    const branch = await db.getBranchByUsername(username.trim());
    if (!branch) return res.status(404).json({ error: 'Branch not found' });
    const reset = await db.verifyResetCode(branch.id, code);
    if (!reset) return res.status(400).json({ error: 'Invalid or expired code' });
    res.json({ ok: true, message: 'Code verified' });
  } catch (e) {
    console.error(e);
    res.status(500).json({ error: 'DB error' });
  }
});

app.post('/api/auth/forgot/reset', async (req, res) => {
  try {
    const { username, code, newPassword } = req.body;
    if (!username || !code || !newPassword) return res.status(400).json({ error: 'username, code and newPassword required' });
    const pwError = validatePassword(newPassword);
    if (pwError) return res.status(400).json({ error: pwError });
    const branch = await db.getBranchByUsername(username.trim());
    if (!branch) return res.status(404).json({ error: 'Branch not found' });
    const reset = await db.consumeReset(branch.id, code);
    if (!reset) return res.status(400).json({ error: 'Invalid, unverified or expired code' });
    const hash = await bcrypt.hash(newPassword, 10);
    await db.updateBranchEmailAndPassword(branch.id, reset.email, hash);
    res.json({ ok: true, message: 'Password reset successfully' });
  } catch (e) {
    console.error(e);
    res.status(500).json({ error: 'DB error' });
  }
});

// GET branch posts (paginated)
app.get('/api/branches/:id/posts', async (req, res) => {
  try {
    const limit = Math.min(parseInt(req.query.limit || '100', 10), 100);
    const offset = parseInt(req.query.offset || '0', 10);
    const posts = await db.getBranchPosts(req.params.id, limit, offset);
    res.json(posts);
  } catch (e) {
    console.error(e);
    res.status(500).json({ error: 'DB error' });
  }
});

// GET all posts (org home shared, paginated)
app.get('/api/posts', async (req, res) => {
  try {
    const limit = Math.min(parseInt(req.query.limit || '50', 10), 100);
    const offset = parseInt(req.query.offset || '0', 10);
    const posts = await db.getAllPosts(limit, offset);
    res.json(posts);
  } catch (e) {
    console.error(e);
    res.status(500).json({ error: 'DB error' });
  }
});

// GET single post by id (for post detail page)
app.get('/api/posts/:postId', async (req, res) => {
  try {
    const post = await db.getPostById(req.params.postId);
    if (!post) return res.status(404).json({ error: 'Post not found' });
    res.json(post);
  } catch (e) {
    console.error(e);
    res.status(500).json({ error: 'DB error' });
  }
});

// GET comments for a post
app.get('/api/posts/:postId/comments', async (req, res) => {
  try {
    const post = await db.getPostById(req.params.postId);
    if (!post) return res.status(404).json({ error: 'Post not found' });
    const comments = await db.getPostComments(req.params.postId);
    res.json(comments);
  } catch (e) {
    console.error(e);
    res.status(500).json({ error: 'DB error' });
  }
});

// POST comment to a post (open to all, no auth required)
app.post('/api/posts/:postId/comments', async (req, res) => {
  try {
    const { authorName, text } = req.body;
    if (!authorName || !authorName.trim()) return res.status(400).json({ error: 'Name required' });
    if (!text || !text.trim()) return res.status(400).json({ error: 'Comment text required' });
    if (text.length > 2000) return res.status(400).json({ error: 'Comment too long (max 2000 chars)' });
    const post = await db.getPostById(req.params.postId);
    if (!post) return res.status(404).json({ error: 'Post not found' });
    const comment = await db.createComment({
      id: 'cmt-' + Date.now() + '-' + Math.round(Math.random()*10000),
      postId: post.id, // use canonical id (handles post- prefix stripping for URL /branches/.../posts/178... )
      authorName: authorName.trim().slice(0,80),
      text: text.trim()
    });
    res.status(201).json(comment);
  } catch (e) {
    console.error(e);
    res.status(500).json({ error: 'DB error' });
  }
});

// DELETE comment - ONLY the branch admin who owns the post's branch can delete
app.delete('/api/posts/:postId/comments/:commentId', auth, async (req, res) => {
  try {
    const post = await db.getPostById(req.params.postId);
    if (!post) return res.status(404).json({ error: 'Post not found' });
    if (!req.user.branchId || req.user.branchId !== post.branchId) {
      return res.status(403).json({ error: 'Only the branch admin for this post can delete comments' });
    }
    const ok = await db.deleteComment(post.id, req.params.commentId);
    if (!ok) return res.status(404).json({ error: 'Comment not found' });
    res.json({ ok: true });
  } catch (e) {
    console.error(e);
    res.status(500).json({ error: 'DB error' });
  }
});

// POST create post (wireframe fields: requiredAges, location, signUpLink, volunteersNeeded, volunteerStatus, extraDescription, date)
app.post('/api/branches/:id/posts', auth, requireBranchOwner, async (req, res) => {
  try {
    const { title, sections, requiredAges, location, signUpLink, volunteersNeeded, volunteerStatus, extraDescription, date } = req.body;
    if (!title || !Array.isArray(sections)) return res.status(400).json({ error: 'title and sections required' });
    const newPost = await db.createPost({
      id: 'post-' + Date.now() + '-' + Math.round(Math.random()*1000),
      branchId: req.params.id,
      title,
      sections,
      requiredAges,
      location,
      signUpLink,
      volunteersNeeded,
      volunteerStatus,
      extraDescription,
      date
    });
    res.status(201).json(newPost);
  } catch (e) {
    console.error(e);
    res.status(500).json({ error: 'DB error' });
  }
});

// PUT update post
app.put('/api/branches/:id/posts/:postId', auth, requireBranchOwner, async (req, res) => {
  try {
    const { title, sections, requiredAges, location, signUpLink, volunteersNeeded, volunteerStatus, extraDescription, date } = req.body;
    const updated = await db.updatePost(req.params.id, req.params.postId, { title, sections, requiredAges, location, signUpLink, volunteersNeeded, volunteerStatus, extraDescription, date });
    if (!updated) return res.status(404).json({ error: 'Post not found' });
    res.json(updated);
  } catch (e) {
    console.error(e);
    res.status(500).json({ error: 'DB error' });
  }
});

// DELETE post
app.delete('/api/branches/:id/posts/:postId', auth, requireBranchOwner, async (req, res) => {
  try {
    const ok = await db.deletePost(req.params.id, req.params.postId);
    if (!ok) return res.status(404).json({ error: 'Post not found' });
    res.json({ ok: true });
  } catch (e) {
    console.error(e);
    res.status(500).json({ error: 'DB error' });
  }
});

// image upload
app.post('/api/upload', auth, upload.single('image'), (req, res) => {
  if (!req.file) return res.status(400).json({ error: 'No file' });
  const url = `/uploads/${req.file.filename}`;
  res.json({ url });
});

// resource file upload — limited to common documents (up to 20MB)
app.post('/api/upload/resource', auth, resourceUpload.single('file'), (req, res) => {
  if (req.fileValidationError) return res.status(400).json({ error: req.fileValidationError });
  if (!req.file) return res.status(400).json({ error: `No file or invalid file type. Allowed: ${ALLOWED_RESOURCE_EXTS.join(', ')}` });
  const url = `/uploads/${req.file.filename}`;
  res.json({ url, fileName: req.file.originalname, fileType: req.file.mimetype, size: req.file.size });
});

// --- resources (branch uploads, searchable with labels) ---
const RESOURCE_CATEGORIES = ['powerpoints', 'lesson plans', 'teaching tips', 'worksheets', 'videos', 'other'];

// helper: check if request has valid branch/admin JWT — for gating fileUrl so only logged-in branch accounts can download
function isRequestAuthed(req){
  const header = req.headers.authorization;
  if(!header) return false;
  const token = header.split(' ')[1];
  if(!token) return false;
  try { jwt.verify(token, JWT_SECRET); return true; } catch { return false; }
}
function stripResourceForGuest(r){
  if(!r) return r;
  const { fileUrl, fileName, fileType, description, ...rest } = r;
  // keep title/category/branchName visible, hide fileUrl + file details + description for guests
  return { ...rest, fileUrl: null, fileName: null, fileType: null, description: null };
}

app.get('/api/resources', async (req, res) => {
  try {
    const { q, category, branchId, limit, offset } = req.query;
    const list = await db.getAllResources({ q, category, branchId, limit: limit || 100, offset: offset || 0 });
    const authed = isRequestAuthed(req);
    res.json(authed ? list : list.map(stripResourceForGuest));
  } catch (e) {
    console.error(e);
    res.status(500).json({ error: 'DB error' });
  }
});

app.get('/api/resources/:id', async (req, res) => {
  try {
    const r = await db.getResourceById(req.params.id);
    if (!r) return res.status(404).json({ error: 'Resource not found' });
    const authed = isRequestAuthed(req);
    res.json(authed ? r : stripResourceForGuest(r));
  } catch (e) {
    console.error(e);
    res.status(500).json({ error: 'DB error' });
  }
});

app.get('/api/branches/:id/resources', async (req, res) => {
  try {
    const limit = Math.min(parseInt(req.query.limit || '100', 10), 100);
    const offset = parseInt(req.query.offset || '0', 10);
    const list = await db.getBranchResources(req.params.id, limit, offset);
    const authed = isRequestAuthed(req);
    res.json(authed ? list : list.map(stripResourceForGuest));
  } catch (e) {
    console.error(e);
    res.status(500).json({ error: 'DB error' });
  }
});

app.post('/api/branches/:id/resources', auth, requireBranchOwner, async (req, res) => {
  try {
    const { title, category, description, fileUrl, fileName, fileType } = req.body;
    if (!title || !title.trim()) return res.status(400).json({ error: 'Title required' });
    if (category && !RESOURCE_CATEGORIES.includes(category.toLowerCase())) {
      return res.status(400).json({ error: 'Invalid category. Allowed: ' + RESOURCE_CATEGORIES.join(', ') });
    }
    const r = await db.createResource({
      id: 'res-' + Date.now() + '-' + Math.round(Math.random()*10000),
      branchId: req.params.id,
      title: title.trim(),
      category: category || 'other',
      description: description || '',
      fileUrl: fileUrl || null,
      fileName: fileName || null,
      fileType: fileType || null,
    });
    res.status(201).json(r);
  } catch (e) {
    console.error(e);
    res.status(500).json({ error: 'DB error' });
  }
});

app.put('/api/branches/:id/resources/:resourceId', auth, requireBranchOwner, async (req, res) => {
  try {
    const { title, category, description, fileUrl, fileName, fileType } = req.body;
    if (category && !RESOURCE_CATEGORIES.includes(category.toLowerCase())) {
      return res.status(400).json({ error: 'Invalid category' });
    }
    const updated = await db.updateResource(req.params.id, req.params.resourceId, {
      title: title !== undefined ? title.trim() : undefined,
      category,
      description,
      fileUrl,
      fileName,
      fileType,
    });
    if (!updated) return res.status(404).json({ error: 'Resource not found' });
    res.json(updated);
  } catch (e) {
    console.error(e);
    res.status(500).json({ error: 'DB error' });
  }
});

app.delete('/api/branches/:id/resources/:resourceId', auth, requireBranchOwner, async (req, res) => {
  try {
    const ok = await db.deleteResource(req.params.id, req.params.resourceId);
    if (!ok) return res.status(404).json({ error: 'Resource not found' });
    res.json({ ok: true });
  } catch (e) {
    console.error(e);
    res.status(500).json({ error: 'DB error' });
  }
});

// --- admin (username + password from .env) ---
app.post('/api/admin/login', async (req, res) => {
  try {
    const { username, password } = req.body;
    if (!username || !password) return res.status(400).json({ error: 'Username and password required' });
    if (username.trim() !== ADMIN_USERNAME || password !== ADMIN_PASSWORD) {
      return res.status(401).json({ error: 'Invalid admin credentials' });
    }
    const token = jwt.sign({ role: 'admin', username: ADMIN_USERNAME }, JWT_SECRET, { expiresIn: '7d' });
    res.json({ token });
  } catch (e) {
    console.error(e);
    res.status(500).json({ error: 'Server error' });
  }
});

app.get('/api/admin/branches', adminAuth, async (req, res) => {
  try {
    const branches = await db.getBranches();
    // return full list for admin panel (without passwordHash)
    const detailed = await Promise.all(branches.map(b => db.getBranchById(b.id)));
    const safe = detailed.filter(Boolean).map(b => ({ id: b.id, name: b.name, username: b.username, email: b.email, featured: !!b.featured }));
    res.json(safe);
  } catch (e) {
    console.error(e);
    res.status(500).json({ error: 'DB error' });
  }
});

// Hour Compiler run logs for review (newest first, paginated)
app.get('/api/admin/scrape-logs', adminAuth, async (req, res) => {
  try {
    const logs = await db.getScrapeLogs(req.query.limit || 100, req.query.offset || 0);
    res.json(logs);
  } catch (e) {
    console.error(e);
    res.status(500).json({ error: 'DB error' });
  }
});

// --- site analytics (public beacon + admin summary) ---
// POST /api/analytics/track { eventType: pageview|branch_login|branch_password_change|admin_login, path?, branchId?, meta? }
app.post('/api/analytics/track', async (req, res) => {
  try {
    const { eventType, path, branchId, meta } = req.body || {};
    if (!db.ANALYTICS_EVENT_TYPES.includes(eventType)) {
      return res.status(400).json({ error: 'Invalid eventType' });
    }
    // prefer branchId from a valid branch JWT over client-supplied value
    let resolvedBranchId = branchId || null;
    const header = req.headers.authorization;
    if (header) {
      try {
        const payload = jwt.verify(header.split(' ')[1], JWT_SECRET);
        if (payload.branchId) resolvedBranchId = payload.branchId;
      } catch { /* anonymous or admin token — keep client value */ }
    }
    db.logAnalyticsEvent({ eventType, branchId: resolvedBranchId, path, meta });
    res.json({ ok: true });
  } catch (e) {
    console.error(e);
    res.status(500).json({ error: 'DB error' });
  }
});

// Aggregated stats for the admin dashboard: daily pageviews / password changes /
// admin logins, most active branches, most used pages
app.get('/api/admin/analytics', adminAuth, async (req, res) => {
  try {
    res.json(await db.getAnalyticsSummary({ from: req.query.from, to: req.query.to, days: req.query.days }));
  } catch (e) {
    console.error(e);
    res.status(500).json({ error: 'DB error' });
  }
});

// --- Hour Compiler feedback / likes (thumbs-up button, rate-limited 5/day per IP) ---
// GET /api/feedback/stats -> { likes, hoursSaved }
app.get('/api/feedback/stats', async (req, res) => {
  try {
    res.json(await db.getCompilerFeedbackStats());
  } catch (e) {
    console.error(e);
    res.status(500).json({ error: 'DB error' });
  }
});

// POST /api/feedback { hoursSaved?, review? } -> { ok, id, message }
const DAILY_FEEDBACK_LIMIT = 5;
app.post('/api/feedback', optionalBranchAuth, async (req, res) => {
  try {
    const { hoursSaved, review, branchUrl, page } = req.body || {};
    const rawHours = hoursSaved === undefined || hoursSaved === null ? '' : String(hoursSaved).trim();
    let hours = null;
    if (rawHours !== '') {
      hours = Number(rawHours);
      if (!Number.isFinite(hours) || hours < 0 || hours > 100000) {
        return res.status(400).json({ error: 'Please enter a valid number of hours saved.' });
      }
      hours = Math.round(hours * 100) / 100;
    }
    const cleanReview = String(review || '').trim().slice(0, 5000);
    const limit = await db.consumeSubmissionLimits(
      [{ scope: 'compiler_feedback_ip', value: clientIp(req) }],
      utcDay(),
      DAILY_FEEDBACK_LIMIT
    );
    if (!limit.allowed) {
      return res.status(429).json({ error: `Daily feedback limit reached (${DAILY_FEEDBACK_LIMIT} per day per IP). Please try again tomorrow.` });
    }
    const feedback = await db.createCompilerFeedback({
      hoursSaved: hours,
      review: cleanReview || null,
      branchUrl: branchUrl ? String(branchUrl).slice(0, 1000) : null,
      page: page ? String(page).slice(0, 500) : '/hour-compiler',
    });
    db.logEvent({
      level: 'info',
      category: 'feedback',
      message: 'Hour Compiler feedback submitted',
      branchId: (req.user && req.user.branchId) || null,
      meta: { feedbackId: feedback.id, hoursSaved: hours, hasReview: !!cleanReview },
    });
    res.status(201).json({ ok: true, id: feedback.id, message: 'Thank you for your feedback!' });
  } catch (e) {
    console.error(e);
    db.logEvent({ level: 'error', category: 'feedback', message: 'Failed to save Hour Compiler feedback', meta: { error: e.message } });
    res.status(500).json({ error: 'Failed to submit feedback. Please try again.' });
  }
});

// Feedback list for the admin panel (newest first)
app.get('/api/admin/feedback', adminAuth, async (req, res) => {
  try {
    res.json(await db.getCompilerFeedback(req.query.limit || 100, req.query.offset || 0));
  } catch (e) {
    console.error(e);
    res.status(500).json({ error: 'DB error' });
  }
});

// --- public issue reports (Hour Compiler "Report Issue" form, rate-limited) ---
// POST /api/reports { email, branchUrl, issue, page? } -> { ok, id, message }
app.post('/api/reports', optionalBranchAuth, async (req, res) => {
  try {
    const { email, branchUrl, issue, page } = req.body || {};
    const cleanEmail = String(email || '').trim().slice(0, 255);
    if (!cleanEmail) return res.status(400).json({ error: 'Email is required' });
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(cleanEmail)) return res.status(400).json({ error: 'Please enter a valid email address' });
    if (!branchUrl || !String(branchUrl).trim()) return res.status(400).json({ error: 'Branch URL is required' });
    if (!issue || !String(issue).trim()) return res.status(400).json({ error: 'Issue description is required' });
    const urlBranchId = await resolveBranchFromUrl(branchUrl);
    const resolvedBranchId = urlBranchId || (req.user && req.user.branchId) || null;
    if (!(await enforceSubmissionLimit(req, res, resolvedBranchId))) return;
    const cleanUrl = String(branchUrl).trim().slice(0, 1000);
    const cleanIssue = String(issue).trim().slice(0, 5000);
    const report = await db.createIssueReport({
      email: cleanEmail,
      branchUrl: cleanUrl,
      issue: cleanIssue,
      page: page ? String(page).slice(0, 500) : null,
      branchId: resolvedBranchId,
    });
    db.logEvent({
      level: 'info',
      category: 'report',
      message: 'Issue report submitted',
      branchId: resolvedBranchId,
      meta: { reportId: report.id, email: cleanEmail, branchUrl: cleanUrl },
    });
    // Fire-and-forget admin notification (never blocks the acknowledgement)
    sendIssueReportEmail({
      id: report.id,
      email: cleanEmail,
      branchUrl: cleanUrl,
      issue: cleanIssue,
      page: page ? String(page).slice(0, 500) : null,
      branchId: resolvedBranchId,
      createdAt: new Date().toISOString(),
    });
    res.status(201).json({ ok: true, id: report.id, message: 'Thanks! Your report was submitted.' });
  } catch (e) {
    console.error(e);
    db.logEvent({ level: 'error', category: 'report', message: 'Failed to save issue report', meta: { error: e.message } });
    res.status(500).json({ error: 'Failed to submit report. Please try again.' });
  }
});

// Issue reports for the admin panel (newest first)
app.get('/api/admin/reports', adminAuth, async (req, res) => {
  try {
    res.json(await db.getIssueReports(req.query.limit || 100, req.query.offset || 0));
  } catch (e) {
    console.error(e);
    res.status(500).json({ error: 'DB error' });
  }
});

// --- public contact form (Contact us page, rate-limited) ---
// POST /api/contact { email, branchUrl, notes } -> { ok, id, message }
app.post('/api/contact', optionalBranchAuth, async (req, res) => {
  try {
    const { email, branchUrl, notes } = req.body || {};
    const cleanEmail = String(email || '').trim().slice(0, 255);
    const cleanBranchUrl = String(branchUrl || '').trim().slice(0, 1000);
    const cleanNotes = String(notes || '').trim().slice(0, 5000);
    if (!cleanEmail) return res.status(400).json({ error: 'Email is required' });
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(cleanEmail)) return res.status(400).json({ error: 'Please enter a valid email address' });
    if (!cleanBranchUrl) return res.status(400).json({ error: 'Branch URL is required' });
    if (!cleanNotes) return res.status(400).json({ error: 'Notes are required' });
    const urlBranchId = await resolveBranchFromUrl(cleanBranchUrl);
    const resolvedBranchId = urlBranchId || (req.user && req.user.branchId) || null;
    if (!(await enforceSubmissionLimit(req, res, resolvedBranchId))) return;
    const message = await db.createContactMessage({ email: cleanEmail, branchUrl: cleanBranchUrl, notes: cleanNotes, branchId: resolvedBranchId });
    db.logEvent({
      level: 'info',
      category: 'contact',
      message: 'Contact message submitted',
      branchId: resolvedBranchId,
      meta: { contactId: message.id, email: cleanEmail, branchUrl: cleanBranchUrl },
    });
    // Fire-and-forget admin notification (never blocks the acknowledgement)
    sendContactEmail({
      id: message.id,
      email: cleanEmail,
      branchUrl: cleanBranchUrl,
      notes: cleanNotes,
      branchId: resolvedBranchId,
      createdAt: new Date().toISOString(),
    });
    res.status(201).json({ ok: true, id: message.id, message: 'Thanks! We received your message.' });
  } catch (e) {
    console.error(e);
    db.logEvent({ level: 'error', category: 'contact', message: 'Failed to save contact message', meta: { error: e.message } });
    res.status(500).json({ error: 'Failed to send message. Please try again.' });
  }
});

// Contact messages for the admin panel (newest first)
app.get('/api/admin/contact', adminAuth, async (req, res) => {
  try {
    res.json(await db.getContactMessages(req.query.limit || 50, req.query.offset || 0));
  } catch (e) {
    console.error(e);
    res.status(500).json({ error: 'DB error' });
  }
});

// Usage/error logs for the admin panel (filter by level, category, free text)
app.get('/api/admin/logs', adminAuth, async (req, res) => {
  try {
    res.json(await db.getAppLogs({
      level: req.query.level,
      category: req.query.category,
      q: req.query.q,
      limit: req.query.limit || 100,
      offset: req.query.offset || 0,
    }));
  } catch (e) {
    console.error(e);
    res.status(500).json({ error: 'DB error' });
  }
});

// Mark/unmark a branch as featured (spotlight section on the Branches tab)
app.put('/api/admin/branches/:id/featured', adminAuth, async (req, res) => {
  try {
    const ok = await db.setBranchFeatured(req.params.id, !!req.body.featured);
    if (!ok) return res.status(404).json({ error: 'Branch not found' });
    res.json({ ok: true, featured: !!req.body.featured });
  } catch (e) {
    console.error(e);
    res.status(500).json({ error: 'DB error' });
  }
});

app.post('/api/admin/branches', adminAuth, async (req, res) => {
  try {
    let { name, username, password, email } = req.body;
    if (!name || !name.trim()) return res.status(400).json({ error: 'Branch name required' });
    if (!username || !username.trim()) return res.status(400).json({ error: 'Username required' });
    if (!password) return res.status(400).json({ error: 'Password required' });
    name = name.trim();
    username = username.trim();
    // prevent branch username from colliding with admin username
    if (username === ADMIN_USERNAME) return res.status(409).json({ error: `Username "${ADMIN_USERNAME}" is reserved for admin and cannot be used for branches` });
    // validate uniqueness
    const existing = await db.getBranchByUsername(username);
    if (existing) return res.status(409).json({ error: 'Username already exists' });
    // optional: id collision check by same as username lowercased
    let id = username.toLowerCase().replace(/[^a-z0-9_-]+/g, '-').replace(/^-|-$/g, '') || ('branch-' + Date.now());
    const existingById = await db.getBranchById(id);
    if (existingById) id = id + '-' + Date.now().toString(36);
    if (username.length < 3) return res.status(400).json({ error: 'Username must be at least 3 characters' });
    if (password.length < 3) return res.status(400).json({ error: 'Password must be at least 3 characters' });
    const hash = await bcrypt.hash(password, 10);
    const branch = await db.createBranch({ id, name, username, passwordHash: hash, email: email || null });
    const { passwordHash, ...safe } = branch;
    // also return without hash
    res.status(201).json({ id: branch.id, name: branch.name, username: branch.username, email: branch.email || '' });
  } catch (e) {
    console.error(e);
    if (e.code === 'ER_DUP_ENTRY') return res.status(409).json({ error: 'Branch already exists (duplicate name/username)' });
    res.status(500).json({ error: 'DB error' });
  }
});

// super-admin can delete any post (branch check bypassed)
app.delete('/api/admin/posts/:postId', adminAuth, async (req, res) => {
  try {
    const post = await db.getPostById(req.params.postId);
    if (!post) return res.status(404).json({ error: 'Post not found' });
    const ok = await db.deletePost(post.branchId, post.id);
    if (!ok) return res.status(404).json({ error: 'Post not found' });
    res.json({ ok: true });
  } catch (e) {
    console.error(e);
    res.status(500).json({ error: 'DB error' });
  }
});

// Volunteer Platform scraper (ported from aylus)
registerScraperRoutes(app);

// health (also checks DB)
app.get('/api/health', async (req,res)=> {
  try {
    await db.getPool().query('SELECT 1');
    res.json({ ok: true, db: 'connected' });
  } catch (e) {
    res.status(500).json({ ok: false, db: 'disconnected', error: e.message });
  }
});

// multer/global upload error handler — all files capped at 10MB
app.use((err, req, res, next) => {
  if (err instanceof multer.MulterError) {
    db.logEvent({ level: 'warn', category: 'http', message: `Upload error: ${err.code}`, method: req.method, path: req.path, status: 400, meta: { error: err.message } });
    if (err.code === 'LIMIT_FILE_SIZE') return res.status(400).json({ error: 'File too large (max 10MB). Files larger than 10MB, please add as links in the description.' });
    return res.status(400).json({ error: err.message });
  }
  if (err) {
    db.logEvent({ level: 'error', category: 'http', message: `Unhandled error: ${err.message}`, method: req.method, path: req.path, status: 400, meta: { error: err.message } });
    return res.status(400).json({ error: err.message || 'Upload error' });
  }
  next();
});

// serve frontend dist if built (fixes Cannot GET / on Hostinger)
// supports both dev layout (../frontend/dist) and deploy.zip layout (./dist)
const frontendDistCandidates = [
  path.join(__dirname, '../frontend/dist'),
  path.join(__dirname, 'dist')
];
let frontendDist = null;
for (const p of frontendDistCandidates) {
  if (fs.existsSync(p)) { frontendDist = p; break; }
}
if (frontendDist) {
  app.use(express.static(frontendDist));
  // SPA fallback: serve index.html for non-api routes
  app.get('*', (req, res, next) => {
    if (req.path.startsWith('/api') || req.path.startsWith('/uploads')) return next();
    res.sendFile(path.join(frontendDist, 'index.html'));
  });
} else {
  app.get('/', (req, res) => res.json({ message: 'API running. Frontend not built - run: cd frontend && npm install && npm run build or npm run deploy' }));
}

async function start() {
  try {
    await db.initDb();
    console.log('MySQL connected and tables ready');
  } catch (e) {
    console.error('Failed to init MySQL:', e.message);
    console.error('Check .env DB_HOST/DB_USER/DB_PASSWORD/DB_NAME from Hostinger hPanel > Databases');
    process.exit(1);
  }
  app.listen(PORT, () => console.log(`Backend running on http://localhost:${PORT}`));
}

start();
