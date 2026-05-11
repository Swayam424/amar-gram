require('dotenv').config();
const express = require('express');
const cors = require('cors');
const Groq = require('groq-sdk');
const db = require('./db');
const jwt = require('jsonwebtoken');
const cookieParser = require('cookie-parser');
const bcrypt = require('bcryptjs');

const app = express();
const groq = new Groq({ apiKey: process.env.GROQ_API_KEY });
const JWT_SECRET = process.env.JWT_SECRET;

app.use(cors());
app.use(express.json());
app.use(cookieParser());

function auth(req, res, next) {
  const token = req.cookies.token;
  if (!token) return res.status(401).json({ error: 'অনুমতি নেই' });
  try {
    req.village = jwt.verify(token, JWT_SECRET);
    next();
  } catch {
    res.status(401).json({ error: 'অনুমতি নেই' });
  }
}

function log(village_id, action, details) {
  db.prepare('INSERT INTO audit_log (village_id, action, details) VALUES (?, ?, ?)').run(village_id, action, details);
}

async function generateWeeklyReport(vid, villageName) {
  const villagers = db.prepare('SELECT * FROM villagers WHERE village_id=?').all(vid);
  const resources = db.prepare('SELECT * FROM resources WHERE village_id=?').all(vid);
  const events = db.prepare("SELECT * FROM events WHERE village_id=? AND created_at >= datetime('now', '-7 days')").all(vid);
  const disputes = db.prepare("SELECT * FROM disputes WHERE village_id=? AND created_at >= datetime('now', '-7 days')").all(vid);

  const completion = await groq.chat.completions.create({
    model: 'llama-3.1-8b-instant',
    messages: [
      {
        role: 'system',
        content: `তুমি একজন গ্রামের AI সহায়ক। গ্রামের সাপ্তাহিক রিপোর্ট বাংলায় তৈরি করো। রিপোর্টে গ্রামবাসী, সম্পদ, ঘটনা এবং বিবাদের সারসংক্ষেপ থাকবে। স্পষ্ট এবং সংক্ষিপ্ত রাখো।`
      },
      {
        role: 'user',
        content: `গ্রামের নাম: ${villageName}
মোট গ্রামবাসী: ${villagers.length} জন
সম্পদ: ${JSON.stringify(resources)}
এই সপ্তাহের ঘটনা: ${JSON.stringify(events)}
এই সপ্তাহের বিবাদ: ${JSON.stringify(disputes)}
এই তথ্যের উপর ভিত্তি করে একটি সাপ্তাহিক গ্রাম রিপোর্ট তৈরি করো।`
      }
    ]
  });

  return completion.choices[0].message.content;
}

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

app.post('/register', async (req, res) => {
  const { villageName, username, password } = req.body;
  if (!villageName || !username || !password)
    return res.status(400).json({ error: 'সব তথ্য পূরণ করুন' });
  const existing = db.prepare('SELECT * FROM villages WHERE username = ?').get(username);
  if (existing) return res.status(400).json({ error: 'এই username ইতিমধ্যে আছে' });
  const hashed = await bcrypt.hash(password, 10);
  const result = db.prepare('INSERT INTO villages (name, username, password) VALUES (?, ?, ?)').run(villageName, username, hashed);
  const token = jwt.sign({ id: result.lastInsertRowid, name: villageName, username }, JWT_SECRET, { expiresIn: '7d' });
  res.cookie('token', token, { httpOnly: true, maxAge: 7 * 24 * 60 * 60 * 1000 });
  res.json({ success: true });
});

app.post('/login', async (req, res) => {
  const { username, password } = req.body;
  const village = db.prepare('SELECT * FROM villages WHERE username = ?').get(username);
  if (!village) return res.status(401).json({ error: 'ভুল নাম বা পাসওয়ার্ড' });
  const valid = await bcrypt.compare(password, village.password);
  if (!valid) return res.status(401).json({ error: 'ভুল নাম বা পাসওয়ার্ড' });
  const token = jwt.sign({ id: village.id, name: village.name, username: village.username }, JWT_SECRET, { expiresIn: '7d' });
  res.cookie('token', token, { httpOnly: true, maxAge: 7 * 24 * 60 * 60 * 1000 });
  res.json({ success: true });
});

app.post('/logout', (req, res) => {
  res.clearCookie('token');
  res.json({ success: true });
});

app.get('/me', auth, (req, res) => {
  res.json({ name: req.village.name, username: req.village.username });
});

app.post('/ask', auth, async (req, res) => {
  const vid = req.village.id;
  const { question } = req.body;
  const villagers = db.prepare('SELECT * FROM villagers WHERE village_id=?').all(vid);
  const resources = db.prepare('SELECT * FROM resources WHERE village_id=?').all(vid);
  const events = db.prepare('SELECT * FROM events WHERE village_id=? ORDER BY created_at DESC LIMIT 10').all(vid);

  const context = `
তুমি আমার গ্রামের AI সহায়ক। গ্রামের নাম: ${req.village.name}।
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
  const vid = req.village.id;
  db.prepare('INSERT INTO villagers (village_id, name, skill, phone) VALUES (?, ?, ?, ?)').run(vid, name, skill, phone);
  log(vid, 'গ্রামবাসী যোগ', `${name} (${skill})`);
  res.json({ success: true });
});

app.get('/villagers', auth, (req, res) => {
  res.json(db.prepare('SELECT * FROM villagers WHERE village_id=?').all(req.village.id));
});

app.delete('/villager/:id', auth, (req, res) => {
  const vid = req.village.id;
  const v = db.prepare('SELECT * FROM villagers WHERE id=? AND village_id=?').get(req.params.id, vid);
  db.prepare('DELETE FROM villagers WHERE id=? AND village_id=?').run(req.params.id, vid);
  log(vid, 'গ্রামবাসী মুছে দেওয়া', `${v?.name}`);
  res.json({ success: true });
});

app.put('/villager/:id', auth, (req, res) => {
  const { name, skill, phone } = req.body;
  const vid = req.village.id;
  db.prepare('UPDATE villagers SET name=?, skill=?, phone=? WHERE id=? AND village_id=?').run(name, skill, phone, req.params.id, vid);
  log(vid, 'গ্রামবাসী সম্পাদনা', `${name} (${skill})`);
  res.json({ success: true });
});

app.post('/resource', auth, (req, res) => {
  const { name, quantity, unit } = req.body;
  const vid = req.village.id;
  db.prepare('INSERT INTO resources (village_id, name, quantity, unit) VALUES (?, ?, ?, ?)').run(vid, name, quantity, unit);
  log(vid, 'সম্পদ যোগ', `${name}: ${quantity} ${unit}`);
  res.json({ success: true });
});

app.get('/resources', auth, (req, res) => {
  res.json(db.prepare('SELECT * FROM resources WHERE village_id=?').all(req.village.id));
});

app.delete('/resource/:id', auth, (req, res) => {
  const vid = req.village.id;
  const r = db.prepare('SELECT * FROM resources WHERE id=? AND village_id=?').get(req.params.id, vid);
  db.prepare('DELETE FROM resources WHERE id=? AND village_id=?').run(req.params.id, vid);
  log(vid, 'সম্পদ মুছে দেওয়া', `${r?.name}`);
  res.json({ success: true });
});

app.put('/resource/:id', auth, (req, res) => {
  const { name, quantity, unit } = req.body;
  const vid = req.village.id;
  db.prepare('UPDATE resources SET name=?, quantity=?, unit=? WHERE id=? AND village_id=?').run(name, quantity, unit, req.params.id, vid);
  log(vid, 'সম্পদ সম্পাদনা', `${name}: ${quantity} ${unit}`);
  res.json({ success: true });
});

app.post('/event', auth, (req, res) => {
  const { description } = req.body;
  const vid = req.village.id;
  db.prepare('INSERT INTO events (village_id, description) VALUES (?, ?)').run(vid, description);
  log(vid, 'ঘটনা লিপিবদ্ধ', description);
  res.json({ success: true });
});

app.post('/dispute', auth, async (req, res) => {
  const { party1, party2, description } = req.body;
  const vid = req.village.id;

  const completion = await groq.chat.completions.create({
    model: 'llama-3.1-8b-instant',
    messages: [
      {
        role: 'system',
        content: `তুমি একজন গ্রামের বিচারক। দুই পক্ষের বিবাদ শুনে ন্যায্য সমাধান দাও। উত্তর বাংলায় দাও। সংক্ষিপ্ত এবং স্পষ্ট রাখো।`
      },
      {
        role: 'user',
        content: `বিবাদ: ${party1} বনাম ${party2}\nবিবরণ: ${description}\nএই বিবাদের একটি ন্যায্য সমাধান সুপারিশ করো।`
      }
    ]
  });

  const suggestion = completion.choices[0].message.content;
  db.prepare('INSERT INTO disputes (village_id, party1, party2, description, suggestion) VALUES (?, ?, ?, ?, ?)').run(vid, party1, party2, description, suggestion);
  log(vid, 'বিবাদ লিপিবদ্ধ', `${party1} বনাম ${party2}`);
  res.json({ success: true, suggestion });
});

app.get('/disputes', auth, (req, res) => {
  res.json(db.prepare('SELECT * FROM disputes WHERE village_id=? ORDER BY created_at DESC').all(req.village.id));
});

app.put('/dispute/:id/resolve', auth, (req, res) => {
  const vid = req.village.id;
  const d = db.prepare('SELECT * FROM disputes WHERE id=? AND village_id=?').get(req.params.id, vid);
  db.prepare("UPDATE disputes SET status='resolved' WHERE id=? AND village_id=?").run(req.params.id, vid);
  log(vid, 'বিবাদ সমাধান', `${d?.party1} বনাম ${d?.party2}`);
  res.json({ success: true });
});

app.get('/audit', auth, (req, res) => {
  res.json(db.prepare('SELECT * FROM audit_log WHERE village_id=? ORDER BY created_at DESC LIMIT 50').all(req.village.id));
});

app.get('/weekly-report', auth, async (req, res) => {
  const report = await generateWeeklyReport(req.village.id, req.village.name);
  res.json({ report });
});

app.listen(process.env.PORT, () => {
  console.log(`আমার গ্রাম চলছে port ${process.env.PORT} এ`);
});