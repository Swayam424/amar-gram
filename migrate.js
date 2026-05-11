const db = require('./db');
try {
  db.prepare("ALTER TABLE disputes ADD COLUMN suggestion TEXT").run();
  console.log('Migration done');
} catch(e) {
  console.log('Already migrated');
}