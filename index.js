const express = require('express');
const { Pool } = require('pg');
const cors = require('cors');
const bcrypt = require('bcryptjs');
const jwt = require('jsonwebtoken');

const app = express();
app.use(cors());
app.use(express.json());

const JWT_SECRET = 'ntpc_secret_2025';

// PostgreSQL connection
const pool = new Pool({
  connectionString: process.env.DATABASE_URL,
  ssl: process.env.NODE_ENV === 'production' ? { rejectUnauthorized: false } : false
});

// Create tables
const initDB = async () => {
  try {
    await pool.query(`
      CREATE TABLE IF NOT EXISTS users (
        id SERIAL PRIMARY KEY,
        employee_id VARCHAR(50) UNIQUE NOT NULL,
        password VARCHAR(200) NOT NULL,
        role VARCHAR(20) DEFAULT 'user'
      )
    `);
    await pool.query(`
      CREATE TABLE IF NOT EXISTS assets (
        id SERIAL PRIMARY KEY,
        category VARCHAR(100),
        item VARCHAR(100),
        total INTEGER,
        instock INTEGER,
        used INTEGER,
        damaged INTEGER,
        location VARCHAR(200),
        purchase_date DATE,
        warranty_expiry DATE,
        created_at TIMESTAMP DEFAULT NOW()
      )
    `);
    await pool.query(`
      CREATE TABLE IF NOT EXISTS asset_requests (
        id SERIAL PRIMARY KEY,
        employee_id VARCHAR(50),
        asset_id INTEGER,
        reason TEXT,
        status VARCHAR(20) DEFAULT 'pending',
        created_at TIMESTAMP DEFAULT NOW()
      )
    `);
    await pool.query(`
      CREATE TABLE IF NOT EXISTS audit_log (
        id SERIAL PRIMARY KEY,
        action VARCHAR(100),
        details TEXT,
        employee_id VARCHAR(50),
        created_at TIMESTAMP DEFAULT NOW()
      )
    `);

    // Default admin
    const adminExists = await pool.query(`SELECT * FROM users WHERE employee_id = 'NTPC001'`);
    if (adminExists.rows.length === 0) {
      const hashed = await bcrypt.hash('ntpc@1234', 10);
      await pool.query(`INSERT INTO users (employee_id, password, role) VALUES ('NTPC001', $1, 'admin')`, [hashed]);
    }
    console.log('Database ready!');
  } catch (err) {
    console.log('DB Error:', err.message);
  }
};
initDB();

// Middleware - verify JWT
const verifyToken = (req, res, next) => {
  const token = req.headers['authorization'];
  if (!token) return res.status(401).json({ error: 'No token' });
  try {
    const decoded = jwt.verify(token, JWT_SECRET);
    req.user = decoded;
    next();
  } catch {
    res.status(401).json({ error: 'Invalid token' });
  }
};

const isAdmin = (req, res, next) => {
  if (req.user.role !== 'admin') return res.status(403).json({ error: 'Admin only' });
  next();
};

// Audit log helper
const logAction = async (action, details, employeeId) => {
  try {
    await pool.query(`INSERT INTO audit_log (action, details, employee_id) VALUES ($1, $2, $3)`, [action, details, employeeId]);
  } catch (err) { console.log(err); }
};

// ===== AUTH ROUTES =====
app.post('/login', async (req, res) => {
  const { employeeId, password } = req.body;
  try {
    const result = await pool.query(`SELECT * FROM users WHERE employee_id = $1`, [employeeId]);
    if (result.rows.length === 0) return res.json({ success: false });
    const valid = await bcrypt.compare(password, result.rows[0].password);
    if (!valid) return res.json({ success: false });
    const token = jwt.sign({ employeeId, role: result.rows[0].role }, JWT_SECRET, { expiresIn: '8h' });
    res.json({ success: true, token, role: result.rows[0].role });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

app.post('/reset-password', async (req, res) => {
  const { employeeId, newPassword } = req.body;
  try {
    const check = await pool.query(`SELECT * FROM users WHERE employee_id = $1`, [employeeId]);
    if (check.rows.length === 0) return res.json({ success: false, message: 'Employee ID not found!' });
    const hashed = await bcrypt.hash(newPassword, 10);
    await pool.query(`UPDATE users SET password = $1 WHERE employee_id = $2`, [hashed, employeeId]);
    res.json({ success: true });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

app.post('/change-password', verifyToken, async (req, res) => {
  const { oldPassword, newPassword } = req.body;
  try {
    const result = await pool.query(`SELECT * FROM users WHERE employee_id = $1`, [req.user.employeeId]);
    const valid = await bcrypt.compare(oldPassword, result.rows[0].password);
    if (!valid) return res.json({ success: false, message: 'Current password incorrect!' });
    const hashed = await bcrypt.hash(newPassword, 10);
    await pool.query(`UPDATE users SET password = $1 WHERE employee_id = $2`, [hashed, req.user.employeeId]);
    res.json({ success: true });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// ===== ASSETS ROUTES =====
app.get('/assets', verifyToken, async (req, res) => {
  try {
    const result = await pool.query(`SELECT * FROM assets ORDER BY created_at DESC`);
    res.json(result.rows);
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

app.post('/assets', verifyToken, isAdmin, async (req, res) => {
  const { category, item, total, instock, used, damaged, location, purchase_date, warranty_expiry } = req.body;
  try {
    await pool.query(
      `INSERT INTO assets (category, item, total, instock, used, damaged, location, purchase_date, warranty_expiry) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9)`,
      [category, item, total, instock, used, damaged, location, purchase_date || null, warranty_expiry || null]
    );
    await logAction('Add Asset', `${category} - ${item}`, req.user.employeeId);
    res.json({ success: true });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

app.put('/assets/:id', verifyToken, isAdmin, async (req, res) => {
  const { category, item, total, instock, used, damaged, location, purchase_date, warranty_expiry } = req.body;
  try {
    await pool.query(
      `UPDATE assets SET category=$1, item=$2, total=$3, instock=$4, used=$5, damaged=$6, location=$7, purchase_date=$8, warranty_expiry=$9 WHERE id=$10`,
      [category, item, total, instock, used, damaged, location, purchase_date || null, warranty_expiry || null, req.params.id]
    );
    await logAction('Edit Asset', `${category} - ${item}`, req.user.employeeId);
    res.json({ success: true });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

app.delete('/assets/:id', verifyToken, isAdmin, async (req, res) => {
  try {
    const asset = await pool.query(`SELECT * FROM assets WHERE id = $1`, [req.params.id]);
    await pool.query(`DELETE FROM assets WHERE id = $1`, [req.params.id]);
    await logAction('Delete Asset', asset.rows[0]?.category, req.user.employeeId);
    res.json({ success: true });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// ===== USER ROUTES =====
app.get('/admin/users', verifyToken, isAdmin, async (req, res) => {
  try {
    const result = await pool.query(`SELECT id, employee_id, role FROM users`);
    res.json(result.rows);
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

app.post('/admin/add-user', verifyToken, isAdmin, async (req, res) => {
  const { employeeId, password } = req.body;
  try {
    const check = await pool.query(`SELECT * FROM users WHERE employee_id = $1`, [employeeId]);
    if (check.rows.length > 0) return res.json({ success: false, message: 'Employee ID already exists!' });
    const hashed = await bcrypt.hash(password, 10);
    await pool.query(`INSERT INTO users (employee_id, password, role) VALUES ($1, $2, 'user')`, [employeeId, hashed]);
    await logAction('Add User', employeeId, req.user.employeeId);
    res.json({ success: true });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

app.delete('/admin/users/:id', verifyToken, isAdmin, async (req, res) => {
  try {
    const user = await pool.query(`SELECT * FROM users WHERE id = $1`, [req.params.id]);
    await pool.query(`DELETE FROM users WHERE id = $1`, [req.params.id]);
    await logAction('Delete User', user.rows[0]?.employee_id, req.user.employeeId);
    res.json({ success: true });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// ===== AUDIT LOG =====
app.get('/audit-log', verifyToken, isAdmin, async (req, res) => {
  try {
    const result = await pool.query(`SELECT * FROM audit_log ORDER BY created_at DESC LIMIT 100`);
    res.json(result.rows);
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// ===== ASSET REQUESTS =====
app.get('/requests', verifyToken, async (req, res) => {
  try {
    const result = req.user.role === 'admin'
      ? await pool.query(`SELECT * FROM asset_requests ORDER BY created_at DESC`)
      : await pool.query(`SELECT * FROM asset_requests WHERE employee_id = $1 ORDER BY created_at DESC`, [req.user.employeeId]);
    res.json(result.rows);
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

app.post('/requests', verifyToken, async (req, res) => {
  const { asset_id, reason } = req.body;
  try {
    await pool.query(`INSERT INTO asset_requests (employee_id, asset_id, reason) VALUES ($1, $2, $3)`, [req.user.employeeId, asset_id, reason]);
    await logAction('Asset Request', `Asset ID: ${asset_id}`, req.user.employeeId);
    res.json({ success: true });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

app.put('/requests/:id', verifyToken, isAdmin, async (req, res) => {
  const { status } = req.body;
  try {
    await pool.query(`UPDATE asset_requests SET status = $1 WHERE id = $2`, [status, req.params.id]);
    await logAction('Request ' + status, `Request ID: ${req.params.id}`, req.user.employeeId);
    res.json({ success: true });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// ===== STATS =====
app.get('/stats', verifyToken, async (req, res) => {
  try {
    const assets = await pool.query(`SELECT COUNT(*) as total_assets, SUM(total) as total_items, SUM(instock) as total_instock, SUM(used) as total_used, SUM(damaged) as total_damaged FROM assets`);
    const users = await pool.query(`SELECT COUNT(*) as total_users FROM users`);
    const requests = await pool.query(`SELECT COUNT(*) as pending_requests FROM asset_requests WHERE status = 'pending'`);
    res.json({ ...assets.rows[0], ...users.rows[0], ...requests.rows[0] });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

const PORT = process.env.PORT || 5000;
app.listen(PORT, () => console.log(`Server running on port ${PORT}`));