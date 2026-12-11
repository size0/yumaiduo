import {DatabaseSync} from 'node:sqlite';
import {mkdirSync,openSync,closeSync,chmodSync} from 'node:fs';
import {dirname} from 'node:path';
// Independent durable observations; failure must never block the original order route.
export class PaymentNoticeOutbox{
  constructor(path){
    if(path!==':memory:'){mkdirSync(dirname(path),{recursive:true,mode:0o700});closeSync(openSync(path,'a',0o600));chmodSync(path,0o600);}
    this.db=new DatabaseSync(path);this.db.exec("PRAGMA journal_mode=WAL; PRAGMA synchronous=FULL; PRAGMA busy_timeout=1000; CREATE TABLE IF NOT EXISTS payment_events(id TEXT PRIMARY KEY,body TEXT NOT NULL,status TEXT NOT NULL DEFAULT 'pending'); CREATE TABLE IF NOT EXISTS payment_event_retry(id TEXT PRIMARY KEY,next_at INTEGER NOT NULL,attempts INTEGER NOT NULL);");
  }
  put(body){const wire=JSON.stringify(body),old=this.db.prepare('SELECT body FROM payment_events WHERE id=?').get(body.event_id);if(old&&old.body!==wire)throw Error('PAYMENT_EVENT_CONFLICT');this.db.prepare('INSERT OR IGNORE INTO payment_events(id,body) VALUES(?,?)').run(body.event_id,wire);}
  next(){const row=this.db.prepare("SELECT e.* FROM payment_events e LEFT JOIN payment_event_retry r ON r.id=e.id WHERE e.status='pending' AND coalesce(r.next_at,0)<=? ORDER BY e.rowid LIMIT 1").get(Date.now());return row?JSON.parse(row.body):null;}
  defer(id){const old=this.db.prepare('SELECT attempts FROM payment_event_retry WHERE id=?').get(id),attempts=(old?.attempts||0)+1;this.db.prepare('INSERT INTO payment_event_retry VALUES(?,?,?) ON CONFLICT(id) DO UPDATE SET next_at=excluded.next_at,attempts=excluded.attempts').run(id,Date.now()+(attempts<=3?2500:30000),attempts);}
  accepted(id){this.db.prepare("UPDATE payment_events SET status='accepted' WHERE id=?").run(id);}
}
