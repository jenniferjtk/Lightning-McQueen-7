import express from 'express';
import cors from 'cors';
import bcrypt from 'bcryptjs';
import dotenv from 'dotenv';
import session from 'express-session';
import MySQLStoreFactory from 'express-mysql-session';
import mysql from 'mysql2/promise';
import { CatalogProviderError, fetchProduct, fetchProducts } from './fakeStore.js';

dotenv.config();

const app = express();
// Set by the Lambda runtime; absent when running locally with `npm run server`.
const isLambda = Boolean(process.env.AWS_LAMBDA_FUNCTION_NAME);
const PORT = process.env.PORT || 4000;
// API Gateway terminates TLS, so trust its X-Forwarded-Proto; without this
// express-session refuses to send the Secure cookie.
if (isLambda) app.set('trust proxy', 1);
const pool = mysql.createPool({
  host: process.env.DB_HOST || 'localhost',
  port: Number(process.env.DB_PORT || 3306),
  user: process.env.DB_USER || 'root',
  password: process.env.DB_PASSWORD || '',
  database: process.env.DB_NAME || 'lightning_mcqueen',
  waitForConnections: true,
  connectionLimit: 10,
});

app.use(cors({ origin: 'http://localhost:5173', credentials: true }));
const parseJsonBody = express.json();
app.use((req, res, next) => (
  req.method === 'POST' && req.path === '/api/admin/bulk-import/record'
    ? next()
    : parseJsonBody(req, res, next)
));
// Lambda instances share no memory, so sessions must live in MySQL there
// (table from backend/db/migrations/004_sessions_table.sql). Local runs keep
// the default in-memory store.
const MySQLStore = MySQLStoreFactory(session);
const sessionStore = isLambda
  ? new MySQLStore({
    host: process.env.DB_HOST,
    port: Number(process.env.DB_PORT || 3306),
    user: process.env.DB_USER,
    password: process.env.DB_PASSWORD,
    database: process.env.DB_NAME,
    createDatabaseTable: false,
  })
  : undefined;

const REMEMBER_ME_MS = 1000 * 60 * 60 * 24 * 30;

app.use(session({
  store: sessionStore,
  secret: process.env.SESSION_SECRET || 'development-session-secret',
  resave: false,
  saveUninitialized: false,
  cookie: {
    httpOnly: true,
    sameSite: 'lax',
    secure: isLambda || process.env.NODE_ENV === 'production',
    maxAge: 1000 * 60 * 60 * 8,
  },
}));

const publicUser = (user) => ({
  id: user.user_id,
  email: user.email,
  role: user.role,
  firstName: user.first_name,
  lastName: user.last_name,
  sponsorId: user.sponsor_id ?? null,
  createdAt: user.created_at,
});

const adminDriver = (user) => ({
  id: user.user_id,
  email: user.email,
  firstName: user.first_name,
  lastName: user.last_name,
  createdAt: user.created_at,
});

const validEmail = (email) => typeof email === 'string' && /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email);

// Shared by every route that creates an account (admin create, sponsor bulk
// upload), so they all enforce the same rules. Returns an error message, or
// null when the fields are valid.
const newUserError = ({ email, password, firstName, lastName, role }, allowedRoles) => {
  if (!allowedRoles.includes(role)) {
    const roleList = allowedRoles.length > 2
      ? `${allowedRoles.slice(0, -1).join(', ')}, or ${allowedRoles.at(-1)}`
      : allowedRoles.join(' or ');
    return `Choose a ${roleList} role.`;
  }
  if (!validEmail(email) || typeof password !== 'string' || !password ||
      typeof firstName !== 'string' || !firstName.trim() ||
      typeof lastName !== 'string' || !lastName.trim()) {
    return 'A first name, last name, valid email, and password are required.';
  }
  if (password.length < 8) return 'Password must be at least 8 characters.';
  if (Buffer.byteLength(password, 'utf8') > 72) return 'Password must be 72 bytes or fewer.';
  return null;
};

const hashPassword = (password) => bcrypt.hash(password, 12);

const refreshAccountStatus = async (userId) => {
  await pool.execute(
    `UPDATE users
       SET account_status = 'active', suspended_until = NULL
     WHERE user_id = ?
       AND account_status = 'suspended'
       AND suspended_until IS NOT NULL
       AND suspended_until <= NOW()`,
    [userId],
  );
  const [rows] = await pool.execute(
    'SELECT user_id, role, sponsor_id, account_status, suspended_until FROM users WHERE user_id = ?',
    [userId],
  );
  return rows[0] || null;
};

const requireRuleManager = async (req, res, next) => {
  if (!req.session.userId) return res.status(401).json({ message: 'Not authenticated.' });
  try {
    const [rows] = await pool.execute('SELECT user_id, role, sponsor_id FROM users WHERE user_id = ?', [req.session.userId]);
    if (!rows[0]) return res.status(401).json({ message: 'Session expired.' });
    if (!['admin', 'sponsor'].includes(rows[0].role)) {
      return res.status(403).json({ message: 'Sponsor access is required to manage point rules.' });
    }
    if (rows[0].role === 'sponsor' && !rows[0].sponsor_id) {
      return res.status(403).json({ message: 'Your account is not linked to a sponsor organization.' });
    }
    req.currentUser = rows[0];
    return next();
  } catch (error) {
    console.error('Point rule authorization failed:', error.message);
    return res.status(500).json({ message: 'Unable to authorize this request.' });
  }
};

const validateSponsorRule = (body) => {
  const sponsorId = Number(body.sponsorId);
  const ptValue = Number(body.ptValue);
  const description = typeof body.description === 'string' ? body.description.trim() : '';
  const frequency = body.frequency;

  if (!Number.isSafeInteger(sponsorId) || sponsorId < 1 || sponsorId > 2147483647) {
    return { error: 'Choose a valid sponsor organization.' };
  }
  if (!Number.isSafeInteger(ptValue) || ptValue < -2147483648 || ptValue > 2147483647) {
    return { error: 'Points must be a whole number.' };
  }
  if (!description || description.length > 45) {
    return { error: 'Description is required and must be 45 characters or fewer.' };
  }
  if (!['one-time', 'recurring'].includes(frequency)) {
    return { error: 'Frequency must be one-time or recurring.' };
  }
  return { sponsorId, ptValue, description, frequency };
};

const requireAdmin = async (req, res, next) => {
  if (!req.session.userId) return res.status(401).json({ message: 'Not authenticated.' });
  try {
    const [rows] = await pool.execute('SELECT role FROM users WHERE user_id = ?', [req.session.userId]);
    if (rows[0]?.role !== 'admin') return res.status(403).json({ message: 'Administrator access is required.' });
    return next();
  } catch (error) {
    console.error('Admin authorization failed:', error.message);
    return res.status(500).json({ message: 'Unable to authorize this request.' });
  }
};

const requireLinkedSponsor = async (req, res, next) => {
  if (!req.session.userId) return res.status(401).json({ message: 'Not authenticated.' });
  try {
    const [rows] = await pool.execute(
      `SELECT s.sponsor_id, s.name
       FROM users u
       JOIN sponsors s ON s.sponsor_id = u.sponsor_id
       WHERE u.user_id = ? AND u.role = 'sponsor'`,
      [req.session.userId],
    );
    if (!rows[0]) return res.status(403).json({ message: 'A linked sponsor organization is required.' });
    req.sponsor = rows[0];
    return next();
  } catch (error) {
    console.error('Sponsor authorization failed:', error.message);
    return res.status(500).json({ message: 'Unable to authorize this request.' });
  }
};

const parsePointConversionRate = (value) => {
  const text = String(value ?? '').trim();
  if (!/^\d{1,6}(?:\.\d{1,4})?$/.test(text)) return null;
  const rate = Number(text);
  return Number.isFinite(rate) && rate >= 0.0001 && rate <= 999999.9999 ? rate : null;
};

app.get('/api/about', async (req, res) => {
  try {
    const [rows] = await pool.execute(
      `SELECT sprint_num AS sprintNumber,
              DATE_FORMAT(release_date, '%m/%d/%Y') AS releaseDate
       FROM about_page
       ORDER BY sprint_num DESC, release_date DESC
       LIMIT 1`,
    );
    if (!rows.length) {
      return res.status(404).json({ message: 'No sprint release information is available.' });
    }
    return res.json(rows[0]);
  } catch (error) {
    console.error('About page lookup failed:', error.message);
    return res.status(500).json({ message: 'Unable to load release details from the database.' });
  }
});

// A phone number is optional; when given it needs 7-15 digits and only the
// usual separators.
const validPhone = (phone) => /^[+\d\s().-]{7,30}$/.test(phone) && (phone.match(/\d/g) || []).length >= 7
  && (phone.match(/\d/g) || []).length <= 15;

const accountProfile = (row) => ({
  firstName: row.first_name,
  lastName: row.last_name,
  email: row.email,
  phone: row.phone || '',
});

// The signed-in user's own profile for the Account page (any role). Phone is
// read only here, so a database without the phone column (migration 011)
// breaks just this page, never login.
app.get('/api/account', async (req, res) => {
  if (!req.session.userId) return res.status(401).json({ message: 'Not authenticated.' });
  try {
    const [rows] = await pool.execute(
      'SELECT first_name, last_name, email, phone FROM users WHERE user_id = ?',
      [req.session.userId],
    );
    if (!rows[0]) return res.status(401).json({ message: 'Session expired.' });
    return res.json({ account: accountProfile(rows[0]) });
  } catch (error) {
    console.error('Account lookup failed:', error.message);
    return res.status(500).json({ message: 'Unable to load your account.' });
  }
});

// Saves the signed-in user's own name, email, and phone. The account comes
// from the session, never the request, so nobody can edit someone else's.
app.put('/api/account', async (req, res) => {
  if (!req.session.userId) return res.status(401).json({ message: 'Not authenticated.' });
  const { firstName, lastName, email, phone } = req.body || {};
  const first = typeof firstName === 'string' ? firstName.trim() : '';
  const last = typeof lastName === 'string' ? lastName.trim() : '';
  const address = typeof email === 'string' ? email.trim().toLowerCase() : '';
  const phoneText = typeof phone === 'string' ? phone.trim() : '';
  if (!first || !last || first.length > 100 || last.length > 100) {
    return res.status(400).json({ message: 'Enter a first and last name of 100 characters or fewer.' });
  }
  if (!validEmail(address) || address.length > 255) {
    return res.status(400).json({ message: 'Enter a valid email address.' });
  }
  if (phoneText && !validPhone(phoneText)) {
    return res.status(400).json({ message: 'Enter a phone number with 7 to 15 digits, or leave it blank.' });
  }
  try {
    const [taken] = await pool.execute(
      'SELECT user_id FROM users WHERE email = ? AND user_id <> ? LIMIT 1',
      [address, req.session.userId],
    );
    if (taken[0]) return res.status(409).json({ message: 'Another account already uses that email address.' });
    const [result] = await pool.execute(
      'UPDATE users SET first_name = ?, last_name = ?, email = ?, phone = ? WHERE user_id = ?',
      [first, last, address, phoneText || null, req.session.userId],
    );
    if (!result.affectedRows) return res.status(401).json({ message: 'Session expired.' });
    return res.json({ account: { firstName: first, lastName: last, email: address, phone: phoneText } });
  } catch (error) {
    if (error.code === 'ER_DUP_ENTRY') return res.status(409).json({ message: 'Another account already uses that email address.' });
    console.error('Account update failed:', error.message);
    return res.status(500).json({ message: 'Unable to save your account.' });
  }
});

app.get('/api/auth/me', async (req, res) => {
  if (!req.session.userId) return res.status(401).json({ message: 'Not authenticated.' });

  try {
    const [rows] = await pool.execute(
      'SELECT user_id, email, role, first_name, last_name, sponsor_id FROM users WHERE user_id = ?',
      [req.session.userId],
    );
    if (!rows[0]) {
      req.session.destroy(() => {});
      return res.status(401).json({ message: 'Session expired.' });
    }
    return res.json({ user: publicUser(rows[0]) });
  } catch (error) {
    console.error('Auth lookup failed:', error.message);
    return res.status(500).json({ message: 'Unable to check your session.' });
  }
});

app.post('/api/auth/register', async (req, res) => {
  const { email, password, firstName, lastName } = req.body;
  if (!email || !password || !firstName || !lastName) {
    return res.status(400).json({ message: 'All fields are required.' });
  }
  if (password.length < 8) {
    return res.status(400).json({ message: 'Password must be at least 8 characters.' });
  }

  try {
    const passwordHash = await bcrypt.hash(password, 12);
    const [result] = await pool.execute(
      `INSERT INTO users (email, password_hash, role, first_name, last_name, created_at)
       VALUES (?, ?, 'driver', ?, ?, NOW())`,
      [email.trim().toLowerCase(), passwordHash, firstName.trim(), lastName.trim()],
    );
    req.session.userId = result.insertId;
    return res.status(201).json({
      user: {
        id: result.insertId,
        email: email.trim().toLowerCase(),
        firstName: firstName.trim(),
        lastName: lastName.trim(),
        role: 'driver',
        sponsorId: null,
      },
    });
  } catch (error) {
    if (error.code === 'ER_DUP_ENTRY') return res.status(409).json({ message: 'An account with that email already exists.' });
    console.error('Registration failed:', error.message);
    return res.status(500).json({ message: 'Unable to create your account.' });
  }
});

app.post('/api/auth/login', async (req, res) => {
  const { email, password } = req.body;
  if (!email || !password) return res.status(400).json({ message: 'Email and password are required.' });

  try {
    const username = email.trim().toLowerCase();
    const [rows] = await pool.execute('SELECT * FROM users WHERE email = ?', [username]);
    const user = rows[0];
    const succeeded = Boolean(user && await bcrypt.compare(password, user.password_hash));
    await pool.execute(
      `INSERT INTO audit_events (category, sponsor_id, affected_user_id, username, success)
       VALUES ('login_attempt', ?, ?, ?, ?)`,
      [user?.sponsor_id ?? null, user?.user_id ?? null, username, succeeded],
    );
    if (!succeeded) {
      return res.status(401).json({ message: 'Invalid email or password.' });
    }

    const accountTrackingEnabled = Object.prototype.hasOwnProperty.call(user, 'account_status') || Object.prototype.hasOwnProperty.call(user, 'suspended_until');
    const refreshedUser = accountTrackingEnabled ? await refreshAccountStatus(user.user_id) : user;
    if (refreshedUser?.account_status === 'suspended' && refreshedUser.suspended_until && new Date(refreshedUser.suspended_until).getTime() > Date.now()) {
      return res.status(403).json({ message: `This account is suspended until ${new Date(refreshedUser.suspended_until).toLocaleString()}.` });
    }

    req.session.userId = user.user_id;
    // "Keep me signed in" (the mobile app, story 29621): the session lasts 30
    // days instead of the default 8 hours.
    if (req.body.rememberMe === true) req.session.cookie.maxAge = REMEMBER_ME_MS;
    // refreshedUser only has the account-status columns, so keep the name and
    // email from the full row.
    return res.json({ user: publicUser({ ...user, ...(refreshedUser || {}) }) });
  } catch (error) {
    console.error('Login failed:', error.message);
    return res.status(500).json({ message: 'Unable to sign you in.' });
  }
});

app.post('/api/auth/change-password', async (req, res) => {
  if (!req.session.userId) return res.status(401).json({ message: 'Please sign in again to change your password.' });

  const { currentPassword, newPassword } = req.body || {};
  if (typeof currentPassword !== 'string' || typeof newPassword !== 'string') {
    return res.status(400).json({ message: 'Enter your current password and a new password.' });
  }
  if (newPassword.length < 8) {
    return res.status(400).json({ message: 'New password must be at least 8 characters.' });
  }

  try {
    const [rows] = await pool.execute('SELECT password_hash, sponsor_id FROM users WHERE user_id = ?', [req.session.userId]);
    if (!rows[0]) return res.status(401).json({ message: 'Your account could not be found. Please sign in again.' });
    if (!(await bcrypt.compare(currentPassword, rows[0].password_hash))) {
      return res.status(400).json({ message: 'Current password is incorrect.' });
    }

    const passwordHash = await bcrypt.hash(newPassword, 12);
    const connection = await pool.getConnection();
    try {
      await connection.beginTransaction();
      await connection.execute('UPDATE users SET password_hash = ? WHERE user_id = ?', [passwordHash, req.session.userId]);
      await connection.execute(
        `INSERT INTO audit_events (category, sponsor_id, affected_user_id, change_type)
         VALUES ('password_change', ?, ?, 'self-service')`,
        [rows[0].sponsor_id ?? null, req.session.userId],
      );
      await connection.commit();
    } catch (error) {
      await connection.rollback();
      throw error;
    } finally {
      connection.release();
    }
    return res.json({ message: 'Password updated successfully.' });
  } catch (error) {
    console.error('Password change failed:', error.message);
    return res.status(500).json({ message: 'Unable to update your password right now.' });
  }
});

app.post('/api/auth/logout', (req, res) => {
  req.session.destroy(() => res.status(204).end());
});

app.get('/api/admin/point-change-reports', requireAdmin, async (req, res) => {
  try {
    const [reports] = await pool.execute(
      `SELECT r.report_id AS id, r.reporter_role AS reporterRole,
              r.description, r.pt_value AS amount, r.details,
              DATE_FORMAT(r.created_at, '%b %e, %Y') AS date,
              CONCAT(driver.first_name, ' ', driver.last_name) AS driverName,
              CONCAT(reporter.first_name, ' ', reporter.last_name) AS reporterName
       FROM point_change_reports r
       LEFT JOIN users driver ON driver.user_id = r.affected_user_id
       LEFT JOIN users reporter ON reporter.user_id = r.reporter_id
       ORDER BY r.created_at DESC, r.report_id DESC`,
    );
    return res.json({ reports: reports.map((report) => ({ ...report, amount: Number(report.amount) })) });
  } catch (error) {
    console.error('Point-change report list failed:', error.message);
    return res.status(500).json({ message: 'Unable to load point-change reports.' });
  }
});

app.get('/api/admin/drivers', requireAdmin, async (req, res) => {
  try {
    const [rows] = await pool.execute(
      `SELECT u.user_id, u.email, u.first_name, u.last_name, u.created_at,
              (SELECT a.sponsor_id
               FROM driver_applications a
               WHERE a.driver_user_id = u.user_id AND a.status = 'approved'
               ORDER BY COALESCE(a.decided_at, a.submitted_at) DESC, a.application_id DESC
               LIMIT 1) AS sponsor_id,
              (SELECT COALESCE(SUM(r.pt_value), 0)
               FROM point_audit_log l
               JOIN sponsor_rules r ON r.rule_id = l.sponsor_rule_id
               WHERE l.affected_user_id = u.user_id AND EXISTS (
                 SELECT 1 FROM driver_applications approved
                 WHERE approved.driver_user_id = u.user_id AND approved.sponsor_id = r.sponsor_id AND approved.status = 'approved'
               ))
              - (SELECT COALESCE(SUM(o.point_cost), 0)
                 FROM orders o
                 WHERE o.driver_user_id = u.user_id AND o.status <> 'canceled' AND EXISTS (
                   SELECT 1 FROM driver_applications approved
                   WHERE approved.driver_user_id = u.user_id AND approved.sponsor_id = o.sponsor_id AND approved.status = 'approved'
                 )) AS total_points,
              GROUP_CONCAT(DISTINCT s.name ORDER BY s.name SEPARATOR ', ') AS affiliation
       FROM users u
       LEFT JOIN driver_applications a ON a.driver_user_id = u.user_id AND a.status = 'approved'
       LEFT JOIN sponsors s ON s.sponsor_id = a.sponsor_id
       WHERE u.role = 'driver'
       GROUP BY u.user_id, u.email, u.first_name, u.last_name, u.created_at
       ORDER BY u.created_at DESC, u.user_id DESC`,
    );
    return res.json({ drivers: rows.map((driver) => ({
      ...adminDriver(driver),
      sponsorId: driver.sponsor_id ?? null,
      affiliation: driver.affiliation || null,
      totalPoints: Number(driver.total_points ?? 0),
    })) });
  } catch (error) {
    console.error('Driver list failed:', error.message);
    return res.status(500).json({ message: 'Unable to load driver accounts.' });
  }
});

// Export is kept server-side so it is both admin-protected and independent of
// the filters currently applied in the user-management screen.
app.get('/api/admin/drivers.csv', requireAdmin, async (req, res) => {
  try {
    const [rows] = await pool.execute(
      `SELECT u.user_id, u.email, u.first_name, u.last_name, u.created_at,
              GROUP_CONCAT(DISTINCT s.name ORDER BY s.name SEPARATOR ', ') AS affiliation
       FROM users u
       LEFT JOIN driver_applications a ON a.driver_user_id = u.user_id AND a.status = 'approved'
       LEFT JOIN sponsors s ON s.sponsor_id = a.sponsor_id
       WHERE u.role = 'driver'
       GROUP BY u.user_id, u.email, u.first_name, u.last_name, u.created_at
       ORDER BY u.created_at DESC, u.user_id DESC`,
    );
    const csvValue = (value) => {
      const text = String(value ?? '');
      // Prevent spreadsheet applications from interpreting user-entered data as a formula.
      const safeText = /^[=+\-@]/.test(text) ? `'${text}` : text;
      return `"${safeText.replace(/"/g, '""')}"`;
    };
    const csv = [
      ['Driver ID', 'First name', 'Last name', 'Email', 'Sponsor affiliation', 'Joined'],
      ...rows.map((driver) => [
        driver.user_id,
        driver.first_name,
        driver.last_name,
        driver.email,
        driver.affiliation,
        driver.created_at,
      ]),
    ].map((row) => row.map(csvValue).join(',')).join('\r\n');

    res.set({
      'Content-Type': 'text/csv; charset=utf-8',
      'Content-Disposition': 'attachment; filename="drivers.csv"',
    });
    return res.send(`\uFEFF${csv}`);
  } catch (error) {
    console.error('Driver CSV export failed:', error.message);
    return res.status(500).json({ message: 'Unable to export driver accounts.' });
  }
});

app.get('/api/admin/sponsor-links', requireAdmin, async (req, res) => {
  try {
    const [sponsors] = await pool.execute('SELECT sponsor_id, name FROM sponsors ORDER BY name');
    const [sponsorUsers] = await pool.execute(
      `SELECT user_id, email, first_name, last_name, sponsor_id
       FROM users WHERE role = 'sponsor'
       ORDER BY last_name, first_name, user_id`,
    );
    return res.json({ sponsors, sponsorUsers });
  } catch (error) {
    console.error('Sponsor account list failed:', error.message);
    return res.status(500).json({ message: 'Unable to load sponsor account links.' });
  }
});

// Links a sponsor login to the organization it acts for (users.sponsor_id).
app.put('/api/admin/sponsor-links/:userId', requireAdmin, async (req, res) => {
  const userId = Number(req.params.userId);
  const sponsorId = req.body?.sponsorId === null || req.body?.sponsorId === ''
    ? null
    : Number(req.body?.sponsorId);
  if (!Number.isSafeInteger(userId) || userId < 1) {
    return res.status(400).json({ message: 'Invalid sponsor account.' });
  }
  if (sponsorId !== null && (!Number.isSafeInteger(sponsorId) || sponsorId < 1)) {
    return res.status(400).json({ message: 'Choose a valid sponsor organization.' });
  }
  try {
    if (sponsorId !== null) {
      const [sponsors] = await pool.execute('SELECT sponsor_id FROM sponsors WHERE sponsor_id = ?', [sponsorId]);
      if (!sponsors[0]) return res.status(404).json({ message: 'Sponsor organization not found.' });
    }
    const [result] = await pool.execute(
      "UPDATE users SET sponsor_id = ? WHERE user_id = ? AND role = 'sponsor'",
      [sponsorId, userId],
    );
    if (!result.affectedRows) return res.status(404).json({ message: 'Sponsor account not found.' });
    return res.json({ message: 'Sponsor account link saved.' });
  } catch (error) {
    console.error('Sponsor account link update failed:', error.message);
    return res.status(500).json({ message: 'Unable to save the sponsor account link.' });
  }
});

app.put('/api/admin/drivers/:driverId/affiliation', requireAdmin, async (req, res) => {
  const driverId = Number(req.params.driverId);
  const sponsorId = req.body?.sponsorId === null || req.body?.sponsorId === ''
    ? null
    : Number(req.body?.sponsorId);
  if (!Number.isSafeInteger(driverId) || driverId < 1) {
    return res.status(400).json({ message: 'Invalid driver account.' });
  }
  if (sponsorId !== null && (!Number.isSafeInteger(sponsorId) || sponsorId < 1)) {
    return res.status(400).json({ message: 'Choose a valid sponsor organization.' });
  }

  let connection;
  try {
    connection = await pool.getConnection();
    await connection.beginTransaction();
    const [drivers] = await connection.execute(
      "SELECT user_id FROM users WHERE user_id = ? AND role = 'driver' FOR UPDATE",
      [driverId],
    );
    if (!drivers[0]) {
      await connection.rollback();
      return res.status(404).json({ message: 'Driver account not found.' });
    }

    if (sponsorId !== null) {
      const [sponsors] = await connection.execute('SELECT sponsor_id FROM sponsors WHERE sponsor_id = ?', [sponsorId]);
      if (!sponsors[0]) {
        await connection.rollback();
        return res.status(404).json({ message: 'Sponsor organization not found.' });
      }
    }

    let selectedApplicationId = null;
    if (sponsorId !== null) {
      const [applications] = await connection.execute(
        `SELECT application_id FROM driver_applications
         WHERE driver_user_id = ? AND sponsor_id = ? AND status = 'approved'
         ORDER BY COALESCE(decided_at, submitted_at) DESC, application_id DESC
         LIMIT 1 FOR UPDATE`,
        [driverId, sponsorId],
      );
      selectedApplicationId = applications[0]?.application_id ?? null;
    }

    const updateParams = selectedApplicationId === null
      ? [driverId]
      : [driverId, selectedApplicationId];
    const [removedApplications] = await connection.execute(
      `SELECT application_id, sponsor_id FROM driver_applications
       WHERE driver_user_id = ? AND status = 'approved'${selectedApplicationId === null ? '' : ' AND application_id <> ?'}
       FOR UPDATE`,
      updateParams,
    );
    await connection.execute(
      `UPDATE driver_applications
       SET status = 'rejected', decided_at = NOW()
       WHERE driver_user_id = ? AND status = 'approved'${selectedApplicationId === null ? '' : ' AND application_id <> ?'}`,
      updateParams,
    );
    for (const application of removedApplications) {
      await connection.execute(
        `INSERT INTO driver_notifications (driver_user_id, sponsor_id, notification_type)
         VALUES (?, ?, 'sponsor_dropped')`,
        [driverId, application.sponsor_id],
      );
    }

    if (sponsorId !== null && selectedApplicationId === null) {
      await connection.execute(
        "INSERT INTO driver_applications (driver_user_id, sponsor_id, status, decided_at) VALUES (?, ?, 'approved', NOW())",
        [driverId, sponsorId],
      );
      await connection.execute(
        `INSERT INTO driver_notifications (driver_user_id, sponsor_id, notification_type)
         VALUES (?, ?, 'application_approved')`,
        [driverId, sponsorId],
      );
    }
    await connection.commit();
    return res.json({ message: 'Driver sponsor affiliation saved.', sponsorId });
  } catch (error) {
    if (connection) {
      try {
        await connection.rollback();
      } catch (rollbackError) {
        console.error('Driver sponsor affiliation rollback failed:', rollbackError.message);
      }
    }
    console.error('Driver sponsor affiliation update failed:', error.message);
    return res.status(500).json({ message: 'Unable to save the driver affiliation.' });
  } finally {
    connection?.release();
  }
});

app.get('/api/sponsor/conversion', requireLinkedSponsor, async (req, res) => {
  try {
    const [rows] = await pool.execute(
      'SELECT name, point_conversion_rate FROM sponsors WHERE sponsor_id = ?',
      [req.sponsor.sponsor_id],
    );
    return res.json({ sponsorName: rows[0].name, pointConversionRate: rows[0].point_conversion_rate });
  } catch (error) {
    console.error('Sponsor conversion lookup failed:', error.message);
    return res.status(500).json({ message: 'Unable to load the point value.' });
  }
});

app.put('/api/sponsor/conversion', requireLinkedSponsor, async (req, res) => {
  const pointConversionRate = parsePointConversionRate(req.body?.pointConversionRate);
  if (pointConversionRate === null) {
    return res.status(400).json({ message: 'Enter a dollar value from 0.0001 to 999999.9999 per point.' });
  }
  try {
    await pool.execute(
      'UPDATE sponsors SET point_conversion_rate = ? WHERE sponsor_id = ?',
      [pointConversionRate, req.sponsor.sponsor_id],
    );
    return res.json({ sponsorName: req.sponsor.name, pointConversionRate });
  } catch (error) {
    console.error('Sponsor conversion update failed:', error.message);
    return res.status(500).json({ message: 'Unable to save the point value.' });
  }
});

app.get('/api/driver/conversion', async (req, res) => {
  if (!req.session.userId) return res.status(401).json({ message: 'Not authenticated.' });
  try {
    const [rows] = await pool.execute(
      `SELECT s.sponsor_id AS sponsor_id, s.name AS sponsor_name, s.point_conversion_rate
       FROM users u
       JOIN driver_applications a ON a.driver_user_id = u.user_id AND a.status = 'approved'
       JOIN sponsors s ON s.sponsor_id = a.sponsor_id
       WHERE u.user_id = ? AND u.role = 'driver'
       ORDER BY COALESCE(a.decided_at, a.submitted_at) DESC, a.application_id DESC`,
      [req.session.userId],
    );
    const conversions = rows.map((row) => ({
      sponsorId: Number(row.sponsor_id),
      sponsorName: row.sponsor_name,
      pointConversionRate: row.point_conversion_rate == null ? null : Number(row.point_conversion_rate),
    }));
    return res.json({ conversions });
  } catch (error) {
    console.error('Driver conversion lookup failed:', error.message);
    return res.status(500).json({ message: 'Unable to load the point value.' });
  }
});

app.get('/api/admin/sponsors', requireAdmin, async (req, res) => {
  try {
    const [rows] = await pool.execute(
      `SELECT u.user_id, u.email, u.first_name, u.last_name, u.created_at,
            s.name AS affiliation
       FROM users u
       LEFT JOIN sponsors s ON s.sponsor_id = u.sponsor_id
       WHERE u.role = 'sponsor'
       ORDER BY u.created_at DESC, u.user_id DESC`,
    );
     return res.json({ sponsors: rows.map((sponsor) => ({ ...adminDriver(sponsor), affiliation: sponsor.affiliation || null })) });
  } catch (error) {
    console.error('Sponsor user list failed:', error.message);
    return res.status(500).json({ message: 'Unable to load sponsor accounts.' });
  }
});

// Creates a sponsor organization (a sponsors row), the company that drivers
// and sponsor logins are affiliated with. Creating a sponsor *user* does not
// create one, so without this an admin has nothing new to pick in the
// affiliation dropdowns.
app.post('/api/admin/sponsor-organizations', requireAdmin, async (req, res) => {
  const name = typeof req.body?.name === 'string' ? req.body.name.trim().replace(/\s+/g, ' ') : '';
  const description = typeof req.body?.description === 'string' ? req.body.description.trim() : '';
  const rateInput = req.body?.pointConversionRate;
  const pointConversionRate = rateInput === undefined || rateInput === null || String(rateInput).trim() === ''
    ? 0.01
    : parsePointConversionRate(rateInput);
  if (!name || name.length > 255) {
    return res.status(400).json({ message: 'Enter an organization name of 255 characters or fewer.' });
  }
  if (description.length > 2000) {
    return res.status(400).json({ message: 'Keep the description to 2000 characters or fewer.' });
  }
  if (pointConversionRate === null) {
    return res.status(400).json({ message: 'Enter a dollar value per point between 0.0001 and 999999.9999.' });
  }
  try {
    const [existing] = await pool.execute(
      'SELECT sponsor_id FROM sponsors WHERE LOWER(name) = LOWER(?) LIMIT 1',
      [name],
    );
    if (existing[0]) {
      return res.status(409).json({ message: 'A sponsor organization with that name already exists.' });
    }
    const [result] = await pool.execute(
      'INSERT INTO sponsors (name, description, point_conversion_rate) VALUES (?, ?, ?)',
      [name, description || null, pointConversionRate],
    );
    return res.status(201).json({
      sponsor: {
        sponsor_id: result.insertId,
        name,
        description: description || null,
        point_conversion_rate: pointConversionRate,
      },
      message: `Sponsor organization ${name} created.`,
    });
  } catch (error) {
    console.error('Sponsor organization creation failed:', error.message);
    return res.status(500).json({ message: 'Unable to create the sponsor organization.' });
  }
});

app.get('/api/admin/sponsor-applications', requireAdmin, async (req, res) => {
  try {
    const [rows] = await pool.execute(
      `SELECT a.application_id, a.status, a.submitted_at, a.decided_at,
              u.user_id AS driver_user_id, u.first_name, u.last_name, u.email,
              s.sponsor_id, s.name AS sponsor_name
       FROM driver_applications a
       JOIN users u ON u.user_id = a.driver_user_id
       JOIN sponsors s ON s.sponsor_id = a.sponsor_id
       ORDER BY a.submitted_at DESC`,
    );
    return res.json({ applications: rows });
  } catch (error) {
    console.error('Admin sponsor application lookup failed:', error.message);
    return res.status(500).json({ message: 'Unable to load sponsor applications.' });
  }
});

app.post('/api/admin/users', requireAdmin, async (req, res) => {
  const { email, password, firstName, lastName, role } = req.body || {};
  const validationError = newUserError({ email, password, firstName, lastName, role }, ['driver', 'admin', 'sponsor']);
  if (validationError) return res.status(400).json({ message: validationError });
  try {
    const passwordHash = await hashPassword(password);
    const [result] = await pool.execute(
      `INSERT INTO users (email, password_hash, role, first_name, last_name, created_at)
       VALUES (?, ?, ?, ?, ?, NOW())`,
      [email.trim().toLowerCase(), passwordHash, role, firstName.trim(), lastName.trim()],
    );
    const [rows] = await pool.execute(
      'SELECT user_id, email, role, first_name, last_name, created_at FROM users WHERE user_id = ?',
      [result.insertId],
    );
    return res.status(201).json({ user: { ...adminDriver(rows[0]), role: rows[0].role } });
  } catch (error) {
    if (error.code === 'ER_DUP_ENTRY') return res.status(409).json({ message: 'An account with that email already exists.' });
    console.error('User creation failed:', error.message);
    return res.status(500).json({ message: 'Unable to create the user account.' });
  }
});

app.put('/api/admin/users/:userId/role', requireAdmin, async (req, res) => {
  const userId = Number(req.params.userId);
  const { role } = req.body || {};
  if (!Number.isSafeInteger(userId) || userId < 1 || !['driver', 'sponsor'].includes(role)) {
    return res.status(400).json({ message: 'Choose a valid user account and role.' });
  }
  try {
    const [result] = await pool.execute(
      `UPDATE users SET role = ?, sponsor_id = NULL
       WHERE user_id = ? AND role IN ('driver', 'sponsor') AND role <> ?`,
      [role, userId, role],
    );
    if (!result.affectedRows) {
      return res.status(404).json({ message: 'A driver or sponsor account with a different role was not found.' });
    }
    return res.json({ user: { id: userId, role } });
  } catch (error) {
    console.error('User role update failed:', error.message);
    return res.status(500).json({ message: 'Unable to update the user role.' });
  }
});

app.post('/api/admin/drivers', requireAdmin, async (req, res) => {
  const { email, password, firstName, lastName } = req.body;
  if (!validEmail(email) || !password || !firstName?.trim() || !lastName?.trim()) {
    return res.status(400).json({ message: 'A first name, last name, valid email, and password are required.' });
  }
  if (password.length < 8) return res.status(400).json({ message: 'Password must be at least 8 characters.' });
  try {
    const passwordHash = await bcrypt.hash(password, 12);
    const [result] = await pool.execute(
      `INSERT INTO users (email, password_hash, role, first_name, last_name, created_at)
       VALUES (?, ?, 'driver', ?, ?, NOW())`,
      [email.trim().toLowerCase(), passwordHash, firstName.trim(), lastName.trim()],
    );
    const [rows] = await pool.execute('SELECT user_id, email, first_name, last_name, created_at FROM users WHERE user_id = ?', [result.insertId]);
    return res.status(201).json({ driver: adminDriver(rows[0]) });
  } catch (error) {
    if (error.code === 'ER_DUP_ENTRY') return res.status(409).json({ message: 'An account with that email already exists.' });
    console.error('Driver creation failed:', error.message);
    return res.status(500).json({ message: 'Unable to create the driver account.' });
  }
});

app.put('/api/admin/drivers/:driverId', requireAdmin, async (req, res) => {
  const driverId = Number(req.params.driverId);
  const { email, firstName, lastName } = req.body;
  if (!Number.isInteger(driverId) || driverId < 1 || !validEmail(email) || !firstName?.trim() || !lastName?.trim()) {
    return res.status(400).json({ message: 'A first name, last name, and valid email are required.' });
  }
  try {
    const [result] = await pool.execute(
      `UPDATE users SET email = ?, first_name = ?, last_name = ?
       WHERE user_id = ? AND role = 'driver'`,
      [email.trim().toLowerCase(), firstName.trim(), lastName.trim(), driverId],
    );
    if (!result.affectedRows) return res.status(404).json({ message: 'Driver account not found.' });
    const [rows] = await pool.execute('SELECT user_id, email, first_name, last_name, created_at FROM users WHERE user_id = ?', [driverId]);
    return res.json({ driver: adminDriver(rows[0]) });
  } catch (error) {
    if (error.code === 'ER_DUP_ENTRY') return res.status(409).json({ message: 'An account with that email already exists.' });
    console.error('Driver update failed:', error.message);
    return res.status(500).json({ message: 'Unable to update the driver account.' });
  }
});

app.put('/api/admin/drivers/:driverId/password', requireAdmin, async (req, res) => {
  const driverId = Number(req.params.driverId);
  const { password } = req.body;
  if (!Number.isSafeInteger(driverId) || driverId < 1) {
    return res.status(400).json({ message: 'Invalid driver account.' });
  }
  if (typeof password !== 'string' || password.length < 8) {
    return res.status(400).json({ message: 'Password must be at least 8 characters.' });
  }
  if (Buffer.byteLength(password, 'utf8') > 72) {
    return res.status(400).json({ message: 'Password must be 72 bytes or fewer.' });
  }
  try {
    const passwordHash = await bcrypt.hash(password, 12);
    const connection = await pool.getConnection();
    try {
      await connection.beginTransaction();
      const [result] = await connection.execute(
        "UPDATE users SET password_hash = ? WHERE user_id = ? AND role = 'driver'",
        [passwordHash, driverId],
      );
      if (!result.affectedRows) {
        await connection.rollback();
        return res.status(404).json({ message: 'Driver account not found.' });
      }
      await connection.execute(
        `INSERT INTO audit_events (category, actor_user_id, affected_user_id, change_type)
         VALUES ('password_change', ?, ?, 'admin-reset')`,
        [req.session.userId, driverId],
      );
      await connection.commit();
    } catch (error) {
      await connection.rollback();
      throw error;
    } finally {
      connection.release();
    }
    return res.json({ message: 'Driver password reset.' });
  } catch (error) {
    console.error('Driver password reset failed:', error.message);
    return res.status(500).json({ message: 'Unable to reset the driver password.' });
  }
});

app.delete('/api/admin/drivers/:driverId', requireAdmin, async (req, res) => {
  const driverId = Number(req.params.driverId);
  if (!Number.isSafeInteger(driverId) || driverId < 1) return res.status(400).json({ message: 'Invalid driver account.' });
  let connection;
  try {
    connection = await pool.getConnection();
    await connection.beginTransaction();
    const [drivers] = await connection.execute("SELECT user_id FROM users WHERE user_id = ? AND role = 'driver' FOR UPDATE", [driverId]);
    if (!drivers.length) {
      await connection.rollback();
      return res.status(404).json({ message: 'Driver account not found.' });
    }
    const [otherPointHistory] = await connection.execute('SELECT log_id FROM point_audit_log WHERE actor_id = ? AND affected_user_id <> ? LIMIT 1', [driverId, driverId]);
    const [otherRemovals] = await connection.execute('SELECT removal_id FROM sponsor_driver_removals WHERE removed_by = ? AND driver_user_id <> ? LIMIT 1', [driverId, driverId]);
    if (otherPointHistory.length || otherRemovals.length) {
      await connection.rollback();
      return res.status(409).json({ message: 'This account has actions affecting other drivers and cannot be deleted without removing their history.' });
    }
    await connection.execute('DELETE FROM point_change_reports WHERE affected_user_id = ? OR reporter_id = ? OR point_log_id IN (SELECT log_id FROM point_audit_log WHERE affected_user_id = ?)', [driverId, driverId, driverId]);
    await connection.execute('DELETE FROM point_audit_log WHERE affected_user_id = ?', [driverId]);
    await connection.execute('DELETE FROM audit_events WHERE affected_user_id = ?', [driverId]);
    await connection.execute('UPDATE audit_events SET actor_user_id = NULL WHERE actor_user_id = ?', [driverId]);
    await connection.execute('DELETE FROM sponsor_driver_removals WHERE driver_user_id = ?', [driverId]);
    await connection.execute('DELETE FROM driver_notifications WHERE driver_user_id = ?', [driverId]);
    await connection.execute('DELETE FROM driver_notification_preferences WHERE driver_user_id = ?', [driverId]);
    await connection.execute('DELETE FROM orders WHERE driver_user_id = ?', [driverId]);
    await connection.execute('DELETE FROM driver_applications WHERE driver_user_id = ?', [driverId]);
    await connection.execute("DELETE FROM users WHERE user_id = ? AND role = 'driver'", [driverId]);
    await connection.commit();
    return res.status(204).end();
  } catch (error) {
    if (connection) {
      try { await connection.rollback(); } catch { /* Preserve the original failure. */ }
    }
    if (error.code === 'ER_ROW_IS_REFERENCED_2') {
      return res.status(409).json({ message: 'This driver has related records and cannot be deleted.' });
    }
    console.error('Driver deletion failed:', error.message);
    return res.status(500).json({ message: 'Unable to delete the driver account.' });
  } finally {
    connection?.release();
  }
});

app.put('/api/admin/sponsors/:sponsorId', requireAdmin, async (req, res) => {
  const sponsorId = Number(req.params.sponsorId);
  const { email, firstName, lastName } = req.body || {};
  if (!Number.isSafeInteger(sponsorId) || sponsorId < 1 || !validEmail(email) || typeof firstName !== 'string' || !firstName.trim() || typeof lastName !== 'string' || !lastName.trim()) {
    return res.status(400).json({ message: 'A first name, last name, and valid email are required.' });
  }
  try {
    const normalizedEmail = email.trim().toLowerCase();
    const normalizedFirstName = firstName.trim();
    const normalizedLastName = lastName.trim();
    const [result] = await pool.execute(
      `UPDATE users SET email = ?, first_name = ?, last_name = ?
       WHERE user_id = ? AND role = 'sponsor'`,
      [normalizedEmail, normalizedFirstName, normalizedLastName, sponsorId],
    );
    if (!result.affectedRows) return res.status(404).json({ message: 'Sponsor account not found.' });
    return res.json({
      sponsor: {
        id: sponsorId,
        email: normalizedEmail,
        firstName: normalizedFirstName,
        lastName: normalizedLastName,
      },
    });
  } catch (error) {
    if (error.code === 'ER_DUP_ENTRY') return res.status(409).json({ message: 'An account with that email already exists.' });
    console.error('Sponsor update failed:', error.message);
    return res.status(500).json({ message: 'Unable to update the sponsor account.' });
  }
});

app.put('/api/admin/sponsors/:sponsorId/password', requireAdmin, async (req, res) => {
  const sponsorId = Number(req.params.sponsorId);
  const { password } = req.body || {};
  if (!Number.isSafeInteger(sponsorId) || sponsorId < 1) {
    return res.status(400).json({ message: 'Invalid sponsor account.' });
  }
  if (typeof password !== 'string' || password.length < 8) {
    return res.status(400).json({ message: 'Password must be at least 8 characters.' });
  }
  if (Buffer.byteLength(password, 'utf8') > 72) {
    return res.status(400).json({ message: 'Password must be 72 bytes or fewer.' });
  }
  try {
    const passwordHash = await bcrypt.hash(password, 12);
    const [result] = await pool.execute(
      "UPDATE users SET password_hash = ? WHERE user_id = ? AND role = 'sponsor'",
      [passwordHash, sponsorId],
    );
    if (!result.affectedRows) return res.status(404).json({ message: 'Sponsor account not found.' });
    return res.json({ message: 'Sponsor password reset.' });
  } catch (error) {
    console.error('Sponsor password reset failed:', error.message);
    return res.status(500).json({ message: 'Unable to reset the sponsor password.' });
  }
});

app.delete('/api/admin/sponsors/:sponsorId', requireAdmin, async (req, res) => {
  const sponsorId = Number(req.params.sponsorId);
  if (!Number.isSafeInteger(sponsorId) || sponsorId < 1) {
    return res.status(400).json({ message: 'Invalid sponsor account.' });
  }
  try {
    const [result] = await pool.execute(
      "DELETE FROM users WHERE user_id = ? AND role = 'sponsor'",
      [sponsorId],
    );
    if (!result.affectedRows) return res.status(404).json({ message: 'Sponsor account not found.' });
    return res.status(204).end();
  } catch (error) {
    if (error.code === 'ER_ROW_IS_REFERENCED_2') {
      return res.status(409).json({ message: 'This sponsor has related records and cannot be deleted.' });
    }
    console.error('Sponsor deletion failed:', error.message);
    return res.status(500).json({ message: 'Unable to delete the sponsor account.' });
  }
});

app.get('/api/sponsor/drivers/:driverUserId/preview', requireRole('sponsor'), async (req, res) => {
  const driverId = Number(req.params.driverUserId);
  if (!Number.isSafeInteger(driverId) || driverId < 1) {
    return res.status(400).json({ message: 'Invalid driver account.' });
  }
  const sponsorId = req.currentUser.sponsor_id;
  try {
    const [drivers] = await pool.execute(
      `SELECT u.user_id AS id, u.first_name AS firstName, u.last_name AS lastName,
              u.email, u.created_at AS dateJoined, s.sponsor_id AS sponsorId, s.name AS sponsorName,
              s.point_conversion_rate AS pointConversionRate,
              (SELECT COALESCE(SUM(r.pt_value), 0) FROM point_audit_log l
               JOIN sponsor_rules r ON r.rule_id = l.sponsor_rule_id
               WHERE l.affected_user_id = u.user_id AND r.sponsor_id = s.sponsor_id)
              - (SELECT COALESCE(SUM(o.point_cost), 0) FROM orders o
                 WHERE o.driver_user_id = u.user_id AND o.sponsor_id = s.sponsor_id AND o.status <> 'canceled') AS points
       FROM driver_applications a
       JOIN users u ON u.user_id = a.driver_user_id
       JOIN sponsors s ON s.sponsor_id = a.sponsor_id
       WHERE a.driver_user_id = ? AND a.sponsor_id = ? AND a.status = 'approved' AND u.role = 'driver'
       LIMIT 1`,
      [driverId, sponsorId],
    );
    if (!drivers[0]) return res.status(403).json({ message: 'This driver is not in your sponsor program.' });
    const [entries] = await pool.execute(
      `SELECT l.log_id AS id, COALESCE(NULLIF(l.comment, ''), r.description) AS label,
              r.pt_value AS amount, DATE_FORMAT(l.timestamp, '%b %e, %Y') AS date
       FROM point_audit_log l JOIN sponsor_rules r ON r.rule_id = l.sponsor_rule_id
       WHERE l.affected_user_id = ? AND r.sponsor_id = ?
       ORDER BY l.timestamp DESC, l.log_id DESC LIMIT 20`,
      [driverId, sponsorId],
    );
    return res.json({
      driver: { ...drivers[0], points: Number(drivers[0].points) },
      entries: entries.map((entry) => ({ ...entry, amount: Number(entry.amount) })),
    });
  } catch (error) {
    console.error('Sponsor driver preview failed:', error.message);
    return res.status(500).json({ message: 'Unable to load this driver preview.' });
  }
});

app.get('/api/sponsor/drivers', async (req, res) => {
  if (!req.session.userId) return res.status(401).json({ message: 'Not authenticated.' });
  try {
    const [sponsorRows] = await pool.execute(
      "SELECT role, sponsor_id FROM users WHERE user_id = ?",
      [req.session.userId],
    );
    const sponsorUser = sponsorRows[0];
    if (!sponsorUser) return res.status(401).json({ message: 'Session expired.' });
    if (sponsorUser.role !== 'sponsor') return res.status(403).json({ message: 'Sponsor access is required.' });
    if (!sponsorUser.sponsor_id) return res.json({ sponsorLinked: false, drivers: [] });

    const [drivers] = await pool.execute(
      `SELECT u.user_id AS id, u.first_name AS firstName, u.last_name AS lastName,
              u.email, u.created_at AS createdAt, u.account_status AS account_status,
              u.suspended_until AS suspended_until,
              COALESCE(points.total, 0) - COALESCE(spent.total, 0) AS points,
              a.application_id AS applicationId, a.status, a.submitted_at AS submittedAt,
              a.decided_at AS decidedAt, s.name AS sponsorName
       FROM driver_applications a
       JOIN users u ON u.user_id = a.driver_user_id
       JOIN sponsors s ON s.sponsor_id = a.sponsor_id
       LEFT JOIN (
         SELECT l.affected_user_id, r.sponsor_id, SUM(r.pt_value) AS total
         FROM point_audit_log l
         JOIN sponsor_rules r ON r.rule_id = l.sponsor_rule_id
         GROUP BY l.affected_user_id, r.sponsor_id
       ) points ON points.affected_user_id = u.user_id AND points.sponsor_id = a.sponsor_id
       LEFT JOIN (
         SELECT driver_user_id, sponsor_id, SUM(point_cost) AS total
         FROM orders
         WHERE status <> 'canceled'
         GROUP BY driver_user_id, sponsor_id
       ) spent ON spent.driver_user_id = u.user_id AND spent.sponsor_id = a.sponsor_id
       WHERE a.sponsor_id = ? AND a.status = 'approved' AND u.role = 'driver'
       ORDER BY u.last_name, u.first_name, u.user_id`,
      [sponsorUser.sponsor_id],
    );
    return res.json({
      sponsorLinked: true,
      drivers: drivers.map((driver) => ({
        ...driver,
        points: Number(driver.points),
        account_status: driver.account_status || 'active',
        suspended_until: driver.suspended_until || null,
      })),
    });
  } catch (error) {
    console.error('Sponsor driver list failed:', error.message);
    return res.status(500).json({ message: 'Unable to load sponsor drivers.' });
  }
});

app.post('/api/sponsor/drivers/:driverUserId/suspend', requireRole('sponsor'), async (req, res) => {
  const driverUserId = Number(req.params.driverUserId);
  const durationHours = Number(req.body?.durationHours);
  const reason = typeof req.body?.reason === 'string' ? req.body.reason.trim() : '';

  if (!Number.isSafeInteger(driverUserId) || driverUserId < 1) {
    return res.status(400).json({ message: 'Choose a valid driver.' });
  }
  if (!Number.isFinite(durationHours) || durationHours < 0 || durationHours > 8760) {
    return res.status(400).json({ message: 'Suspend the driver for between 1 hour and 365 days.' });
  }
  if (durationHours > 0 && (!reason || reason.length > 1000)) {
    return res.status(400).json({ message: 'Provide a suspension reason of 1 to 1000 characters.' });
  }

  let connection;
  try {
    connection = await pool.getConnection();
    await connection.beginTransaction();
    const [approved] = await connection.execute(
      "SELECT application_id FROM driver_applications WHERE driver_user_id = ? AND sponsor_id = ? AND status = 'approved'",
      [driverUserId, req.currentUser.sponsor_id],
    );
    if (!approved[0]) {
      await connection.rollback();
      return res.status(403).json({ message: 'This driver is not in your sponsor program.' });
    }

    if (durationHours === 0) {
      const [result] = await connection.execute(
        "UPDATE users SET account_status = 'active', suspended_until = NULL WHERE user_id = ? AND role = 'driver'",
        [driverUserId],
      );
      if (!result.affectedRows) {
        await connection.rollback();
        return res.status(404).json({ message: 'Driver account not found.' });
      }
      await connection.commit();
      return res.json({ suspended: false, message: 'Driver account re-enabled.' });
    }

    const [result] = await connection.execute(
      `UPDATE users
         SET account_status = 'suspended', suspended_until = DATE_ADD(NOW(), INTERVAL ? HOUR)
       WHERE user_id = ? AND role = 'driver'`,
      [durationHours, driverUserId],
    );
    if (!result.affectedRows) {
      await connection.rollback();
      return res.status(404).json({ message: 'Driver account not found.' });
    }

    const suspendedUntil = new Date(Date.now() + durationHours * 60 * 60 * 1000).toISOString();
    const [preferences] = await connection.execute(
      'SELECT sponsor_messages FROM driver_notification_preferences WHERE driver_user_id = ?',
      [driverUserId],
    );
    if (!preferences[0] || Number(preferences[0].sponsor_messages) === 1) {
      await connection.execute(
        `INSERT INTO driver_notifications
           (driver_user_id, sponsor_id, notification_type, reason, suspended_until)
         VALUES (?, ?, 'sponsor_suspended', ?, DATE_ADD(NOW(), INTERVAL ? HOUR))`,
        [driverUserId, req.currentUser.sponsor_id, reason, durationHours],
      );
    }
    await connection.commit();
    return res.json({
      suspended: true,
      suspendedUntil,
      message: `Driver account suspended until ${new Date(suspendedUntil).toLocaleString()}.`,
    });
  } catch (error) {
    if (connection) {
      try { await connection.rollback(); } catch { /* Preserve the original failure. */ }
    }
    console.error('Driver suspension failed:', error.message);
    return res.status(500).json({ message: 'Unable to update the driver account status.' });
  } finally {
    connection?.release();
  }
});

app.get('/api/sponsor-rules', async (req, res) => {
  if (!req.session.userId) return res.status(401).json({ message: 'Not authenticated.' });
  try {
    const [users] = await pool.execute('SELECT role, sponsor_id FROM users WHERE user_id = ?', [req.session.userId]);
    if (!users[0]) return res.status(401).json({ message: 'Session expired.' });
    if (users[0].role === 'sponsor' && !users[0].sponsor_id) {
      return res.status(403).json({ message: 'Your account is not linked to a sponsor organization.' });
    }
    const sponsorScoped = users[0].role === 'sponsor';
    const [rows] = await pool.execute(
      `SELECT rule_id, sponsor_id, pt_value, description, frequency FROM sponsor_rules
       ${sponsorScoped ? 'WHERE sponsor_id = ?' : ''} ORDER BY sponsor_id, rule_id`,
      sponsorScoped ? [users[0].sponsor_id] : [],
    );
    return res.json({ rules: rows });
  } catch (error) {
    console.error('Point rule list failed:', error.message);
    return res.status(500).json({ message: 'Unable to load point rules.' });
  }
});

app.post('/api/sponsor-rules', requireRuleManager, async (req, res) => {
  const rule = validateSponsorRule(req.body || {});
  if (rule.error) return res.status(400).json({ message: rule.error });
  if (req.currentUser.role === 'sponsor' && Number(rule.sponsorId) !== Number(req.currentUser.sponsor_id)) {
    return res.status(403).json({ message: 'You can only create rules for your sponsor organization.' });
  }
  try {
    const [sponsors] = await pool.execute('SELECT sponsor_id FROM sponsors WHERE sponsor_id = ?', [rule.sponsorId]);
    if (!sponsors[0]) return res.status(400).json({ message: 'Sponsor organization not found.' });
    const [result] = await pool.execute(
      'INSERT INTO sponsor_rules (sponsor_id, pt_value, description, frequency) VALUES (?, ?, ?, ?)',
      [rule.sponsorId, rule.ptValue, rule.description, rule.frequency],
    );
    return res.status(201).json({
      rule: {
        rule_id: result.insertId,
        sponsor_id: rule.sponsorId,
        pt_value: rule.ptValue,
        description: rule.description,
        frequency: rule.frequency,
      },
    });
  } catch (error) {
    console.error('Point rule creation failed:', error.message);
    return res.status(500).json({ message: 'Unable to create the point rule.' });
  }
});

app.put('/api/sponsor-rules/:ruleId', requireRuleManager, async (req, res) => {
  const ruleId = Number(req.params.ruleId);
  const rule = validateSponsorRule(req.body || {});
  if (!Number.isSafeInteger(ruleId) || ruleId < 1) return res.status(400).json({ message: 'Invalid point rule.' });
  if (rule.error) return res.status(400).json({ message: rule.error });
  if (req.currentUser.role === 'sponsor' && Number(rule.sponsorId) !== Number(req.currentUser.sponsor_id)) {
    return res.status(403).json({ message: 'You can only manage rules for your sponsor organization.' });
  }
  try {
    if (req.currentUser.role === 'sponsor') {
      const [existingRules] = await pool.execute('SELECT sponsor_id FROM sponsor_rules WHERE rule_id = ?', [ruleId]);
      if (!existingRules[0]) return res.status(404).json({ message: 'Point rule not found.' });
      if (Number(existingRules[0].sponsor_id) !== Number(req.currentUser.sponsor_id)) {
        return res.status(403).json({ message: 'You can only manage rules for your sponsor organization.' });
      }
    }
    const [sponsors] = await pool.execute('SELECT sponsor_id FROM sponsors WHERE sponsor_id = ?', [rule.sponsorId]);
    if (!sponsors[0]) return res.status(400).json({ message: 'Sponsor organization not found.' });
    const [result] = await pool.execute(
      'UPDATE sponsor_rules SET sponsor_id = ?, pt_value = ?, description = ?, frequency = ? WHERE rule_id = ?',
      [rule.sponsorId, rule.ptValue, rule.description, rule.frequency, ruleId],
    );
    if (!result.affectedRows) {
      const [existing] = await pool.execute('SELECT rule_id FROM sponsor_rules WHERE rule_id = ?', [ruleId]);
      if (!existing[0]) return res.status(404).json({ message: 'Point rule not found.' });
    }
    return res.json({
      rule: {
        rule_id: ruleId,
        sponsor_id: rule.sponsorId,
        pt_value: rule.ptValue,
        description: rule.description,
        frequency: rule.frequency,
      },
    });
  } catch (error) {
    console.error('Point rule update failed:', error.message);
    return res.status(500).json({ message: 'Unable to update the point rule.' });
  }
});

app.delete('/api/sponsor-rules/:ruleId', requireRuleManager, async (req, res) => {
  const ruleId = Number(req.params.ruleId);
  if (!Number.isSafeInteger(ruleId) || ruleId < 1) return res.status(400).json({ message: 'Invalid point rule.' });
  try {
    const sponsorScoped = req.currentUser.role === 'sponsor';
    const [result] = await pool.execute(
      `DELETE FROM sponsor_rules WHERE rule_id = ?${sponsorScoped ? ' AND sponsor_id = ?' : ''}`,
      sponsorScoped ? [ruleId, req.currentUser.sponsor_id] : [ruleId],
    );
    if (!result.affectedRows) return res.status(404).json({ message: 'Point rule not found.' });
    return res.status(204).end();
  } catch (error) {
    console.error('Point rule deletion failed:', error.message);
    return res.status(500).json({ message: 'Unable to delete the point rule.' });
  }
});

// Loads the signed-in user onto req.currentUser and rejects anyone whose role
// isn't listed. Application routes take the driver/sponsor identity from here,
// never from the request body or query string.
function requireRole(...roles) {
  return async (req, res, next) => {
    if (!req.session.userId) return res.status(401).json({ message: 'Not authenticated.' });
    try {
      const [rows] = await pool.execute(
        'SELECT user_id, role, sponsor_id, account_status, suspended_until FROM users WHERE user_id = ?',
        [req.session.userId],
      );
      if (!rows[0]) return res.status(401).json({ message: 'Session expired.' });

      const accountTrackingEnabled = Object.prototype.hasOwnProperty.call(rows[0], 'account_status') || Object.prototype.hasOwnProperty.call(rows[0], 'suspended_until');
      const user = accountTrackingEnabled ? await refreshAccountStatus(rows[0].user_id) : rows[0];
      if (user?.account_status === 'suspended' && user.suspended_until && new Date(user.suspended_until).getTime() > Date.now()) {
        return res.status(403).json({ message: `This account is suspended until ${new Date(user.suspended_until).toLocaleString()}.` });
      }

      if (!roles.includes(user?.role ?? rows[0].role)) {
        return res.status(403).json({ message: 'You do not have access to this action.' });
      }
      if ((user?.role ?? rows[0].role) === 'sponsor' && !(user?.sponsor_id ?? rows[0].sponsor_id)) {
        return res.status(403).json({ message: 'Your account is not linked to a sponsor organization.' });
      }
      req.currentUser = user || rows[0];
      return next();
    } catch (error) {
      console.error('Role authorization failed:', error.message);
      return res.status(500).json({ message: 'Unable to authorize this request.' });
    }
  };
}

const APPLICATION_STATUSES = ['pending', 'approved', 'rejected', 'withdrawn'];

app.get('/api/sponsors', async (req, res) => {
  try {
    const [rows] = await pool.execute(
      'SELECT sponsor_id, name, description, point_conversion_rate FROM sponsors ORDER BY name',
    );
    return res.json(rows);
  } catch (error) {
    console.error('Sponsor lookup failed:', error.message);
    return res.status(500).json({ message: 'Unable to load sponsors.' });
  }
});

// Drivers see their own applications; sponsors see their organization's,
// joined with each applying driver's profile.
app.get('/api/applications', requireRole('driver', 'sponsor'), async (req, res) => {
  const { status } = req.query;
  if (status && !APPLICATION_STATUSES.includes(status)) {
    return res.status(400).json({ message: `Status must be one of: ${APPLICATION_STATUSES.join(', ')}.` });
  }

  try {
    if (req.currentUser.role === 'driver') {
      const [rows] = await pool.execute(
        `SELECT a.application_id, a.sponsor_id, s.name AS sponsor_name, a.status, a.submitted_at
         FROM driver_applications a
         JOIN sponsors s ON s.sponsor_id = a.sponsor_id
         WHERE a.driver_user_id = ?${status ? ' AND a.status = ?' : ''}
         ORDER BY a.submitted_at DESC`,
        status ? [req.currentUser.user_id, status] : [req.currentUser.user_id],
      );
      return res.json(rows);
    }

    const [rows] = await pool.execute(
      `SELECT a.application_id, a.status, a.submitted_at, a.decided_at,
              u.user_id AS driver_user_id, u.first_name, u.last_name, u.email
       FROM driver_applications a
       JOIN users u ON u.user_id = a.driver_user_id
       WHERE a.sponsor_id = ?${status ? ' AND a.status = ?' : ''}
       ORDER BY a.submitted_at DESC`,
      status ? [req.currentUser.sponsor_id, status] : [req.currentUser.sponsor_id],
    );
    return res.json(rows);
  } catch (error) {
    console.error('Application lookup failed:', error.message);
    return res.status(500).json({ message: 'Unable to load applications.' });
  }
});

app.post('/api/applications', requireRole('driver'), async (req, res) => {
  const sponsorId = Number(req.body?.sponsorId);
  if (!Number.isSafeInteger(sponsorId) || sponsorId < 1) {
    return res.status(400).json({ message: 'Choose a valid sponsor.' });
  }

  try {
    const [sponsors] = await pool.execute('SELECT sponsor_id FROM sponsors WHERE sponsor_id = ?', [sponsorId]);
    if (!sponsors[0]) return res.status(400).json({ message: 'No sponsor found for that sponsor.' });

    const [existing] = await pool.execute(
      "SELECT application_id FROM driver_applications WHERE driver_user_id = ? AND sponsor_id = ? AND status IN ('pending', 'approved')",
      [req.currentUser.user_id, sponsorId],
    );
    if (existing[0]) {
      return res.status(409).json({ message: 'You already have a pending or approved application with this sponsor.' });
    }

    const [result] = await pool.execute(
      "INSERT INTO driver_applications (driver_user_id, sponsor_id, status) VALUES (?, ?, 'pending')",
      [req.currentUser.user_id, sponsorId],
    );
    return res.status(201).json({ application_id: result.insertId, sponsor_id: sponsorId, status: 'pending' });
  } catch (error) {
    console.error('Application create failed:', error.message);
    return res.status(500).json({ message: 'Unable to submit your application.' });
  }
});

app.patch('/api/applications/:applicationId/withdraw', requireRole('driver'), async (req, res) => {
  try {
    const [rows] = await pool.execute(
      'SELECT status FROM driver_applications WHERE application_id = ? AND driver_user_id = ?',
      [req.params.applicationId, req.currentUser.user_id],
    );
    if (!rows[0]) return res.status(404).json({ message: 'No matching application was found.' });
    if (rows[0].status !== 'pending') {
      return res.status(409).json({ message: `Cannot withdraw an application with status "${rows[0].status}".` });
    }

    // status = 'pending' in the WHERE guards against a decision landing
    // between the SELECT above and this UPDATE.
    const [result] = await pool.execute(
      "UPDATE driver_applications SET status = 'withdrawn' WHERE application_id = ? AND status = 'pending'",
      [req.params.applicationId],
    );
    if (result.affectedRows === 0) return res.status(409).json({ message: 'Application is no longer pending.' });
    return res.json({ application_id: Number(req.params.applicationId), status: 'withdrawn' });
  } catch (error) {
    console.error('Application withdraw failed:', error.message);
    return res.status(500).json({ message: 'Unable to withdraw your application.' });
  }
});

app.patch('/api/applications/:applicationId/decide', requireRole('sponsor'), async (req, res) => {
  const { decision } = req.body || {};
  if (!['approved', 'rejected'].includes(decision)) {
    return res.status(400).json({ message: 'Decision must be "approved" or "rejected".' });
  }
  const reason = typeof req.body?.reason === 'string' ? req.body.reason.trim() : '';
  if (decision === 'rejected' && (!reason || reason.length > 1000)) {
    return res.status(400).json({ message: 'Provide a rejection reason of 1 to 1000 characters.' });
  }

  let connection;
  try {
    connection = await pool.getConnection();
    await connection.beginTransaction();
    const [rows] = await connection.execute(
      'SELECT sponsor_id, driver_user_id, status FROM driver_applications WHERE application_id = ? FOR UPDATE',
      [req.params.applicationId],
    );
    if (!rows[0]) {
      await connection.rollback();
      return res.status(404).json({ message: 'No application found with that id.' });
    }
    if (Number(rows[0].sponsor_id) !== Number(req.currentUser.sponsor_id)) {
      await connection.rollback();
      return res.status(403).json({ message: 'This application belongs to a different sponsor.' });
    }
    if (rows[0].status !== 'pending') {
      await connection.rollback();
      return res.status(409).json({ message: `Cannot decide an application with status "${rows[0].status}".` });
    }

    // status = 'pending' in the WHERE guards against a withdraw or second
    // decision landing between the SELECT above and this UPDATE.
    const [result] = await connection.execute(
      "UPDATE driver_applications SET status = ?, decided_at = NOW() WHERE application_id = ? AND status = 'pending'",
      [decision, req.params.applicationId],
    );
    if (result.affectedRows === 0) {
      await connection.rollback();
      return res.status(409).json({ message: 'Application is no longer pending.' });
    }
    if (decision === 'approved') {
      await connection.execute(
        `INSERT INTO driver_notifications (driver_user_id, sponsor_id, notification_type)
         VALUES (?, ?, 'application_approved')`,
        [rows[0].driver_user_id, rows[0].sponsor_id],
      );
    } else {
      await connection.execute(
        `INSERT INTO driver_notifications (driver_user_id, sponsor_id, notification_type, reason)
         VALUES (?, ?, 'application_rejected', ?)`,
        [rows[0].driver_user_id, rows[0].sponsor_id, reason],
      );
    }
    await connection.commit();
    return res.json({ application_id: Number(req.params.applicationId), status: decision });
  } catch (error) {
    if (connection) {
      try { await connection.rollback(); } catch { /* Preserve the original failure. */ }
    }
    console.error('Application decision failed:', error.message);
    return res.status(500).json({ message: 'Unable to save your decision.' });
  } finally {
    connection?.release();
  }
});

// Point history charts for the signed-in driver. Each point_audit_log row
// records one rule being applied to a driver; the rule's pt_value is the
// change (negative = points lost) and its description is the reason. The
// driver always comes from the session, never from the query string.
const pointTotalsByReason = (sign) => async (req, res) => {
  try {
    const [rows] = await pool.execute(
      `SELECT r.description AS reason, SUM(r.pt_value) AS total
       FROM point_audit_log l
       JOIN sponsor_rules r ON r.rule_id = l.sponsor_rule_id
       WHERE l.affected_user_id = ? AND r.pt_value ${sign === 'gains' ? '> 0' : '< 0'}
       GROUP BY r.description`,
      [req.currentUser.user_id],
    );
    // Losses are charted as positive sizes, largest first in both cases.
    const totals = rows
      .map((row) => ({ reason: row.reason || 'Unspecified', total: Math.abs(Number(row.total)) }))
      .sort((a, b) => b.total - a.total);
    return res.json(totals);
  } catch (error) {
    console.error(`Point ${sign} lookup failed:`, error.message);
    return res.status(500).json({ message: 'Unable to load your point history.' });
  }
};

app.get('/api/points/gains', requireRole('driver'), pointTotalsByReason('gains'));
app.get('/api/points/losses', requireRole('driver'), pointTotalsByReason('losses'));

app.get('/api/points/trend', requireRole('driver'), async (req, res) => {
  try {
    const [rows] = await pool.execute(
      `SELECT DATE_FORMAT(l.timestamp, '%Y-%m-%d') AS date, SUM(r.pt_value) AS change_amount
       FROM point_audit_log l
       JOIN sponsor_rules r ON r.rule_id = l.sponsor_rule_id
       WHERE l.affected_user_id = ?
       GROUP BY DATE_FORMAT(l.timestamp, '%Y-%m-%d')
       ORDER BY DATE_FORMAT(l.timestamp, '%Y-%m-%d')`,
      [req.currentUser.user_id],
    );
    let runningTotal = 0;
    return res.json(rows.map((row) => {
      runningTotal += Number(row.change_amount);
      return { date: row.date, cumulative_total: runningTotal };
    }));
  } catch (error) {
    console.error('Point trend lookup failed:', error.message);
    return res.status(500).json({ message: 'Unable to load your point history.' });
  }
});

app.get('/api/sponsor/drivers/:driverUserId/points/trend', requireRole('sponsor'), async (req, res) => {
  const driverUserId = Number(req.params.driverUserId);
  if (!Number.isSafeInteger(driverUserId) || driverUserId < 1) {
    return res.status(400).json({ message: 'Invalid driver account.' });
  }

  try {
    const [approved] = await pool.execute(
      "SELECT application_id FROM driver_applications WHERE driver_user_id = ? AND sponsor_id = ? AND status = 'approved'",
      [driverUserId, req.currentUser.sponsor_id],
    );
    if (!approved[0]) return res.status(403).json({ message: 'This driver is not in your sponsor program.' });

    const [rows] = await pool.execute(
      `SELECT DATE_FORMAT(l.timestamp, '%Y-%m-%d') AS date, SUM(r.pt_value) AS change_amount
       FROM point_audit_log l
       JOIN sponsor_rules r ON r.rule_id = l.sponsor_rule_id
       WHERE l.affected_user_id = ?
       GROUP BY DATE_FORMAT(l.timestamp, '%Y-%m-%d')
       ORDER BY DATE_FORMAT(l.timestamp, '%Y-%m-%d')`,
      [driverUserId],
    );
    let runningTotal = 0;
    return res.json(rows.map((row) => {
      runningTotal += Number(row.change_amount);
      return { date: row.date, cumulative_total: runningTotal };
    }));
  } catch (error) {
    console.error('Sponsor driver point trend lookup failed:', error.message);
    return res.status(500).json({ message: 'Unable to load point history.' });
  }
});

app.get('/api/sponsor/drivers/:driverUserId/points/entries', requireRole('sponsor'), async (req, res) => {
  const driverUserId = Number(req.params.driverUserId);
  if (!Number.isSafeInteger(driverUserId) || driverUserId < 1) {
    return res.status(400).json({ message: 'Invalid driver account.' });
  }

  try {
    const [approved] = await pool.execute(
      "SELECT application_id FROM driver_applications WHERE driver_user_id = ? AND sponsor_id = ? AND status = 'approved'",
      [driverUserId, req.currentUser.sponsor_id],
    );
    if (!approved[0]) return res.status(403).json({ message: 'This driver is not in your sponsor program.' });

    const [rows] = await pool.execute(
      `SELECT l.log_id AS id, r.description AS label, r.pt_value AS amount,
              DATE_FORMAT(l.timestamp, '%b %e, %Y') AS date
       FROM point_audit_log l
       JOIN sponsor_rules r ON r.rule_id = l.sponsor_rule_id
       WHERE l.affected_user_id = ?
       ORDER BY l.timestamp DESC, l.log_id DESC
       LIMIT 20`,
      [driverUserId],
    );
    return res.json({
      entries: rows.map((entry) => ({ ...entry, amount: Number(entry.amount) })),
    });
  } catch (error) {
    console.error('Sponsor driver point entries lookup failed:', error.message);
    return res.status(500).json({ message: 'Unable to load point changes.' });
  }
});

app.get('/api/sponsor/drivers/:driverUserId/orders', requireRole('sponsor'), async (req, res) => {
  const driverUserId = parseId(req.params.driverUserId);
  if (!driverUserId) return res.status(400).json({ message: 'Invalid driver account.' });
  try {
    const [approved] = await pool.execute(
      "SELECT application_id FROM driver_applications WHERE driver_user_id = ? AND sponsor_id = ? AND status = 'approved'",
      [driverUserId, req.currentUser.sponsor_id],
    );
    if (!approved[0]) return res.status(403).json({ message: 'This driver is not in your sponsor program.' });
    const [rows] = await pool.execute(
      `SELECT o.order_id, o.sponsor_id, s.name AS sponsor_name, o.product_id, o.product_title,
              o.unit_price, o.point_cost, o.status, o.created_at
       FROM orders o
       JOIN sponsors s ON s.sponsor_id = o.sponsor_id
       WHERE o.driver_user_id = ? AND o.sponsor_id = ?
       ORDER BY o.created_at DESC, o.order_id DESC
       LIMIT 50`,
      [driverUserId, req.currentUser.sponsor_id],
    );
    return res.json({ orders: rows.map(orderSummary) });
  } catch (error) {
    console.error('Sponsor driver order lookup failed:', error.message);
    return res.status(500).json({ message: 'Unable to load this driver’s redemptions.' });
  }
});

app.post('/api/sponsor/drivers/:driverUserId/drop', requireRole('sponsor'), async (req, res) => {
  const driverUserId = parseId(req.params.driverUserId);
  const reason = typeof req.body?.reason === 'string' ? req.body.reason.trim() : '';
  if (!driverUserId) return res.status(400).json({ message: 'Invalid driver account.' });
  if (!reason || reason.length > 1000) {
    return res.status(400).json({ message: 'Provide a reason of 1 to 1000 characters.' });
  }

  let connection;
  try {
    connection = await pool.getConnection();
    await connection.beginTransaction();
    const [applications] = await connection.execute(
      `SELECT application_id FROM driver_applications
       WHERE driver_user_id = ? AND sponsor_id = ? AND status = 'approved'
       ORDER BY COALESCE(decided_at, submitted_at) DESC, application_id DESC
       LIMIT 1 FOR UPDATE`,
      [driverUserId, req.currentUser.sponsor_id],
    );
    if (!applications[0]) {
      await connection.rollback();
      return res.status(404).json({ message: 'No approved driver was found in your organization.' });
    }
    const [updated] = await connection.execute(
      "UPDATE driver_applications SET status = 'rejected', decided_at = NOW() WHERE application_id = ? AND status = 'approved'",
      [applications[0].application_id],
    );
    if (!updated.affectedRows) {
      await connection.rollback();
      return res.status(409).json({ message: 'This driver is no longer active in your organization.' });
    }
    await connection.execute(
      `INSERT INTO sponsor_driver_removals (driver_user_id, sponsor_id, removed_by, reason)
       VALUES (?, ?, ?, ?)`,
      [driverUserId, req.currentUser.sponsor_id, req.currentUser.user_id, reason],
    );
    await connection.execute(
      `INSERT INTO driver_notifications (driver_user_id, sponsor_id, notification_type)
       VALUES (?, ?, 'sponsor_dropped')`,
      [driverUserId, req.currentUser.sponsor_id],
    );
    await connection.commit();
    return res.json({ message: 'Driver removed from your organization.' });
  } catch (error) {
    if (connection) {
      try { await connection.rollback(); } catch { /* Preserve the original failure. */ }
    }
    console.error('Sponsor driver removal failed:', error.message);
    return res.status(500).json({ message: 'Unable to remove this driver.' });
  } finally {
    connection?.release();
  }
});

app.get('/api/sponsor/points/weekly', requireRole('sponsor'), async (req, res) => {
  try {
    const [[{ today }]] = await pool.execute(
      "SELECT DATE_FORMAT(CURDATE(), '%Y-%m-%d') AS today",
    );
    const [rows] = await pool.execute(
      `SELECT DATE_FORMAT(l.timestamp, '%Y-%m-%d') AS date,
              SUM(CASE WHEN r.pt_value > 0 THEN r.pt_value ELSE 0 END) AS gains,
              SUM(CASE WHEN r.pt_value < 0 THEN r.pt_value ELSE 0 END) AS losses
       FROM point_audit_log l
       JOIN sponsor_rules r ON r.rule_id = l.sponsor_rule_id
       WHERE l.affected_user_id IN (
         SELECT driver_user_id
         FROM driver_applications
         WHERE sponsor_id = ? AND status = 'approved'
       )
         AND l.timestamp >= CURDATE() - INTERVAL 6 DAY
         AND l.timestamp < CURDATE() + INTERVAL 1 DAY
       GROUP BY DATE_FORMAT(l.timestamp, '%Y-%m-%d')
       ORDER BY DATE_FORMAT(l.timestamp, '%Y-%m-%d')`,
      [req.currentUser.sponsor_id],
    );
    const changesByDate = new Map(rows.map((row) => [row.date, row]));
    const lastDate = new Date(`${today}T00:00:00Z`);
    const week = Array.from({ length: 7 }, (_, index) => {
      const day = new Date(lastDate);
      day.setUTCDate(lastDate.getUTCDate() - 6 + index);
      const date = day.toISOString().slice(0, 10);
      const changes = changesByDate.get(date);
      return {
        date,
        gains: Number(changes?.gains ?? 0),
        losses: Number(changes?.losses ?? 0),
      };
    });
    return res.json(week);
  } catch (error) {
    console.error('Sponsor weekly point history lookup failed:', error.message);
    return res.status(500).json({ message: 'Unable to load weekly sponsor point changes.' });
  }
});

// Full audit backlog for the sponsor's own point rules. Joining through the
// rule's sponsor_id prevents transactions made by another sponsor from leaking
// into this organization's dashboard when a driver has multiple affiliations.
app.get('/api/sponsor/points/transactions', requireRole('sponsor'), async (req, res) => {
  try {
    const [rows] = await pool.execute(
      `SELECT l.log_id AS id,
              CONCAT(driver.first_name, ' ', driver.last_name) AS driverName,
              COALESCE(NULLIF(l.comment, ''), r.description) AS label,
              r.pt_value AS amount,
              DATE_FORMAT(l.timestamp, '%b %e, %Y') AS date
       FROM point_audit_log l
       JOIN sponsor_rules r ON r.rule_id = l.sponsor_rule_id
       JOIN users driver ON driver.user_id = l.affected_user_id
       WHERE r.sponsor_id = ?
       ORDER BY l.timestamp DESC, l.log_id DESC`,
      [req.currentUser.sponsor_id],
    );
    return res.json({
      entries: rows.map((entry) => ({ ...entry, amount: Number(entry.amount) })),
    });
  } catch (error) {
    console.error('Sponsor point transaction backlog lookup failed:', error.message);
    return res.status(500).json({ message: 'Unable to load point transactions.' });
  }
});

app.get('/api/admin/reports/sales/options', requireAdmin, async (req, res) => {
  const { sponsorId = 'all' } = req.query;
  const parsedSponsorId = typeof sponsorId === 'string' && /^\d+$/.test(sponsorId) ? Number(sponsorId) : null;
  if (sponsorId !== 'all' && (!Number.isSafeInteger(parsedSponsorId) || parsedSponsorId < 1)) {
    return res.status(400).json({ message: 'Choose a valid sponsor.' });
  }

  try {
    const [sponsors] = await pool.execute(
      'SELECT sponsor_id AS id, name FROM sponsors ORDER BY name, sponsor_id',
    );
    let drivers = [];
    if (sponsorId !== 'all') {
      const [rows] = await pool.execute(
        `SELECT DISTINCT u.user_id AS id, CONCAT(u.first_name, ' ', u.last_name) AS name
         FROM driver_applications a
         JOIN users u ON u.user_id = a.driver_user_id
         WHERE a.sponsor_id = ? AND a.status = 'approved' AND u.role = 'driver'
         ORDER BY u.last_name, u.first_name, u.user_id`,
        [parsedSponsorId],
      );
      drivers = rows;
    }
    return res.json({ sponsors, drivers });
  } catch (error) {
    console.error('Sales report filter lookup failed:', error.message);
    return res.status(500).json({ message: 'Unable to load sales report filters.' });
  }
});

app.get('/api/admin/reports/sales', requireAdmin, async (req, res) => {
  const {
    startDate,
    endDate,
    reportType = 'sponsor',
    sponsorId = 'all',
    driverId = 'all',
    view = 'summary',
  } = req.query;
  const isValidDate = (value) => {
    if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
    const date = new Date(`${value}T00:00:00Z`);
    return !Number.isNaN(date.getTime()) && date.toISOString().slice(0, 10) === value;
  };
  if (!isValidDate(startDate) || !isValidDate(endDate) || startDate > endDate) {
    return res.status(400).json({ message: 'Choose a valid date range.' });
  }
  if (!['sponsor', 'driver'].includes(reportType) || !['summary', 'detailed'].includes(view)) {
    return res.status(400).json({ message: 'Choose a valid report and view.' });
  }
  const parsedSponsorId = typeof sponsorId === 'string' && /^\d+$/.test(sponsorId) ? Number(sponsorId) : null;
  if (sponsorId !== 'all' && (!Number.isSafeInteger(parsedSponsorId) || parsedSponsorId < 1)) {
    return res.status(400).json({ message: 'Choose a valid sponsor.' });
  }
  const parsedDriverId = typeof driverId === 'string' && /^\d+$/.test(driverId) ? Number(driverId) : null;
  const driverFilterActive = reportType === 'driver' && sponsorId !== 'all' && driverId !== 'all';
  if (driverFilterActive && (!Number.isSafeInteger(parsedDriverId) || parsedDriverId < 1)) {
    return res.status(400).json({ message: 'Choose a valid driver.' });
  }

  const conditions = [
    'o.created_at >= ?',
    'o.created_at < DATE_ADD(?, INTERVAL 1 DAY)',
    "o.status <> 'canceled'",
  ];
  const params = [startDate, endDate];
  if (sponsorId !== 'all') {
    conditions.push('o.sponsor_id = ?');
    params.push(parsedSponsorId);
  }
  if (driverFilterActive) {
    conditions.push('o.driver_user_id = ?');
    params.push(parsedDriverId);
  }

  const where = conditions.join(' AND ');
  let query;
  if (view === 'detailed') {
    query = `SELECT o.order_id AS orderId,
                    DATE_FORMAT(o.created_at, '%Y-%m-%d') AS saleDate,
                    u.user_id AS driverId,
                    CONCAT(u.first_name, ' ', u.last_name) AS driverName,
                    s.sponsor_id AS sponsorId,
                    s.name AS sponsorName,
                    o.product_title AS productTitle,
                    o.unit_price AS amount,
                    o.point_cost AS pointCost,
                    o.status
             FROM orders o
             JOIN users u ON u.user_id = o.driver_user_id
             JOIN sponsors s ON s.sponsor_id = o.sponsor_id
             WHERE ${where}
             ORDER BY o.created_at DESC, o.order_id DESC`;
  } else if (reportType === 'sponsor') {
    query = `SELECT s.sponsor_id AS sponsorId,
                    s.name AS sponsorName,
                    COUNT(*) AS orderCount,
                    SUM(o.unit_price) AS salesTotal,
                    SUM(o.point_cost) AS pointsRedeemed
             FROM orders o
             JOIN sponsors s ON s.sponsor_id = o.sponsor_id
             WHERE ${where}
             GROUP BY s.sponsor_id, s.name
             ORDER BY salesTotal DESC, s.name`;
  } else {
    query = `SELECT u.user_id AS driverId,
                    CONCAT(u.first_name, ' ', u.last_name) AS driverName,
                    GROUP_CONCAT(DISTINCT s.name ORDER BY s.name SEPARATOR ', ') AS sponsorName,
                    COUNT(*) AS orderCount,
                    SUM(o.unit_price) AS salesTotal,
                    SUM(o.point_cost) AS pointsRedeemed
             FROM orders o
             JOIN users u ON u.user_id = o.driver_user_id
             JOIN sponsors s ON s.sponsor_id = o.sponsor_id
             WHERE ${where}
             GROUP BY u.user_id, u.first_name, u.last_name
             ORDER BY salesTotal DESC, u.last_name, u.first_name`;
  }

  try {
    const [rows] = await pool.execute(query, params);
    return res.json({
      entries: rows.map((row) => ({
        ...row,
        ...(row.orderId !== undefined ? { orderId: Number(row.orderId) } : {}),
        ...(row.driverId !== undefined ? { driverId: Number(row.driverId) } : {}),
        ...(row.sponsorId !== undefined ? { sponsorId: Number(row.sponsorId) } : {}),
        ...(row.orderCount !== undefined ? { orderCount: Number(row.orderCount) } : {}),
        ...(row.amount !== undefined ? { amount: Number(row.amount) } : {}),
        ...(row.pointCost !== undefined ? { pointCost: Number(row.pointCost) } : {}),
        ...(row.salesTotal !== undefined ? { salesTotal: Number(row.salesTotal) } : {}),
        ...(row.pointsRedeemed !== undefined ? { pointsRedeemed: Number(row.pointsRedeemed) } : {}),
      })),
    });
  } catch (error) {
    console.error('Sales report lookup failed:', error.message);
    return res.status(500).json({ message: 'Unable to load the sales report.' });
  }
});

const isCalendarDate = (value) => {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const date = new Date(`${value}T00:00:00Z`);
  return !Number.isNaN(date.getTime()) && date.toISOString().slice(0, 10) === value;
};

// What each sponsor owes for its drivers' purchases in a date range (story
// 21122): every order that wasn't canceled, grouped by the sponsor whose
// catalog it came from. The amount due is the dollar price copied onto each
// order at checkout. Totals are summed in cents so they don't drift.
app.get('/api/admin/reports/sponsor-billing', requireAdmin, async (req, res) => {
  const { startDate, endDate } = req.query;
  if (!isCalendarDate(startDate) || !isCalendarDate(endDate) || startDate > endDate) {
    return res.status(400).json({ message: 'Choose a valid date range.' });
  }
  try {
    const [rows] = await pool.execute(
      `SELECT o.order_id, o.created_at, o.status, o.sponsor_id, s.name AS sponsor_name,
              d.user_id AS driver_id,
              o.product_title, o.unit_price, o.point_cost,
              d.first_name AS driver_first_name, d.last_name AS driver_last_name, d.email AS driver_email
       FROM orders o
       JOIN sponsors s ON s.sponsor_id = o.sponsor_id
       JOIN users d ON d.user_id = o.driver_user_id
       WHERE o.status <> 'canceled'
         AND o.created_at >= ? AND o.created_at < DATE_ADD(?, INTERVAL 1 DAY)
       ORDER BY s.name, o.created_at DESC, o.order_id DESC`,
      [startDate, endDate],
    );

    const purchases = rows.map((row) => ({
      orderId: Number(row.order_id),
      createdAt: row.created_at,
      status: row.status,
      sponsorId: Number(row.sponsor_id),
      sponsorName: row.sponsor_name,
      driverId: Number(row.driver_id) || null,
      driverName: `${row.driver_first_name || ''} ${row.driver_last_name || ''}`.trim() || row.driver_email,
      productTitle: row.product_title,
      unitPrice: Number(row.unit_price),
      pointCost: Number(row.point_cost),
    }));

    const bySponsor = new Map();
    for (const purchase of purchases) {
      const entry = bySponsor.get(purchase.sponsorId) || {
        sponsorId: purchase.sponsorId, sponsorName: purchase.sponsorName, orderCount: 0, pointsRedeemed: 0, cents: 0,
      };
      entry.orderCount += 1;
      entry.pointsRedeemed += purchase.pointCost;
      entry.cents += Math.round(purchase.unitPrice * 100);
      bySponsor.set(purchase.sponsorId, entry);
    }
    const sponsors = [...bySponsor.values()].map(({ cents, ...entry }) => ({ ...entry, amountDue: cents / 100 }));
    const totalCents = sponsors.reduce((sum, entry) => sum + Math.round(entry.amountDue * 100), 0);

    return res.json({
      sponsors,
      purchases,
      totals: {
        orderCount: purchases.length,
        pointsRedeemed: sponsors.reduce((sum, entry) => sum + entry.pointsRedeemed, 0),
        amountDue: totalCents / 100,
      },
    });
  } catch (error) {
    console.error('Sponsor billing report failed:', error.message);
    return res.status(500).json({ message: 'Unable to build the sponsor billing report.' });
  }
});

app.get('/api/reports/sponsor-points', requireRole('admin', 'sponsor'), async (req, res) => {
  const { startDate, endDate, driverId = 'all' } = req.query;
  const isValidDate = (value) => {
    if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
    const date = new Date(`${value}T00:00:00Z`);
    return !Number.isNaN(date.getTime()) && date.toISOString().slice(0, 10) === value;
  };
  if (!isValidDate(startDate) || !isValidDate(endDate) || startDate > endDate) {
    return res.status(400).json({ message: 'Choose a valid date range.' });
  }
  const parsedDriverId = typeof driverId === 'string' && /^\d+$/.test(driverId) ? Number(driverId) : null;
  if (driverId !== 'all' && (!Number.isSafeInteger(parsedDriverId) || parsedDriverId < 1)) {
    return res.status(400).json({ message: 'Choose a valid driver.' });
  }

  const conditions = ['l.timestamp >= ?', 'l.timestamp < DATE_ADD(?, INTERVAL 1 DAY)'];
  const params = [startDate, endDate];
  if (driverId !== 'all') {
    conditions.push('u.user_id = ?');
    params.push(parsedDriverId);
  }
  if (req.currentUser.role === 'sponsor') {
    conditions.push(`EXISTS (
      SELECT 1 FROM driver_applications a
      WHERE a.driver_user_id = u.user_id AND a.sponsor_id = ? AND a.status = 'approved'
    )`);
    params.push(req.currentUser.sponsor_id);
  }

  try {
    const [rows] = await pool.execute(
      `SELECT u.user_id AS driverId,
              CONCAT(u.first_name, ' ', u.last_name) AS driverName,
              COALESCE(balance.total_points, 0) AS totalPoints,
              r.pt_value AS pointChange,
              DATE_FORMAT(l.timestamp, '%Y-%m-%d') AS changeDate,
              CONCAT(actor.first_name, ' ', actor.last_name) AS sponsorName,
              COALESCE(NULLIF(l.comment, ''), NULLIF(r.description, ''), 'Unspecified') AS reason
       FROM point_audit_log l
       JOIN users u ON u.user_id = l.affected_user_id AND u.role = 'driver'
       JOIN sponsor_rules r ON r.rule_id = l.sponsor_rule_id
       JOIN users actor ON actor.user_id = l.actor_id
       LEFT JOIN (
         SELECT l.affected_user_id, SUM(r.pt_value) AS total_points
         FROM point_audit_log l
         JOIN sponsor_rules r ON r.rule_id = l.sponsor_rule_id
         GROUP BY l.affected_user_id
       ) balance ON balance.affected_user_id = u.user_id
       WHERE ${conditions.join(' AND ')}
       ORDER BY l.timestamp DESC, l.log_id DESC`,
      params,
    );
    return res.json({
      entries: rows.map((row) => ({
        ...row,
        driverId: Number(row.driverId),
        totalPoints: Number(row.totalPoints),
        pointChange: Number(row.pointChange),
      })),
    });
  } catch (error) {
    console.error('Sponsor point report lookup failed:', error.message);
    return res.status(500).json({ message: 'Unable to load the sponsor point report.' });
  }
});

app.get('/api/reports/audit-log', requireRole('admin', 'sponsor'), async (req, res) => {
  const { startDate, endDate, category, sponsorId = 'all' } = req.query;
  const isValidDate = (value) => {
    if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
    const date = new Date(`${value}T00:00:00Z`);
    return !Number.isNaN(date.getTime()) && date.toISOString().slice(0, 10) === value;
  };
  const categories = ['driver_application', 'point_change', 'password_change', 'login_attempt'];
  if (!isValidDate(startDate) || !isValidDate(endDate) || startDate > endDate) {
    return res.status(400).json({ message: 'Choose a valid date range.' });
  }
  if (!categories.includes(category)) {
    return res.status(400).json({ message: 'Choose a valid audit log category.' });
  }
  const parsedSponsorId = typeof sponsorId === 'string' && /^\d+$/.test(sponsorId) ? Number(sponsorId) : null;
  if (req.currentUser.role === 'admin' && sponsorId !== 'all' &&
      (!Number.isSafeInteger(parsedSponsorId) || parsedSponsorId < 1)) {
    return res.status(400).json({ message: 'Choose a valid sponsor.' });
  }

  const params = [startDate, endDate, category];
  let sponsorCondition = '';
  if (req.currentUser.role === 'sponsor') {
    sponsorCondition = `AND (
         (events.category = 'driver_application' AND events.sponsor_id = ?)
         OR (events.category = 'point_change' AND events.sponsor_id = ? AND EXISTS (
           SELECT 1 FROM driver_applications a
           WHERE a.driver_user_id = events.driver_id
             AND a.sponsor_id = ? AND a.status = 'approved'
         ))
         OR (events.category IN ('password_change', 'login_attempt') AND EXISTS (
           SELECT 1 FROM driver_applications a
           WHERE a.driver_user_id = events.driver_id
             AND a.sponsor_id = ? AND a.status = 'approved'
         ))
       )`;
    params.push(
      req.currentUser.sponsor_id,
      req.currentUser.sponsor_id,
      req.currentUser.sponsor_id,
      req.currentUser.sponsor_id,
    );
  } else if (sponsorId !== 'all') {
    sponsorCondition = `AND (
         events.sponsor_id = ?
         OR (events.category IN ('password_change', 'login_attempt') AND EXISTS (
           SELECT 1 FROM driver_applications a
           WHERE a.driver_user_id = events.driver_id
             AND a.sponsor_id = ? AND a.status = 'approved'
         ))
       )`;
    params.push(parsedSponsorId, parsedSponsorId);
  }

  try {
    const [rows] = await pool.execute(
      `SELECT events.category, DATE_FORMAT(events.occurred_at, '%Y-%m-%d %H:%i:%s') AS date,
              sponsors.name AS sponsorName,
              events.sponsorUserName,
              CONCAT(driver.first_name, ' ', driver.last_name) AS driverName,
              COALESCE(NULLIF(CONCAT(driver.first_name, ' ', driver.last_name), ' '),
                       driver.email, events.username, 'Unknown user') AS userName,
              events.driver_id AS driverId, events.status, events.points, events.reason,
              events.username, events.change_type AS changeType, events.success
       FROM (
         SELECT 'driver_application' AS category, a.decided_at AS occurred_at, a.sponsor_id,
                NULL AS sponsorUserName, a.driver_user_id AS driver_id, a.status,
                NULL AS points, NULL AS reason,
                NULL AS username, NULL AS change_type, NULL AS success
         FROM driver_applications a
         WHERE a.status IN ('approved', 'rejected') AND a.decided_at IS NOT NULL
         UNION ALL
         SELECT e.category, e.occurred_at, e.sponsor_id, NULL AS sponsorUserName,
                e.affected_user_id AS driver_id, e.status, NULL AS points, e.reason,
                e.username, e.change_type, e.success
         FROM audit_events e
         WHERE e.category IN ('password_change', 'login_attempt')
         UNION ALL
         SELECT 'point_change' AS category, l.timestamp AS occurred_at, r.sponsor_id,
                CONCAT(actor.first_name, ' ', actor.last_name) AS sponsorUserName,
                l.affected_user_id AS driver_id, NULL AS status, r.pt_value AS points,
                COALESCE(NULLIF(l.comment, ''), NULLIF(r.description, ''), 'Unspecified') AS reason,
                NULL AS username, NULL AS change_type, NULL AS success
         FROM point_audit_log l
         JOIN sponsor_rules r ON r.rule_id = l.sponsor_rule_id
         JOIN users actor ON actor.user_id = l.actor_id
       ) events
       LEFT JOIN users driver ON driver.user_id = events.driver_id
       LEFT JOIN sponsors ON sponsors.sponsor_id = events.sponsor_id
       WHERE events.occurred_at >= ?
         AND events.occurred_at < DATE_ADD(?, INTERVAL 1 DAY)
         AND events.category = ?
         ${sponsorCondition}
       ORDER BY events.occurred_at DESC`,
      [params[0], params[1], params[2], ...params.slice(3)],
    );
    return res.json({
      entries: rows.map((row) => ({
        ...row,
        driverId: row.driverId == null ? null : Number(row.driverId),
        points: row.points === null ? null : Number(row.points),
        success: row.success === null ? null : Number(row.success) === 1,
      })),
    });
  } catch (error) {
    console.error('Audit log report lookup failed:', error.message);
    return res.status(500).json({ message: 'Unable to load the audit log report.' });
  }
});

app.post('/api/point-change-reports', requireRole('driver', 'sponsor'), async (req, res) => {
  const pointLogId = Number(req.body?.pointLogId);
  const details = typeof req.body?.details === 'string' ? req.body.details.trim() : '';
  if (!Number.isSafeInteger(pointLogId) || pointLogId < 1) {
    return res.status(400).json({ message: 'Choose a valid point change.' });
  }
  if (!details || details.length > 1000) {
    return res.status(400).json({ message: 'Explain what looks suspicious (up to 1000 characters).' });
  }

  try {
    const [entries] = await pool.execute(
      `SELECT l.log_id, l.affected_user_id, r.description, r.pt_value
       FROM point_audit_log l
       JOIN sponsor_rules r ON r.rule_id = l.sponsor_rule_id
       WHERE l.log_id = ?`,
      [pointLogId],
    );
    const entry = entries[0];
    if (!entry) return res.status(404).json({ message: 'That point change could not be found.' });

    if (req.currentUser.role === 'driver' && Number(entry.affected_user_id) !== Number(req.currentUser.user_id)) {
      return res.status(403).json({ message: 'You can only report changes to your own points.' });
    }
    if (req.currentUser.role === 'sponsor') {
      const [approved] = await pool.execute(
        "SELECT application_id FROM driver_applications WHERE driver_user_id = ? AND sponsor_id = ? AND status = 'approved'",
        [entry.affected_user_id, req.currentUser.sponsor_id],
      );
      if (!approved[0]) return res.status(403).json({ message: 'This driver is not in your sponsor program.' });
    }

    const [result] = await pool.execute(
      `INSERT INTO point_change_reports
         (reporter_id, reporter_role, point_log_id, affected_user_id, description, pt_value, details)
       VALUES (?, ?, ?, ?, ?, ?, ?)`,
      [
        req.currentUser.user_id,
        req.currentUser.role,
        entry.log_id,
        entry.affected_user_id,
        entry.description || 'Point adjustment',
        entry.pt_value,
        details,
      ],
    );
    return res.status(201).json({ reportId: result.insertId });
  } catch (error) {
    if (error.code === 'ER_DUP_ENTRY') {
      return res.status(409).json({ message: 'You have already reported this point change.' });
    }
    console.error('Point-change report submission failed:', error.message);
    return res.status(500).json({ message: 'Unable to submit your report.' });
  }
});

// A sponsor applies one of its own point rules to a driver in its program,
// which writes the point_audit_log row the driver's point charts read. The
// sponsor comes from the session; the rule supplies the amount and reason so
// neither is trusted from the client.
app.post('/api/points/apply', requireRole('sponsor'), async (req, res) => {
  const driverUserId = Number(req.body?.driverUserId);
  const ruleId = Number(req.body?.ruleId);
  const comment = typeof req.body?.comment === 'string' ? req.body.comment.trim() : '';
  if (!Number.isSafeInteger(driverUserId) || driverUserId < 1) {
    return res.status(400).json({ message: 'Choose a valid driver.' });
  }
  if (!Number.isSafeInteger(ruleId) || ruleId < 1) {
    return res.status(400).json({ message: 'Choose a point rule.' });
  }
  if (comment.length > 45) {
    return res.status(400).json({ message: 'Comment must be 45 characters or fewer.' });
  }

  try {
    const [rules] = await pool.execute(
      'SELECT rule_id, sponsor_id, pt_value, description FROM sponsor_rules WHERE rule_id = ?',
      [ruleId],
    );
    if (!rules[0]) return res.status(404).json({ message: 'No point rule found with that id.' });
    if (Number(rules[0].sponsor_id) !== Number(req.currentUser.sponsor_id)) {
      return res.status(403).json({ message: 'This point rule belongs to a different sponsor.' });
    }

    const [approved] = await pool.execute(
      "SELECT application_id FROM driver_applications WHERE driver_user_id = ? AND sponsor_id = ? AND status = 'approved'",
      [driverUserId, req.currentUser.sponsor_id],
    );
    if (!approved[0]) return res.status(403).json({ message: 'This driver is not in your sponsor program.' });

    const [result] = await pool.execute(
      `INSERT INTO point_audit_log (actor_id, sponsor_rule_id, affected_user_id, timestamp, comment)
       VALUES (?, ?, ?, CURDATE(), ?)`,
      [req.currentUser.user_id, ruleId, driverUserId, comment || null],
    );
    return res.status(201).json({
      log_id: result.insertId,
      driver_user_id: driverUserId,
      rule_id: ruleId,
      reason: rules[0].description,
      change_amount: Number(rules[0].pt_value),
    });
  } catch (error) {
    console.error('Point rule apply failed:', error.message);
    return res.status(500).json({ message: 'Unable to apply the point rule.' });
  }
});

app.get('/api/driver/shipping-address', requireRole('driver'), async (req, res) => {
  try {
    const [rows] = await pool.execute(
      `SELECT shipping_address, shipping_city, shipping_state, shipping_postal_code, shipping_country
        FROM users u WHERE u.user_id = ?`,
      [req.currentUser.user_id],
    );
    if (!rows[0]) return res.status(404).json({ message: 'Driver account not found.' });
    return res.json({
      address: {
        streetAddress: rows[0].shipping_address || '',
        city: rows[0].shipping_city || '',
        state: rows[0].shipping_state || '',
        zipCode: rows[0].shipping_postal_code || '',
        country: rows[0].shipping_country || '',
      },
    });
  } catch (error) {
    console.error('Shipping address lookup failed:', error.message);
    return res.status(500).json({ message: 'Unable to load your shipping address.' });
  }
});

app.put('/api/driver/shipping-address', requireRole('driver'), async (req, res) => {
  const fields = {
    streetAddress: req.body?.streetAddress,
    city: req.body?.city,
    state: req.body?.state,
    zipCode: req.body?.zipCode,
    country: req.body?.country,
  };
  const lengths = { streetAddress: 255, city: 100, state: 100, zipCode: 20, country: 100 };
  for (const [field, value] of Object.entries(fields)) {
    if (typeof value !== 'string' || value.trim().length > lengths[field]) {
      return res.status(400).json({ message: 'Enter a valid shipping address.' });
    }
  }
  if (!fields.streetAddress.trim() || !fields.city.trim() || !fields.zipCode.trim() || !fields.country.trim()) {
    return res.status(400).json({ message: 'Street address, city, ZIP code, and country are required.' });
  }

  try {
    await pool.execute(
      `UPDATE users
       SET shipping_address = ?, shipping_city = ?, shipping_state = ?, shipping_postal_code = ?, shipping_country = ?
       WHERE user_id = ?`,
      [fields.streetAddress.trim(), fields.city.trim(), fields.state.trim(), fields.zipCode.trim(), fields.country.trim(), req.currentUser.user_id],
    );
    return res.json({
      address: {
        streetAddress: fields.streetAddress.trim(),
        city: fields.city.trim(),
        state: fields.state.trim(),
        zipCode: fields.zipCode.trim(),
        country: fields.country.trim(),
      },
    });
  } catch (error) {
    console.error('Shipping address update failed:', error.message);
    return res.status(500).json({ message: 'Unable to save your shipping address.' });
  }
});

// Dashboard data for the signed-in user. Sponsor applications determine the
// driver's affiliations. The balance and recent updates come from the point log.
app.get('/api/driver', async (req, res) => {
  if (!req.session.userId) return res.status(401).json({ message: 'Not authenticated.' });

  try {
    const [users] = await pool.execute(
      'SELECT user_id, first_name, last_name, created_at FROM users WHERE user_id = ?',
      [req.session.userId],
    );
    if (!users[0]) return res.status(401).json({ message: 'Session expired.' });

    const [sponsors] = await pool.execute(
      `SELECT s.sponsor_id AS id, s.name, s.point_conversion_rate AS pointConversionRate,
              (SELECT COALESCE(SUM(r.pt_value), 0)
               FROM point_audit_log l
               JOIN sponsor_rules r ON r.rule_id = l.sponsor_rule_id
               WHERE l.affected_user_id = ? AND r.sponsor_id = s.sponsor_id)
              - (SELECT COALESCE(SUM(o.point_cost), 0)
                 FROM orders o
                 WHERE o.driver_user_id = ? AND o.sponsor_id = s.sponsor_id AND o.status <> 'canceled') AS points
       FROM driver_applications a
       JOIN sponsors s ON s.sponsor_id = a.sponsor_id
       WHERE a.driver_user_id = ? AND a.status = 'approved'
       ORDER BY a.decided_at DESC`,
      [req.session.userId, req.session.userId, req.session.userId],
    );

    const [recent] = await pool.execute(
      `SELECT l.log_id, COALESCE(NULLIF(l.comment, ''), r.description) AS description,
              r.pt_value, s.name AS sponsor_name, DATE_FORMAT(l.timestamp, '%b %e, %Y') AS date
       FROM point_audit_log l
       JOIN sponsor_rules r ON r.rule_id = l.sponsor_rule_id
       JOIN sponsors s ON s.sponsor_id = r.sponsor_id
       WHERE l.affected_user_id = ?
       ORDER BY l.timestamp DESC, l.log_id DESC
       LIMIT 5`,
      [req.session.userId],
    );

    const balanceNotifications = recent.map((entry) => ({
      id: entry.log_id,
      label: entry.description || 'Unspecified',
      sponsorName: entry.sponsor_name,
      date: entry.date,
      amount: Number(entry.pt_value),
    }));

    return res.json({
      id: users[0].user_id,
      name: `${users[0].first_name} ${users[0].last_name}`.trim(),
      dateJoined: users[0].created_at,
      sponsorName: sponsors.map((sponsor) => sponsor.name).join(', '),
      sponsors: sponsors.map((sponsor) => ({
        ...sponsor,
        points: Number(sponsor.points || 0),
        pointConversionRate: sponsor.pointConversionRate == null ? null : Number(sponsor.pointConversionRate),
      })),
      points: sponsors.reduce((total, sponsor) => total + Number(sponsor.points || 0), 0),
      balanceNotifications,
      recentPurchases: [],
    });
  } catch (error) {
    console.error('Driver dashboard lookup failed:', error.message);
    return res.status(500).json({ message: 'Unable to load your dashboard.' });
  }
});

app.get('/api/driver/notifications', requireRole('driver'), async (req, res) => {
  try {
    const [rows] = await pool.execute(
      `SELECT n.notification_id AS id, n.notification_type AS type, n.created_at AS createdAt,
              n.reason AS reason, n.suspended_until AS suspendedUntil,
              s.name AS sponsorName
       FROM driver_notifications n
       JOIN sponsors s ON s.sponsor_id = n.sponsor_id
       WHERE n.driver_user_id = ?
         AND n.read_at IS NULL
       ORDER BY n.created_at DESC, n.notification_id DESC`,
      [req.currentUser.user_id],
    );
    return res.json({ notifications: rows });
  } catch (error) {
    console.error('Driver notification lookup failed:', error.message);
    return res.status(500).json({ message: 'Unable to load your notifications.' });
  }
});

app.patch('/api/driver/notifications/:notificationId/read', requireRole('driver'), async (req, res) => {
  const notificationId = parseId(req.params.notificationId);
  if (!notificationId) return res.status(400).json({ message: 'Invalid notification.' });
  try {
    const [result] = await pool.execute(
      'UPDATE driver_notifications SET read_at = NOW() WHERE notification_id = ? AND driver_user_id = ? AND read_at IS NULL',
      [notificationId, req.currentUser.user_id],
    );
    if (!result.affectedRows) return res.status(404).json({ message: 'Notification not found.' });
    return res.status(204).end();
  } catch (error) {
    console.error('Driver notification update failed:', error.message);
    return res.status(500).json({ message: 'Unable to update your notification.' });
  }
});

app.get('/api/driver/notification-preferences', requireRole('driver'), async (req, res) => {
  try {
    const [rows] = await pool.execute(
      'SELECT point_changes, order_alerts, sponsor_messages FROM driver_notification_preferences WHERE driver_user_id = ?',
      [req.currentUser.user_id],
    );
    const preferences = rows[0];
    return res.json({ preferences: {
      pointAlerts: preferences ? Boolean(preferences.point_changes) : true,
      orderAlerts: preferences ? Boolean(preferences.order_alerts) : true,
      sponsorAlerts: preferences ? Boolean(preferences.sponsor_messages) : true,
    } });
  } catch (error) {
    console.error('Notification preferences lookup failed:', error.message);
    return res.status(500).json({ message: 'Unable to load notification preferences.' });
  }
});

app.put('/api/driver/notification-preferences', requireRole('driver'), async (req, res) => {
  const { pointAlerts, orderAlerts, sponsorAlerts } = req.body || {};
  if ([pointAlerts, orderAlerts, sponsorAlerts].some((value) => typeof value !== 'boolean')) {
    return res.status(400).json({ message: 'Choose on or off for each notification preference.' });
  }
  try {
    await pool.execute(
      `INSERT INTO driver_notification_preferences
         (driver_user_id, point_changes, order_alerts, sponsor_messages)
       VALUES (?, ?, ?, ?)
       ON DUPLICATE KEY UPDATE
         point_changes = VALUES(point_changes),
         order_alerts = VALUES(order_alerts),
         sponsor_messages = VALUES(sponsor_messages)`,
      [req.currentUser.user_id, pointAlerts, orderAlerts, sponsorAlerts],
    );
    return res.json({ preferences: { pointAlerts, orderAlerts, sponsorAlerts } });
  } catch (error) {
    console.error('Notification preferences update failed:', error.message);
    return res.status(500).json({ message: 'Unable to save notification preferences.' });
  }
});

// Product catalog. Products come from the Fake Store API (fakeStore.js) into
// cached_products; each sponsor picks its own subset into sponsor_catalog
// (backend/db/migrations/005_catalog_tables.sql). Browsing reads the cache and
// refetches the provider's list once the cache is older than the TTL; the
// one-product live check re-fetches before checkout.
const CATALOG_CACHE_TTL_SECONDS = Number(process.env.CATALOG_CACHE_TTL_MINUTES || 15) * 60;
const CATALOG_UNAVAILABLE = 'The product catalog is unavailable right now. Please try again in a few minutes.';

const parseId = (value) => {
  const id = Number(value);
  return Number.isSafeInteger(id) && id >= 1 && id <= 2147483647 ? id : null;
};

// Missing or blank means "no tag" (null); anything else must be a short string.
const parseCategoryTag = (value) => {
  if (value === undefined || value === null) return { categoryTag: null };
  if (typeof value !== 'string') return { error: 'Category tag must be text.' };
  const categoryTag = value.trim();
  if (categoryTag.length > 100) return { error: 'Category tag must be 100 characters or fewer.' };
  return { categoryTag: categoryTag || null };
};

const escapeLike = (text) => text.replace(/[\\%_]/g, (character) => `\\${character}`);

// point_conversion_rate is dollars per point. toFixed trims float noise so a
// $1.10 item at $0.10/pt is 11 points, not 12.
const pointCost = (price, pointConversionRate) => {
  const rate = Number(pointConversionRate);
  return rate > 0 ? Math.ceil(Number((Number(price) / rate).toFixed(6))) : null;
};

// Points a driver can spend with one sponsor: what that sponsor's rules
// awarded minus the driver's orders with it that weren't canceled. Takes the
// pool or a transaction connection, so checkout reads it inside its lock.
const driverSponsorBalance = async (executor, driverUserId, sponsorId) => {
  const [[balance]] = await executor.execute(
    `SELECT (SELECT COALESCE(SUM(r.pt_value), 0)
             FROM point_audit_log l
             JOIN sponsor_rules r ON r.rule_id = l.sponsor_rule_id
             WHERE l.affected_user_id = ? AND r.sponsor_id = ?)
          - (SELECT COALESCE(SUM(o.point_cost), 0)
             FROM orders o
             WHERE o.driver_user_id = ? AND o.sponsor_id = ? AND o.status <> 'canceled') AS points`,
    [driverUserId, sponsorId, driverUserId, sponsorId],
  );
  return Number(balance?.points || 0);
};

const catalogProduct = (row) => ({
  productId: row.product_id,
  title: row.title,
  price: Number(row.price),
  description: row.description,
  category: row.category,
  imageUrl: row.image_url,
});

const sponsorCatalogProduct = (row, pointConversionRate) => ({
  ...catalogProduct(row),
  categoryTag: row.category_tag ?? null,
  displayCategory: row.category_tag || row.category,
  pointCost: pointCost(row.price, pointConversionRate),
});

const upsertCachedProducts = async (products) => {
  if (!products.length) return;
  await pool.execute(
    `INSERT INTO cached_products (product_id, title, price, description, category, image_url, fetched_at)
     VALUES ${products.map(() => '(?, ?, ?, ?, ?, ?, NOW())').join(', ')}
     ON DUPLICATE KEY UPDATE title = VALUES(title), price = VALUES(price), description = VALUES(description),
       category = VALUES(category), image_url = VALUES(image_url), fetched_at = VALUES(fetched_at)`,
    products.flatMap((product) => [
      product.productId, product.title, product.price, product.description, product.category, product.imageUrl,
    ]),
  );
};

// Refetches the provider's product list when the last full refresh is older
// than the TTL. If the provider is down but an older copy exists, that copy is
// served and { stale: true } is returned; with nothing cached it throws.
const refreshCatalogCacheIfStale = async () => {
  const [[cache]] = await pool.execute(
    `SELECT COUNT(*) AS product_count, TIMESTAMPDIFF(SECOND, MAX(fetched_at), NOW()) AS age_seconds
     FROM cached_products`,
  );
  const cachedCount = Number(cache.product_count);
  if (cachedCount > 0 && Number(cache.age_seconds) < CATALOG_CACHE_TTL_SECONDS) return { stale: false };
  try {
    await upsertCachedProducts(await fetchProducts());
    return { stale: false };
  } catch (error) {
    if (!(error instanceof CatalogProviderError) || cachedCount === 0) throw error;
    console.error('Catalog refresh failed, serving cached products:', error.message);
    return { stale: true };
  }
};

const sendCatalogError = (res, error, context, message) => {
  console.error(`${context}:`, error.message);
  if (error instanceof CatalogProviderError) {
    return res.status(502).json({ message: CATALOG_UNAVAILABLE, code: 'CATALOG_UNAVAILABLE' });
  }
  return res.status(500).json({ message });
};

// Admins see any sponsor's catalog, sponsors only their own organization's,
// and drivers only the catalogs of sponsors that approved them.
const canViewSponsorCatalog = async (user, sponsorId) => {
  if (user.role === 'admin') return true;
  if (user.role === 'sponsor') return Number(user.sponsor_id) === sponsorId;
  const [approved] = await pool.execute(
    "SELECT application_id FROM driver_applications WHERE driver_user_id = ? AND sponsor_id = ? AND status = 'approved'",
    [user.user_id, sponsorId],
  );
  return Boolean(approved[0]);
};

const requireCatalogViewer = async (req, res, next) => {
  const sponsorId = parseId(req.params.sponsorId);
  if (!sponsorId) return res.status(400).json({ message: 'Invalid sponsor organization.' });
  try {
    if (!(await canViewSponsorCatalog(req.currentUser, sponsorId))) {
      return res.status(403).json({ message: 'You do not have access to this sponsor\'s catalog.' });
    }
    req.catalogSponsorId = sponsorId;
    return next();
  } catch (error) {
    console.error('Catalog authorization failed:', error.message);
    return res.status(500).json({ message: 'Unable to authorize this request.' });
  }
};

// Curation is limited to the sponsor's own organization. The sponsor in the URL
// is checked against the session, the same way application decisions are.
const requireOwnCatalog = (req, res, next) => {
  const sponsorId = parseId(req.params.sponsorId);
  if (!sponsorId) return res.status(400).json({ message: 'Invalid sponsor organization.' });
  if (sponsorId !== Number(req.currentUser.sponsor_id)) {
    return res.status(403).json({ message: 'This catalog belongs to a different sponsor.' });
  }
  req.catalogSponsorId = sponsorId;
  return next();
};

// The full provider product set, so a sponsor can choose what to offer. Each
// product says whether it's already in the signed-in sponsor's catalog.
app.get('/api/catalog/products', requireRole('sponsor', 'admin'), async (req, res) => {
  const search = typeof req.query.search === 'string' ? req.query.search.trim() : '';
  const category = typeof req.query.category === 'string' ? req.query.category.trim() : '';
  if (search.length > 100 || category.length > 100) {
    return res.status(400).json({ message: 'Search and category must be 100 characters or fewer.' });
  }

  try {
    const { stale } = await refreshCatalogCacheIfStale();
    const filters = [];
    const params = [req.currentUser.sponsor_id ?? null];
    if (search) {
      filters.push('(p.title LIKE ? OR p.description LIKE ?)');
      params.push(`%${escapeLike(search)}%`, `%${escapeLike(search)}%`);
    }
    if (category) {
      filters.push('p.category = ?');
      params.push(category);
    }
    const [rows] = await pool.execute(
      `SELECT p.product_id, p.title, p.price, p.description, p.category, p.image_url,
              sc.category_tag, sc.product_id IS NOT NULL AS in_catalog
       FROM cached_products p
       LEFT JOIN sponsor_catalog sc ON sc.product_id = p.product_id AND sc.sponsor_id = ?
       ${filters.length ? `WHERE ${filters.join(' AND ')}` : ''}
       ORDER BY p.category, p.product_id`,
      params,
    );
    const [categories] = await pool.execute('SELECT DISTINCT category FROM cached_products ORDER BY category');
    return res.json({
      products: rows.map((row) => ({
        ...catalogProduct(row),
        inCatalog: Boolean(Number(row.in_catalog)),
        categoryTag: row.category_tag ?? null,
      })),
      categories: categories.map((row) => row.category),
      stale,
    });
  } catch (error) {
    return sendCatalogError(res, error, 'Catalog product list failed', 'Unable to load catalog products.');
  }
});

// One sponsor's catalog. Drivers with more than one sponsor call this once per
// sponsor; the sponsor always comes from the URL and is checked against the
// session, so a driver never sees products their sponsor didn't select.
app.get('/api/sponsors/:sponsorId/catalog', requireRole('driver', 'sponsor', 'admin'), requireCatalogViewer, async (req, res) => {
  try {
    const [sponsors] = await pool.execute(
      'SELECT sponsor_id, name, point_conversion_rate FROM sponsors WHERE sponsor_id = ?',
      [req.catalogSponsorId],
    );
    if (!sponsors[0]) return res.status(404).json({ message: 'Sponsor organization not found.' });

    const { stale } = await refreshCatalogCacheIfStale();
    const [rows] = await pool.execute(
      `SELECT p.product_id, p.title, p.price, p.description, p.category, p.image_url, sc.category_tag, sc.stock_quantity
       FROM sponsor_catalog sc
       JOIN cached_products p ON p.product_id = sc.product_id
       JOIN sponsors s ON s.sponsor_id = sc.sponsor_id
       WHERE sc.sponsor_id = ?
       ORDER BY COALESCE(sc.category_tag, p.category), p.title`,
      [req.catalogSponsorId],
    );
    const pointBalance = req.currentUser.role === 'driver'
      ? await driverSponsorBalance(pool, req.currentUser.user_id, req.catalogSponsorId)
      : null;
    return res.json({
      sponsorId: sponsors[0].sponsor_id,
      sponsorName: sponsors[0].name,
      pointConversionRate: Number(sponsors[0].point_conversion_rate),
      pointBalance,
      products: rows.map((row) => ({
        ...sponsorCatalogProduct(row, sponsors[0].point_conversion_rate),
        stockQuantity: row.stock_quantity == null ? null : Number(row.stock_quantity),
      })),
      stale,
    });
  } catch (error) {
    return sendCatalogError(res, error, 'Sponsor catalog lookup failed', 'Unable to load this catalog.');
  }
});

app.post('/api/sponsors/:sponsorId/catalog', requireRole('sponsor'), requireOwnCatalog, async (req, res) => {
  const productId = parseId(req.body?.productId);
  const { categoryTag, error: tagError } = parseCategoryTag(req.body?.categoryTag);
  if (!productId) return res.status(400).json({ message: 'Choose a valid product.' });
  if (tagError) return res.status(400).json({ message: tagError });

  try {
    await refreshCatalogCacheIfStale();
    const [products] = await pool.execute(
      `SELECT p.product_id, p.title, p.price, p.description, p.category, p.image_url
       FROM cached_products p WHERE p.product_id = ?`,
      [productId],
    );
    if (!products[0]) return res.status(404).json({ message: 'No product found with that id.' });

    await pool.execute(
      'INSERT INTO sponsor_catalog (sponsor_id, product_id, category_tag) VALUES (?, ?, ?)',
      [req.catalogSponsorId, productId, categoryTag],
    );
    return res.status(201).json({ product: { ...catalogProduct(products[0]), categoryTag } });
  } catch (error) {
    if (error.code === 'ER_DUP_ENTRY') return res.status(409).json({ message: 'That product is already in your catalog.' });
    return sendCatalogError(res, error, 'Catalog product add failed', 'Unable to add the product to your catalog.');
  }
});

app.patch('/api/sponsors/:sponsorId/catalog/:productId', requireRole('sponsor'), requireOwnCatalog, async (req, res) => {
  const productId = parseId(req.params.productId);
  const updatesCategory = Object.hasOwn(req.body || {}, 'categoryTag');
  const updatesStock = Object.hasOwn(req.body || {}, 'stockQuantity');
  const { categoryTag, error: tagError } = parseCategoryTag(req.body?.categoryTag);
  const stockQuantity = req.body?.stockQuantity;
  if (!productId) return res.status(400).json({ message: 'Choose a valid product.' });
  if (!updatesCategory && !updatesStock) return res.status(400).json({ message: 'Provide a category tag or stock quantity.' });
  if (updatesCategory && tagError) return res.status(400).json({ message: tagError });
  if (updatesStock && stockQuantity !== null && (!Number.isSafeInteger(stockQuantity) || stockQuantity < 0)) {
    return res.status(400).json({ message: 'Stock quantity must be a non-negative whole number or blank.' });
  }

  try {
    const assignments = [];
    const params = [];
    if (updatesCategory) {
      assignments.push('category_tag = ?');
      params.push(categoryTag);
    }
    if (updatesStock) {
      assignments.push('stock_quantity = ?');
      params.push(stockQuantity);
    }
    params.push(req.catalogSponsorId, productId);
    const [result] = await pool.execute(
      `UPDATE sponsor_catalog SET ${assignments.join(', ')} WHERE sponsor_id = ? AND product_id = ?`,
      params,
    );
    if (!result.affectedRows) return res.status(404).json({ message: 'That product is not in your catalog.' });
    return res.json({ productId, ...(updatesCategory && { categoryTag }), ...(updatesStock && { stockQuantity }) });
  } catch (error) {
    console.error('Catalog tag update failed:', error.message);
    return res.status(500).json({ message: 'Unable to save the category tag.' });
  }
});

app.delete('/api/sponsors/:sponsorId/catalog/:productId', requireRole('sponsor'), requireOwnCatalog, async (req, res) => {
  const productId = parseId(req.params.productId);
  if (!productId) return res.status(400).json({ message: 'Choose a valid product.' });

  try {
    const [result] = await pool.execute(
      'DELETE FROM sponsor_catalog WHERE sponsor_id = ? AND product_id = ?',
      [req.catalogSponsorId, productId],
    );
    if (!result.affectedRows) return res.status(404).json({ message: 'That product is not in your catalog.' });
    return res.status(204).end();
  } catch (error) {
    console.error('Catalog product removal failed:', error.message);
    return res.status(500).json({ message: 'Unable to remove the product from your catalog.' });
  }
});

// Re-fetches one catalog product from the provider instead of trusting the
// cache, for checkout to call right before it charges points. The cached row
// is updated, but not its fetched_at: that tracks the last full list refresh.
app.get('/api/sponsors/:sponsorId/catalog/:productId/live', requireRole('driver', 'sponsor', 'admin'), requireCatalogViewer, async (req, res) => {
  const productId = parseId(req.params.productId);
  if (!productId) return res.status(400).json({ message: 'Choose a valid product.' });

  try {
    const [rows] = await pool.execute(
      `SELECT p.product_id, p.title, p.price, p.description, p.category, p.image_url, sc.category_tag,
              s.point_conversion_rate
       FROM sponsor_catalog sc
       JOIN cached_products p ON p.product_id = sc.product_id
       JOIN sponsors s ON s.sponsor_id = sc.sponsor_id
       WHERE sc.sponsor_id = ? AND sc.product_id = ?`,
      [req.catalogSponsorId, productId],
    );
    if (!rows[0]) return res.status(404).json({ message: 'That product is not in this sponsor\'s catalog.' });

    const live = await fetchProduct(productId);
    if (!live) {
      return res.json({ available: false, cachedPrice: Number(rows[0].price), product: null, priceChanged: false });
    }
    await pool.execute(
      `UPDATE cached_products SET title = ?, price = ?, description = ?, category = ?, image_url = ?
       WHERE product_id = ?`,
      [live.title, live.price, live.description, live.category, live.imageUrl, productId],
    );
    const product = sponsorCatalogProduct({
      product_id: live.productId,
      title: live.title,
      price: live.price,
      description: live.description,
      category: live.category,
      image_url: live.imageUrl,
      category_tag: rows[0].category_tag,
    }, rows[0].point_conversion_rate);
    return res.json({
      available: true,
      cachedPrice: Number(rows[0].price),
      priceChanged: Number(rows[0].price) !== live.price,
      product,
    });
  } catch (error) {
    return sendCatalogError(res, error, 'Live product check failed', 'Unable to confirm this product right now.');
  }
});

// Orders are expected to arrive within this many business days (Mon-Fri) of
// being placed (story 24839). It's an estimate shown to the driver, not a
// tracked carrier date.
const DELIVERY_BUSINESS_DAYS = 5;
const estimatedDeliveryDate = (createdAt) => {
  const date = new Date(createdAt);
  if (Number.isNaN(date.getTime())) return null;
  let added = 0;
  while (added < DELIVERY_BUSINESS_DAYS) {
    date.setUTCDate(date.getUTCDate() + 1);
    const weekday = date.getUTCDay();
    if (weekday !== 0 && weekday !== 6) added += 1;
  }
  return date.toISOString().slice(0, 10);
};

const orderSummary = (row) => ({
  orderId: Number(row.order_id),
  sponsorId: Number(row.sponsor_id),
  sponsorName: row.sponsor_name,
  productId: Number(row.product_id),
  productTitle: row.product_title,
  unitPrice: Number(row.unit_price),
  pointCost: Number(row.point_cost),
  status: row.status,
  createdAt: row.created_at,
  estimatedDelivery: row.status === 'canceled' ? null : estimatedDeliveryDate(row.created_at),
});

// Redeems one item from a sponsor's catalog with a driver's points, for the
// driver's own checkout or a sponsor ordering on the driver's behalf. The price
// is re-fetched live and must match the point cost that was confirmed;
// otherwise nothing is charged and the new cost is returned so it can be
// confirmed again. Stock and balance are checked inside a transaction holding
// the driver's row lock, so two checkouts at once can't spend the same points
// or the last unit twice. Returns the HTTP status and body to send.
// `onBehalfOf` is the driver's name when a sponsor is ordering, used to word
// the shortfall message.
const placeOrder = async ({ driverId, sponsorId, productId, expectedPointCost, onBehalfOf = null }) => {
  const [catalogRows] = await pool.execute(
    `SELECT s.name AS sponsor_name, s.point_conversion_rate
     FROM sponsor_catalog sc
     JOIN sponsors s ON s.sponsor_id = sc.sponsor_id
     WHERE sc.sponsor_id = ? AND sc.product_id = ?`,
    [sponsorId, productId],
  );
  if (!catalogRows[0]) return { status: 404, body: { message: 'That product is not in this sponsor\'s catalog.' } };
  const { sponsor_name: sponsorName, point_conversion_rate: rate } = catalogRows[0];

  const [addressRows] = await pool.execute(
    `SELECT shipping_address, shipping_city, shipping_state, shipping_postal_code, shipping_country
     FROM users u WHERE u.user_id = ?`,
    [driverId],
  );
  const address = addressRows[0];
  if (!address?.shipping_address || !address.shipping_city || !address.shipping_postal_code || !address.shipping_country) {
    return {
      status: 400,
      body: {
        message: onBehalfOf
          ? `${onBehalfOf} hasn't saved a shipping address yet, so this order can't be shipped.`
          : 'Save a shipping address before placing an order.',
        code: 'ADDRESS_REQUIRED',
      },
    };
  }

  const live = await fetchProduct(productId);
  if (!live) {
    return { status: 409, body: { message: 'This item is no longer available.', code: 'PRODUCT_UNAVAILABLE' } };
  }
  await pool.execute(
    `UPDATE cached_products SET title = ?, price = ?, description = ?, category = ?, image_url = ?
     WHERE product_id = ?`,
    [live.title, live.price, live.description, live.category, live.imageUrl, productId],
  );
  const cost = pointCost(live.price, rate);
  if (cost === null) {
    return { status: 409, body: { message: 'This sponsor has not set a point value yet.', code: 'PRICE_UNAVAILABLE' } };
  }
  if (cost !== expectedPointCost) {
    return {
      status: 409,
      body: {
        message: `The price changed to ${cost.toLocaleString('en-US')} points. Review the new cost and confirm again.`,
        code: 'PRICE_CHANGED',
        pointCost: cost,
        price: live.price,
      },
    };
  }

  let connection;
  try {
    connection = await pool.getConnection();
    await connection.beginTransaction();
    await connection.execute('SELECT user_id FROM users WHERE user_id = ? FOR UPDATE', [driverId]);

    const [stockRows] = await connection.execute(
      'SELECT stock_quantity FROM sponsor_catalog WHERE sponsor_id = ? AND product_id = ? FOR UPDATE',
      [sponsorId, productId],
    );
    if (!stockRows[0]) {
      await connection.rollback();
      return { status: 404, body: { message: 'That product is not in this sponsor\'s catalog.' } };
    }
    const stock = stockRows[0].stock_quantity;
    if (stock !== null && Number(stock) < 1) {
      await connection.rollback();
      return { status: 409, body: { message: 'This item is out of stock.', code: 'OUT_OF_STOCK' } };
    }

    const balance = await driverSponsorBalance(connection, driverId, sponsorId);
    if (cost > balance) {
      await connection.rollback();
      const shortfall = (cost - balance).toLocaleString('en-US');
      return {
        status: 409,
        body: {
          message: onBehalfOf
            ? `${onBehalfOf} needs ${shortfall} more points for this item.`
            : `You need ${shortfall} more points to order this item.`,
          code: 'INSUFFICIENT_POINTS',
          pointBalance: balance,
          pointCost: cost,
        },
      };
    }

    if (stock !== null) {
      await connection.execute(
        'UPDATE sponsor_catalog SET stock_quantity = stock_quantity - 1 WHERE sponsor_id = ? AND product_id = ?',
        [sponsorId, productId],
      );
    }
    const [result] = await connection.execute(
      `INSERT INTO orders (driver_user_id, sponsor_id, product_id, product_title, unit_price, point_cost,
         shipping_address, shipping_city, shipping_state, shipping_postal_code, shipping_country)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [driverId, sponsorId, productId, live.title, live.price, cost, address.shipping_address,
        address.shipping_city, address.shipping_state || null, address.shipping_postal_code, address.shipping_country],
    );
    await connection.execute(
      `INSERT INTO driver_notifications (driver_user_id, sponsor_id, notification_type, reason)
       SELECT ?, ?, 'order_placed', ?
       WHERE COALESCE((SELECT order_alerts FROM driver_notification_preferences WHERE driver_user_id = ?), 1) = 1`,
      [driverId, sponsorId, `Order #${result.insertId}: ${live.title}`, driverId],
    );
    await connection.commit();

    return {
      status: 201,
      body: {
        order: orderSummary({
          order_id: result.insertId,
          sponsor_id: sponsorId,
          sponsor_name: sponsorName,
          product_id: productId,
          product_title: live.title,
          unit_price: live.price,
          point_cost: cost,
          status: 'pending',
          created_at: new Date().toISOString(),
        }),
        pointBalance: balance - cost,
        stockQuantity: stock === null ? null : Number(stock) - 1,
      },
    };
  } catch (error) {
    if (connection) {
      try {
        await connection.rollback();
      } catch {
        // The original error is the one worth reporting.
      }
    }
    throw error;
  } finally {
    connection?.release();
  }
};

const parseOrderRequest = (body) => ({
  productId: parseId(body?.productId),
  expectedPointCost: Number(body?.expectedPointCost),
});
const orderRequestError = ({ productId, expectedPointCost }) => {
  if (!productId) return 'Choose a product from a sponsor catalog.';
  if (!Number.isSafeInteger(expectedPointCost) || expectedPointCost < 0) return 'Confirm the item\'s point cost before ordering.';
  return null;
};

// A driver redeems one item from a sponsor catalog they belong to.
app.post('/api/orders', requireRole('driver'), async (req, res) => {
  const sponsorId = parseId(req.body?.sponsorId);
  const request = parseOrderRequest(req.body);
  if (!sponsorId) return res.status(400).json({ message: 'Choose a product from a sponsor catalog.' });
  const invalid = orderRequestError(request);
  if (invalid) return res.status(400).json({ message: invalid });

  try {
    if (!(await canViewSponsorCatalog(req.currentUser, sponsorId))) {
      return res.status(403).json({ message: 'You do not have access to this sponsor\'s catalog.' });
    }
    const { status, body } = await placeOrder({ driverId: req.currentUser.user_id, sponsorId, ...request });
    return res.status(status).json(body);
  } catch (error) {
    return sendCatalogError(res, error, 'Checkout failed', 'Unable to place this order.');
  }
});

// The sponsor's approved drivers it can order for (story 25021), with each
// driver's balance with this sponsor and whether they have a shipping address.
app.get('/api/sponsor/order-drivers', requireRole('sponsor'), async (req, res) => {
  const sponsorId = req.currentUser.sponsor_id;
  try {
    const [drivers] = await pool.execute(
      `SELECT u.user_id, u.first_name, u.last_name, u.email,
              (u.shipping_address IS NOT NULL AND u.shipping_address <> ''
               AND u.shipping_city IS NOT NULL AND u.shipping_city <> ''
               AND u.shipping_postal_code IS NOT NULL AND u.shipping_postal_code <> ''
               AND u.shipping_country IS NOT NULL AND u.shipping_country <> '') AS has_address
       FROM driver_applications a
       JOIN users u ON u.user_id = a.driver_user_id
       WHERE a.sponsor_id = ? AND a.status = 'approved' AND u.role = 'driver'
       ORDER BY u.last_name, u.first_name, u.user_id`,
      [sponsorId],
    );
    const withBalances = await Promise.all(drivers.map(async (driver) => ({
      id: Number(driver.user_id),
      name: `${driver.first_name || ''} ${driver.last_name || ''}`.trim() || driver.email,
      email: driver.email,
      hasShippingAddress: Boolean(Number(driver.has_address)),
      pointBalance: await driverSponsorBalance(pool, driver.user_id, sponsorId),
    })));
    return res.json({ drivers: withBalances });
  } catch (error) {
    console.error('Sponsor order driver lookup failed:', error.message);
    return res.status(500).json({ message: 'Unable to load your drivers.' });
  }
});

// A sponsor redeems an item from its own catalog for one of its approved
// drivers, spending that driver's points with this sponsor (story 25021).
app.post('/api/sponsor/orders', requireRole('sponsor'), async (req, res) => {
  const driverId = parseId(req.body?.driverId);
  const request = parseOrderRequest(req.body);
  if (!driverId) return res.status(400).json({ message: 'Choose the driver you are ordering for.' });
  const invalid = orderRequestError(request);
  if (invalid) return res.status(400).json({ message: invalid });

  const sponsorId = Number(req.currentUser.sponsor_id);
  try {
    const [drivers] = await pool.execute(
      `SELECT u.first_name, u.last_name, u.email
       FROM driver_applications a
       JOIN users u ON u.user_id = a.driver_user_id
       WHERE a.driver_user_id = ? AND a.sponsor_id = ? AND a.status = 'approved' AND u.role = 'driver'
       LIMIT 1`,
      [driverId, sponsorId],
    );
    if (!drivers[0]) return res.status(404).json({ message: 'That driver is not one of your approved drivers.' });
    const driverName = `${drivers[0].first_name || ''} ${drivers[0].last_name || ''}`.trim() || drivers[0].email;

    const { status, body } = await placeOrder({ driverId, sponsorId, ...request, onBehalfOf: driverName });
    return res.status(status).json(status === 201 ? { ...body, driver: { id: driverId, name: driverName } } : body);
  } catch (error) {

    return sendCatalogError(res, error, 'On-behalf checkout failed', 'Unable to place this order.');
  }
});

// The signed-in driver's orders across all sponsors, newest first.
app.get('/api/orders', requireRole('driver'), async (req, res) => {
  try {
    const [rows] = await pool.execute(
      `SELECT o.order_id, o.sponsor_id, s.name AS sponsor_name, o.product_id, o.product_title,
              o.unit_price, o.point_cost, o.status, o.created_at
       FROM orders o
       JOIN sponsors s ON s.sponsor_id = o.sponsor_id
       WHERE o.driver_user_id = ?
       ORDER BY o.created_at DESC, o.order_id DESC`,
      [req.currentUser.user_id],
    );
    return res.json({ orders: rows.map(orderSummary) });
  } catch (error) {
    console.error('Order history lookup failed:', error.message);
    return res.status(500).json({ message: 'Unable to load your orders.' });
  }
});

// Every order drivers placed from this sponsor's catalog, newest first, so the
// sponsor can see the points each purchase removed (story 23920). Canceled
// orders stay listed; their points were returned to the driver.
app.get('/api/sponsor/orders', requireRole('sponsor'), async (req, res) => {
  try {
    const [rows] = await pool.execute(
      `SELECT o.order_id, o.sponsor_id, s.name AS sponsor_name, o.product_id, o.product_title,
              o.unit_price, o.point_cost, o.status, o.created_at,
              o.driver_user_id, d.first_name AS driver_first_name, d.last_name AS driver_last_name,
              d.email AS driver_email
       FROM orders o
       JOIN sponsors s ON s.sponsor_id = o.sponsor_id
       JOIN users d ON d.user_id = o.driver_user_id
       WHERE o.sponsor_id = ?
       ORDER BY o.created_at DESC, o.order_id DESC`,
      [req.currentUser.sponsor_id],
    );
    return res.json({
      orders: rows.map((row) => ({
        ...orderSummary(row),
        driver: {
          id: Number(row.driver_user_id),
          name: `${row.driver_first_name || ''} ${row.driver_last_name || ''}`.trim() || row.driver_email,
          email: row.driver_email,
        },
      })),
    });
  } catch (error) {
    console.error('Sponsor order lookup failed:', error.message);
    return res.status(500).json({ message: 'Unable to load driver orders.' });
  }
});

app.post('/api/orders/:orderId/cancel', requireRole('driver'), async (req, res) => {
  const orderId = parseId(req.params.orderId);
  if (!orderId) return res.status(400).json({ message: 'Choose a valid order.' });

  let connection;
  try {
    connection = await pool.getConnection();
    await connection.beginTransaction();
    await connection.execute('SELECT user_id FROM users WHERE user_id = ? FOR UPDATE', [req.currentUser.user_id]);

    const [rows] = await connection.execute(
      `SELECT o.order_id, o.driver_user_id, o.sponsor_id, o.product_id, o.product_title, o.unit_price, o.point_cost,
          o.status, o.created_at, s.name AS sponsor_name
       FROM orders o JOIN sponsors s ON s.sponsor_id = o.sponsor_id
       WHERE o.order_id = ? AND o.driver_user_id = ? FOR UPDATE`,
      [orderId, req.currentUser.user_id],
    );
    const order = rows[0];
    if (!order) {
      await connection.rollback();
      return res.status(404).json({ message: 'Order not found.' });
    }
    if (order.status !== 'pending') {
      await connection.rollback();
      return res.status(409).json({ message: 'Only pending orders can be canceled.', code: 'ORDER_NOT_CANCELLABLE' });
    }

    await connection.execute(
      "UPDATE orders SET status = 'canceled' WHERE order_id = ? AND driver_user_id = ? AND status = 'pending'",
      [orderId, req.currentUser.user_id],
    );
    await connection.execute(
      'UPDATE sponsor_catalog SET stock_quantity = stock_quantity + 1 WHERE sponsor_id = ? AND product_id = ? AND stock_quantity IS NOT NULL',
      [order.sponsor_id, order.product_id],
    );
    const [[stock]] = await connection.execute(
      'SELECT stock_quantity FROM sponsor_catalog WHERE sponsor_id = ? AND product_id = ?',
      [order.sponsor_id, order.product_id],
    );
    const pointBalance = await driverSponsorBalance(connection, req.currentUser.user_id, order.sponsor_id);
    await connection.commit();

    return res.json({
      order: orderSummary({ ...order, status: 'canceled' }),
      pointBalance,
      stockQuantity: stock?.stock_quantity == null ? null : Number(stock.stock_quantity),
    });
  } catch (error) {
    if (connection) {
      try {
        await connection.rollback();
      } catch {
        // Keep the original error for the API response.
      }
    }
    console.error('Order cancellation failed:', error.message);
    return res.status(500).json({ message: 'Unable to cancel this order.' });
  } finally {
    connection?.release();
  }
});

// Sponsor bulk user upload. A sponsor submits a CSV of drivers and sponsor
// users for its own organization. Every row is normalized, then validated with
// the same rules as single account creation; if any row is invalid, nothing is
// written and every bad row is reported. Valid batches are inserted in one
// transaction. bcrypt at cost 12 takes ~0.25s per row and the Lambda timeout
// is 10s, which is what caps the batch size.
const BULK_UPLOAD_MAX_ROWS = 15;
const BULK_UPLOAD_COLUMNS = {
  email: 'email',
  firstname: 'firstName',
  lastname: 'lastName',
  role: 'role',
  password: 'password',
  sponsorid: 'sponsorId',
};
const BULK_UPLOAD_REQUIRED = ['email', 'firstName', 'lastName', 'role', 'password'];
const BULK_UPLOAD_HEADERS = { email: 'email', firstName: 'first_name', lastName: 'last_name', role: 'role', password: 'password' };

// Minimal RFC 4180 parsing: comma separated, double-quoted fields may contain
// commas and line breaks, "" inside quotes is a literal quote, CRLF or LF.
const parseCsv = (text) => {
  const records = [];
  let record = [];
  let field = '';
  let quoted = false;
  const input = text.replace(/^﻿/, '');
  for (let i = 0; i < input.length; i += 1) {
    const character = input[i];
    if (quoted) {
      if (character !== '"') field += character;
      else if (input[i + 1] === '"') {
        field += '"';
        i += 1;
      } else quoted = false;
    } else if (character === '"' && field === '') {
      quoted = true;
    } else if (character === ',') {
      record.push(field);
      field = '';
    } else if (character === '\n' || character === '\r') {
      if (character === '\r' && input[i + 1] === '\n') i += 1;
      record.push(field);
      records.push(record);
      record = [];
      field = '';
    } else {
      field += character;
    }
  }
  if (quoted) return { error: 'The file has a quoted value that is never closed.' };
  if (field !== '' || record.length) {
    record.push(field);
    records.push(record);
  }
  return { records };
};

// Uniform formatting for every row: values are trimmed and blank cells become
// NULL; emails and roles are lowercased; runs of spaces in names collapse.
// Passwords are kept exactly as typed (only a blank one becomes NULL), since
// silently changing a password would lock the user out.
const normalizeBulkUser = (values) => {
  const clean = (value) => {
    const trimmed = typeof value === 'string' ? value.trim() : '';
    return trimmed === '' ? null : trimmed;
  };
  const name = (value) => clean(value)?.replace(/\s+/g, ' ') ?? null;
  return {
    email: clean(values.email)?.toLowerCase() ?? null,
    firstName: name(values.firstName),
    lastName: name(values.lastName),
    role: clean(values.role)?.toLowerCase() ?? null,
    password: typeof values.password === 'string' && values.password.trim() !== '' ? values.password : null,
    sponsorId: clean(values.sponsorId),
  };
};

app.post('/api/sponsor/users/bulk', requireRole('sponsor'), async (req, res) => {
  const csv = req.body?.csv;
  if (typeof csv !== 'string' || !csv.trim()) {
    return res.status(400).json({ message: 'Upload a CSV file with a header row and at least one user.' });
  }

  const { records, error: parseError } = parseCsv(csv);
  if (parseError) return res.status(400).json({ message: parseError });

  const header = records[0].map((name) => name.trim().toLowerCase().replace(/[\s_-]/g, ''));
  // Blank header cells (e.g. trailing commas from a spreadsheet export) are ignored.
  const unknown = records[0].filter((name, index) => header[index] && !BULK_UPLOAD_COLUMNS[header[index]]);
  const fields = header.map((name) => BULK_UPLOAD_COLUMNS[name]);
  const missing = BULK_UPLOAD_REQUIRED.filter((field) => !fields.includes(field));
  if (unknown.length || missing.length) {
    return res.status(400).json({
      message: [
        missing.length && `Missing column(s): ${missing.map((field) => BULK_UPLOAD_HEADERS[field]).join(', ')}.`,
        unknown.length && `Unknown column(s): ${unknown.join(', ')}.`,
        'Expected columns: email, first_name, last_name, role, password (sponsor_id optional).',
      ].filter(Boolean).join(' '),
    });
  }

  // Row numbers match the spreadsheet: the header is row 1. Blank lines are skipped.
  const rows = records
    .map((values, index) => ({ row: index + 1, values }))
    .slice(1)
    .filter(({ values }) => values.some((value) => value.trim() !== ''))
    .map(({ row, values }) => ({
      row,
      user: normalizeBulkUser(Object.fromEntries(fields.map((field, index) => [field, values[index]]))),
    }));
  if (!rows.length) return res.status(400).json({ message: 'The file has no users in it.' });
  if (rows.length > BULK_UPLOAD_MAX_ROWS) {
    return res.status(400).json({ message: `Upload at most ${BULK_UPLOAD_MAX_ROWS} users at a time (this file has ${rows.length}).` });
  }

  const sponsorId = Number(req.currentUser.sponsor_id);
  const errors = [];
  const seenEmails = new Set();
  for (const { row, user } of rows) {
    const rowError = newUserError(user, ['driver', 'sponsor']);
    if (rowError) errors.push({ row, email: user.email, message: rowError });
    else if (user.sponsorId !== null && Number(user.sponsorId) !== sponsorId) {
      errors.push({ row, email: user.email, message: 'Users can only be added to your own sponsor organization.' });
    } else if (seenEmails.has(user.email)) {
      errors.push({ row, email: user.email, message: 'This email appears more than once in the file.' });
    }
    if (user.email) seenEmails.add(user.email);
  }

  try {
    const emails = [...seenEmails];
    if (emails.length) {
      const [existing] = await pool.execute(
        `SELECT email FROM users WHERE email IN (${emails.map(() => '?').join(', ')})`,
        emails,
      );
      const taken = new Set(existing.map((user) => user.email.toLowerCase()));
      for (const { row, user } of rows) {
        if (taken.has(user.email) && !errors.some((error) => error.row === row)) {
          errors.push({ row, email: user.email, message: 'An account with this email already exists.' });
        }
      }
    }
    if (errors.length) {
      return res.status(400).json({
        message: 'No users were created. Fix the rows below and upload the file again.',
        errors: errors.sort((left, right) => left.row - right.row),
      });
    }

    const hashed = [];
    for (const { row, user } of rows) hashed.push({ row, user, passwordHash: await hashPassword(user.password) });

    const connection = await pool.getConnection();
    const created = [];
    try {
      await connection.beginTransaction();
      for (const { row, user, passwordHash } of hashed) {
        const [result] = await connection.execute(
          `INSERT INTO users (email, password_hash, role, first_name, last_name, sponsor_id, created_at)
           VALUES (?, ?, ?, ?, ?, ?, NOW())`,
          [user.email, passwordHash, user.role, user.firstName, user.lastName, user.role === 'sponsor' ? sponsorId : null],
        );
        // Drivers join the uploading sponsor's program the same way an approved
        // application would leave them.
        if (user.role === 'driver') {
          await connection.execute(
            "INSERT INTO driver_applications (driver_user_id, sponsor_id, status, decided_at) VALUES (?, ?, 'approved', NOW())",
            [result.insertId, sponsorId],
          );
        }
        created.push({ row, id: result.insertId, email: user.email, role: user.role, firstName: user.firstName, lastName: user.lastName });
      }
      await connection.commit();
    } catch (error) {
      await connection.rollback();
      throw error;
    } finally {
      connection.release();
    }
    return res.status(201).json({ created, count: created.length });
  } catch (error) {
    if (error.code === 'ER_DUP_ENTRY') {
      return res.status(409).json({ message: 'One of these emails was registered while uploading. No users were created; please upload again.' });
    }
    console.error('Bulk user upload failed:', error.message);
    return res.status(500).json({ message: 'Unable to create these users. No users were created.' });
  }
});

app.post('/api/admin/bulk-import/record', requireAdmin, express.json({ limit: Number.MAX_SAFE_INTEGER }), async (req, res) => {
  const record = req.body?.record;
  if (typeof record !== 'string' || !record.trim() || /[\r\n]/.test(record)) {
    return res.status(400).json({ message: 'Provide one non-empty record.' });
  }
  const rawFields = record.replace(/^\uFEFF/, '').split('|');
  const fields = rawFields.map((field) => field.trim());
  const [type, organization, firstName, lastName, rawEmail, pointsText = '', reason = ''] = fields;
  const password = rawFields[7] ?? '';
  if (!['O', 'D', 'S'].includes(type)) return res.status(400).json({ message: 'Type must be O, D, or S.' });
  if (!organization) return res.status(400).json({ message: 'Organization name is required.' });
  if (type === 'O' && fields.length !== 2) return res.status(400).json({ message: 'Organization records must have only a type and organization name.' });
  if (type !== 'O' && (fields.length < 5 || fields.length > 8 || !firstName || !lastName || !validEmail(rawEmail))) {
    return res.status(400).json({ message: 'Provide organization, first name, last name, and a valid email address.' });
  }
  const hasPoints = pointsText !== '';
  if (type === 'D' && hasPoints && (!/^-?\d+$/.test(pointsText) || !Number.isSafeInteger(Number(pointsText)) || Number(pointsText) < -2147483648 || Number(pointsText) > 2147483647)) {
    return res.status(400).json({ message: 'Points must be a whole number in the supported range.' });
  }
  if (type === 'D' && hasPoints && !reason) {
    return res.status(400).json({ message: 'Points require a reason.' });
  }
  if (type === 'D' && !hasPoints && reason) return res.status(400).json({ message: 'A points reason requires points.' });

  let connection;
  try {
    connection = await pool.getConnection();
    await connection.beginTransaction();
    const [organizations] = await connection.execute('SELECT sponsor_id FROM sponsors WHERE LOWER(name) = LOWER(?) LIMIT 1', [organization]);
    if (type === 'O') {
      if (organizations.length) throw Object.assign(new Error('Organization already exists.'), { importError: true });
      await connection.execute('INSERT INTO sponsors (name, point_conversion_rate) VALUES (?, ?)', [organization, 0.01]);
      await connection.commit();
      return res.status(201).json({ type, organization });
    }
    if (!organizations.length) throw Object.assign(new Error('Organization does not exist.'), { importError: true });
    const sponsorId = organizations[0].sponsor_id;
    const email = rawEmail.toLowerCase();
    const role = type === 'D' ? 'driver' : 'sponsor';
    const [existing] = await connection.execute('SELECT user_id, role, sponsor_id FROM users WHERE email = ? LIMIT 1', [email]);
    let userId = existing[0]?.user_id;
    if (existing[0] && existing[0].role !== role) throw Object.assign(new Error('Email belongs to a different account type.'), { importError: true });
    if (role === 'sponsor' && existing[0]?.sponsor_id && Number(existing[0].sponsor_id) !== Number(sponsorId)) {
      throw Object.assign(new Error('Sponsor user belongs to another organization.'), { importError: true });
    }
    if (!userId) {
      const error = newUserError({ email, password, firstName, lastName, role }, ['driver', 'sponsor']);
      if (error) throw Object.assign(new Error(error), { importError: true });
      const [created] = await connection.execute(
        'INSERT INTO users (email, password_hash, role, first_name, last_name, sponsor_id, created_at) VALUES (?, ?, ?, ?, ?, ?, NOW())',
        [email, await hashPassword(password), role, firstName, lastName, role === 'sponsor' ? sponsorId : null],
      );
      userId = created.insertId;
    } else if (role === 'sponsor' && !existing[0].sponsor_id) {
      await connection.execute('UPDATE users SET sponsor_id = ? WHERE user_id = ? AND role = ?', [sponsorId, userId, 'sponsor']);
    }
    if (role === 'driver') {
      const [applications] = await connection.execute("SELECT application_id, status FROM driver_applications WHERE driver_user_id = ? AND sponsor_id = ? AND status IN ('pending', 'approved') ORDER BY status = 'approved' DESC, application_id DESC LIMIT 1 FOR UPDATE", [userId, sponsorId]);
      if (!applications.length) {
        await connection.execute("INSERT INTO driver_applications (driver_user_id, sponsor_id, status, decided_at) VALUES (?, ?, 'approved', NOW())", [userId, sponsorId]);
      } else if (applications[0].status === 'pending') {
        await connection.execute("UPDATE driver_applications SET status = 'approved', decided_at = NOW() WHERE application_id = ? AND status = 'pending'", [applications[0].application_id]);
      }
      if (hasPoints) {
        const [rule] = await connection.execute("INSERT INTO sponsor_rules (sponsor_id, pt_value, description, frequency) VALUES (?, ?, ?, 'one-time')", [sponsorId, Number(pointsText), reason]);
        await connection.execute('INSERT INTO point_audit_log (actor_id, sponsor_rule_id, affected_user_id, timestamp, comment) VALUES (?, ?, ?, CURDATE(), ?)', [req.session.userId, rule.insertId, userId, reason]);
      }
    }
    await connection.commit();
    return res.status(200).json({ type, email, created: !existing.length, warning: type === 'S' && (hasPoints || reason) ? 'Points and reason ignored for sponsor users.' : null });
  } catch (error) {
    if (connection) await connection.rollback();
    if (error.importError) return res.status(400).json({ message: error.message });
    if (error.code === 'ER_DUP_ENTRY') return res.status(409).json({ message: 'This record conflicts with an existing account or organization.' });
    console.error('Admin bulk import failed:', error.message);
    return res.status(500).json({ message: 'Unable to process this record.' });
  } finally {
    connection?.release();
  }
});

// Vitest imports the app and drives it with Supertest, so it must not bind a port.
if (!isLambda && !process.env.VITEST) {
  app.listen(PORT, () => {
    console.log(`Driver dashboard API running on http://localhost:${PORT}`);
  });
}

export { app };
