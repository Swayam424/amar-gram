require('dotenv').config();
const express = require('express');
const cors = require('cors');
const Groq = require('groq-sdk');
const db = require('./db');

const app = express();
const groq = new Groq({ apiKey: process.env.GROQ_API_KEY });

app.use(cors());
app.use(express.json());
app.use(express.static('public'));

app.post('/ask', async (req, res) => {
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

app.post('/villager', (req, res) => {
  const { name, skill, phone } = req.body;
  db.prepare('INSERT INTO villagers (name, skill, phone) VALUES (?, ?, ?)').run(name, skill, phone);
  res.json({ success: true });
});

app.post('/resource', (req, res) => {
  const { name, quantity, unit } = req.body;
  db.prepare('INSERT INTO resources (name, quantity, unit) VALUES (?, ?, ?)').run(name, quantity, unit);
  res.json({ success: true });
});

app.post('/event', (req, res) => {
  const { description } = req.body;
  db.prepare('INSERT INTO events (description) VALUES (?)').run(description);
  res.json({ success: true });
});

app.get('/villagers', (req, res) => {
  const data = db.prepare('SELECT * FROM villagers').all();
  res.json(data);
});

app.get('/resources', (req, res) => {
  const data = db.prepare('SELECT * FROM resources').all();
  res.json(data);
});

app.delete('/villager/:id', (req, res) => {
  db.prepare('DELETE FROM villagers WHERE id = ?').run(req.params.id);
  res.json({ success: true });
});

app.put('/villager/:id', (req, res) => {
  const { name, skill, phone } = req.body;
  db.prepare('UPDATE villagers SET name=?, skill=?, phone=? WHERE id=?').run(name, skill, phone, req.params.id);
  res.json({ success: true });
});

app.delete('/resource/:id', (req, res) => {
  db.prepare('DELETE FROM resources WHERE id = ?').run(req.params.id);
  res.json({ success: true });
});

app.put('/resource/:id', (req, res) => {
  const { name, quantity, unit } = req.body;
  db.prepare('UPDATE resources SET name=?, quantity=?, unit=? WHERE id=?').run(name, quantity, unit, req.params.id);
  res.json({ success: true });
});

app.post('/dispute', (req, res) => {
  const { party1, party2, description } = req.body;
  db.prepare('INSERT INTO disputes (party1, party2, description) VALUES (?, ?, ?)').run(party1, party2, description);
  res.json({ success: true });
});

app.get('/disputes', (req, res) => {
  const data = db.prepare('SELECT * FROM disputes ORDER BY created_at DESC').all();
  res.json(data);
});

app.put('/dispute/:id/resolve', (req, res) => {
  db.prepare("UPDATE disputes SET status='resolved' WHERE id=?").run(req.params.id);
  res.json({ success: true });
});

app.listen(process.env.PORT, () => {
  console.log(`আমার গ্রাম চলছে port ${process.env.PORT} এ`);
});