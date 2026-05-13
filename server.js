require('dotenv').config();
const express = require('express');
const cors = require('cors');
const Groq = require('groq-sdk');
const client = require('./db');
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

async function log(village_id, action, details) {
  await client.execute({ sql: 'INSERT INTO audit_log (village_id, action, details) VALUES (?, ?, ?)', args: [village_id, action, details] });
}

async function generateWeeklyReport(vid, villageName) {
  const villagers = (await client.execute({ sql: 'SELECT * FROM villagers WHERE village_id=?', args: [vid] })).rows;
  const resources = (await client.execute({ sql: 'SELECT * FROM resources WHERE village_id=?', args: [vid] })).rows;
  const events = (await client.execute({ sql: "SELECT * FROM events WHERE village_id=? AND created_at >= datetime('now', '-7 days')", args: [vid] })).rows;
  const disputes = (await client.execute({ sql: "SELECT * FROM disputes WHERE village_id=? AND created_at >= datetime('now', '-7 days')", args: [vid] })).rows;

  const completion = await groq.chat.completions.create({
    model: 'llama-3.1-8b-instant',
    messages: [
      { role: 'system', content: `তুমি একজন গ্রামের AI সহায়ক। গ্রামের সাপ্তাহিক রিপোর্ট বাংলায় তৈরি করো।` },
      { role: 'user', content: `গ্রামের নাম: ${villageName}\nমোট গ্রামবাসী: ${villagers.length} জন\nসম্পদ: ${JSON.stringify(resources)}\nএই সপ্তাহের ঘটনা: ${JSON.stringify(events)}\nএই সপ্তাহের বিবাদ: ${JSON.stringify(disputes)}\nএই তথ্যের উপর ভিত্তি করে একটি সাপ্তাহিক গ্রাম রিপোর্ট তৈরি করো।` }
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
  const existing = (await client.execute({ sql: 'SELECT * FROM villages WHERE username=?', args: [username] })).rows[0];
  if (existing) return res.status(400).json({ error: 'এই username ইতিমধ্যে আছে' });
  const hashed = await bcrypt.hash(password, 10);
  const result = await client.execute({ sql: 'INSERT INTO villages (name, username, password) VALUES (?, ?, ?)', args: [villageName, username, hashed] });
  const token = jwt.sign({ id: Number(result.lastInsertRowid), name: villageName, username }, JWT_SECRET, { expiresIn: '7d' });
  res.cookie('token', token, { httpOnly: true, maxAge: 7 * 24 * 60 * 60 * 1000 });
  res.json({ success: true });
});

app.post('/login', async (req, res) => {
  const { username, password } = req.body;
  const village = (await client.execute({ sql: 'SELECT * FROM villages WHERE username=?', args: [username] })).rows[0];
  if (!village) return res.status(401).json({ error: 'ভুল নাম বা পাসওয়ার্ড' });
  const valid = await bcrypt.compare(password, village.password);
  if (!valid) return res.status(401).json({ error: 'ভুল নাম বা পাসওয়ার্ড' });
  const token = jwt.sign({ id: Number(village.id), name: village.name, username: village.username }, JWT_SECRET, { expiresIn: '7d' });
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
  const villagers = (await client.execute({ sql: 'SELECT * FROM villagers WHERE village_id=?', args: [vid] })).rows;
  const resources = (await client.execute({ sql: 'SELECT * FROM resources WHERE village_id=?', args: [vid] })).rows;
  const events = (await client.execute({ sql: 'SELECT * FROM events WHERE village_id=? ORDER BY created_at DESC LIMIT 10', args: [vid] })).rows;

  const context = `তুমি আমার গ্রামের AI সহায়ক। গ্রামের নাম: ${req.village.name}।\nগ্রামবাসী: ${JSON.stringify(villagers)}\nসম্পদ: ${JSON.stringify(resources)}\nসাম্প্রতিক ঘটনা: ${JSON.stringify(events)}\nসরপঞ্চের প্রশ্নের উত্তর বাংলায় দাও।`;

  const completion = await groq.chat.completions.create({
    model: 'llama-3.1-8b-instant',
    messages: [
      { role: 'system', content: context },
      { role: 'user', content: question }
    ]
  });

  res.json({ answer: completion.choices[0].message.content });
});

app.post('/villager', auth, async (req, res) => {
  const { name, skill, phone } = req.body;
  const vid = req.village.id;
  await client.execute({ sql: 'INSERT INTO villagers (village_id, name, skill, phone) VALUES (?, ?, ?, ?)', args: [vid, name, skill, phone] });
  await log(vid, 'গ্রামবাসী যোগ', `${name} (${skill})`);
  res.json({ success: true });
});

app.get('/villagers', auth, async (req, res) => {
  const rows = (await client.execute({ sql: 'SELECT * FROM villagers WHERE village_id=?', args: [req.village.id] })).rows;
  res.json(rows);
});

app.delete('/villager/:id', auth, async (req, res) => {
  const vid = req.village.id;
  const v = (await client.execute({ sql: 'SELECT * FROM villagers WHERE id=? AND village_id=?', args: [req.params.id, vid] })).rows[0];
  await client.execute({ sql: 'DELETE FROM villagers WHERE id=? AND village_id=?', args: [req.params.id, vid] });
  await log(vid, 'গ্রামবাসী মুছে দেওয়া', `${v?.name}`);
  res.json({ success: true });
});

app.put('/villager/:id', auth, async (req, res) => {
  const { name, skill, phone } = req.body;
  const vid = req.village.id;
  await client.execute({ sql: 'UPDATE villagers SET name=?, skill=?, phone=? WHERE id=? AND village_id=?', args: [name, skill, phone, req.params.id, vid] });
  await log(vid, 'গ্রামবাসী সম্পাদনা', `${name} (${skill})`);
  res.json({ success: true });
});

app.post('/resource', auth, async (req, res) => {
  const { name, quantity, unit } = req.body;
  const vid = req.village.id;
  await client.execute({ sql: 'INSERT INTO resources (village_id, name, quantity, unit) VALUES (?, ?, ?, ?)', args: [vid, name, quantity, unit] });
  await log(vid, 'সম্পদ যোগ', `${name}: ${quantity} ${unit}`);
  res.json({ success: true });
});

app.get('/resources', auth, async (req, res) => {
  const rows = (await client.execute({ sql: 'SELECT * FROM resources WHERE village_id=?', args: [req.village.id] })).rows;
  res.json(rows);
});

app.delete('/resource/:id', auth, async (req, res) => {
  const vid = req.village.id;
  const r = (await client.execute({ sql: 'SELECT * FROM resources WHERE id=? AND village_id=?', args: [req.params.id, vid] })).rows[0];
  await client.execute({ sql: 'DELETE FROM resources WHERE id=? AND village_id=?', args: [req.params.id, vid] });
  await log(vid, 'সম্পদ মুছে দেওয়া', `${r?.name}`);
  res.json({ success: true });
});

app.put('/resource/:id', auth, async (req, res) => {
  const { name, quantity, unit } = req.body;
  const vid = req.village.id;
  await client.execute({ sql: 'UPDATE resources SET name=?, quantity=?, unit=? WHERE id=? AND village_id=?', args: [name, quantity, unit, req.params.id, vid] });
  await log(vid, 'সম্পদ সম্পাদনা', `${name}: ${quantity} ${unit}`);
  res.json({ success: true });
});

app.post('/event', auth, async (req, res) => {
  const { description } = req.body;
  const vid = req.village.id;
  await client.execute({ sql: 'INSERT INTO events (village_id, description) VALUES (?, ?)', args: [vid, description] });
  await log(vid, 'ঘটনা লিপিবদ্ধ', description);
  res.json({ success: true });
});

app.post('/dispute', auth, async (req, res) => {
  const { party1, party2, description } = req.body;
  const vid = req.village.id;

  const completion = await groq.chat.completions.create({
    model: 'llama-3.1-8b-instant',
    messages: [
      { role: 'system', content: `তুমি একজন গ্রামের বিচারক। দুই পক্ষের বিবাদ শুনে ন্যায্য সমাধান দাও। উত্তর বাংলায় দাও। সংক্ষিপ্ত এবং স্পষ্ট রাখো।` },
      { role: 'user', content: `বিবাদ: ${party1} বনাম ${party2}\nবিবরণ: ${description}\nএই বিবাদের একটি ন্যায্য সমাধান সুপারিশ করো।` }
    ]
  });

  const suggestion = completion.choices[0].message.content;
  await client.execute({ sql: 'INSERT INTO disputes (village_id, party1, party2, description, suggestion) VALUES (?, ?, ?, ?, ?)', args: [vid, party1, party2, description, suggestion] });
  await log(vid, 'বিবাদ লিপিবদ্ধ', `${party1} বনাম ${party2}`);
  res.json({ success: true, suggestion });
});

app.get('/disputes', auth, async (req, res) => {
  const rows = (await client.execute({ sql: 'SELECT * FROM disputes WHERE village_id=? ORDER BY created_at DESC', args: [req.village.id] })).rows;
  res.json(rows);
});

app.put('/dispute/:id/resolve', auth, async (req, res) => {
  const vid = req.village.id;
  const d = (await client.execute({ sql: 'SELECT * FROM disputes WHERE id=? AND village_id=?', args: [req.params.id, vid] })).rows[0];
  await client.execute({ sql: "UPDATE disputes SET status='resolved' WHERE id=? AND village_id=?", args: [req.params.id, vid] });
  await log(vid, 'বিবাদ সমাধান', `${d?.party1} বনাম ${d?.party2}`);
  res.json({ success: true });
});

app.get('/audit', auth, async (req, res) => {
  const rows = (await client.execute({ sql: 'SELECT * FROM audit_log WHERE village_id=? ORDER BY created_at DESC LIMIT 50', args: [req.village.id] })).rows;
  res.json(rows);
});

app.get('/weekly-report', auth, async (req, res) => {
  const report = await generateWeeklyReport(req.village.id, req.village.name);
  res.json({ report });
});

app.listen(process.env.PORT, () => {
  console.log(`আমার গ্রাম চলছে port ${process.env.PORT} এ`);
});