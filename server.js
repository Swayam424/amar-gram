require('dotenv').config();
const express = require('express');
const cors = require('cors');
const Groq = require('groq-sdk');
const db = require('./db');
const bcrypt = require('bcryptjs');
const jwt = require('jsonwebtoken');
const cookieParser = require('cookie-parser');

const app = express();
const groq = new Groq({ apiKey: process.env.GROQ_API_KEY });

const SARPANCH_USERNAME = process.env.SARPANCH_USERNAME;
const SARPANCH_PASSWORD = process.env.SARPANCH_PASSWORD;
const JWT_SECRET = process.env.JWT_SECRET;

app.use(cors());
app.use(express.json());
app.use(cookieParser());

// Auth middleware
function auth(req, res, next) {
  const token = req.cookies.token;
  if (!token) return res.status(401).json({ error: 'অনুমতি নেই' });
  try {
    jwt.verify(token, JWT_SECRET);
    next();
  } catch {
    res.status(401).json({ error: 'অনুমতি নেই' });
  }
}

// Serve login page for unauthenticated, dashboard for authenticated
app.get('/', (req, res) => {
  const token = req.cookies.token;
  try {
    jwt.verify(token, JWT_SECRET);
    res.sendFile(__dirname + '/public/index.html');
  } catch {
    res.sendFile(__dirname + '/public/login.html');
  }
});

app.use(express.static('public'));

// Login
app.post('/login', (req, res) => {
  const { username, password } = req.body;
  if (username !== SARPANCH_USERNAME || password !== SARPANCH_PASSWORD) {
    return res.status(401).json({ error: 'ভুল নাম বা পাসওয়ার্ড' });
  }
  const token = jwt.sign({ username }, JWT_SECRET, { expiresIn: '7d' });
  res.cookie('token', token, { httpOnly: true, maxAge: 7 * 24 * 60 * 60 * 1000 });
  res.json({ success: true });
});

// Logout
app.post('/logout', (req, res) => {
  res.clearCookie('token');
  res.json({ success: true });
});

// Protected routes
app.post('/ask', auth, async (req, res) => {
  const { question } = req.body;
  const villagers = db.prepare('SELECT * FROM villagers').all();
  const resources = db.prepare('SELECT * FROM resources').all();
  const events = db.prepare('SELECT * FROM events ORDER BY created_at DESC LIMIT 10').all();

  const context = `
তুমি আমার গ্রামের AI সহায়ক। নিচে গ্রামের বর্তমান তথ্য দেওয়া হলো:
গ্রামবাসী: ${JSON.stringify(villagers)}
সম্পদ: ${JSON.stringify(resources)}
সাম্প্রতিক ঘটনা: ${JSON.stringify(events)}
সরপঞ্চের প্রশ্নের উত্তর বাংলায় দাও।
  `;

  const completion = await groq.chat.completions.create({
    model: 'llama-3.1-8b-instant',
    messages: [
      { role: 'system', content: context },
      { role: 'user', content: question }
    ]
  });

  res.json({ answer: completion.choices[0].message.content });
});

app.post('/villager', auth, (req, res) => {
  const { name, skill, phone } = req.body;
  db.prepare('INSERT INTO villagers (name, skill, phone) VALUES (?, ?, ?)').run(name, skill, phone);
  res.json({ success: true });
});

app.get('/villagers', auth, (req, res) => {
  res.json(db.prepare('SELECT * FROM villagers').all());
});

app.delete('/villager/:id', auth, (req, res) => {
  db.prepare('DELETE FROM villagers WHERE id = ?').run(req.params.id);
  res.json({ success: true });
});

app.put('/villager/:id', auth, (req, res) => {
  const { name, skill, phone } = req.body;
  db.prepare('UPDATE villagers SET name=?, skill=?, phone=? WHERE id=?').run(name, skill, phone, req.params.id);
  res.json({ success: true });
});

app.post('/resource', auth, (req, res) => {
  const { name, quantity, unit } = req.body;
  db.prepare('INSERT INTO resources (name, quantity, unit) VALUES (?, ?, ?)').run(name, quantity, unit);
  res.json({ success: true });
});

app.get('/resources', auth, (req, res) => {
  res.json(db.prepare('SELECT * FROM resources').all());
});

app.delete('/resource/:id', auth, (req, res) => {
  db.prepare('DELETE FROM resources WHERE id = ?').run(req.params.id);
  res.json({ success: true });
});

app.put('/resource/:id', auth, (req, res) => {
  const { name, quantity, unit } = req.body;
  db.prepare('UPDATE resources SET name=?, quantity=?, unit=? WHERE id=?').run(name, quantity, unit, req.params.id);
  res.json({ success: true });
});

app.post('/event', auth, (req, res) => {
  const { description } = req.body;
  db.prepare('INSERT INTO events (description) VALUES (?)').run(description);
  res.json({ success: true });
});

app.post('/dispute', auth, (req, res) => {
  const { party1, party2, description } = req.body;
  db.prepare('INSERT INTO disputes (party1, party2, description) VALUES (?, ?, ?)').run(party1, party2, description);
  res.json({ success: true });
});

app.get('/disputes', auth, (req, res) => {
  res.json(db.prepare('SELECT * FROM disputes ORDER BY created_at DESC').all());
});

app.put('/dispute/:id/resolve', auth, (req, res) => {
  db.prepare("UPDATE disputes SET status='resolved' WHERE id=?").run(req.params.id);
  res.json({ success: true });
});

app.listen(process.env.PORT, () => {
  console.log(`আমার গ্রাম চলছে port ${process.env.PORT} এ`);
});