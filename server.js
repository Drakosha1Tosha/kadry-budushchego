const express = require('express');
const session = require('express-session');
const SQLiteStore = require('connect-sqlite3')(session);
const Database = require('better-sqlite3');
const multer = require('multer');
const path = require('path');
const fs = require('fs');
const crypto = require('crypto');

const app = express();
const PORT = process.env.PORT || 3000;
const DATA_DIR = process.env.DATA_DIR || path.join(__dirname, 'data');
fs.mkdirSync(DATA_DIR, {recursive:true});
fs.mkdirSync(path.join(DATA_DIR, 'uploads'), {recursive:true});
const db = new Database(path.join(DATA_DIR, 'app.sqlite'));
db.pragma('journal_mode = WAL');
db.exec(`
CREATE TABLE IF NOT EXISTS users(id TEXT PRIMARY KEY, surname TEXT UNIQUE NOT NULL, created_at TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS shoots(id TEXT PRIMARY KEY, title TEXT NOT NULL, date TEXT, time TEXT, location TEXT, status TEXT, brief TEXT, responsible TEXT, created_by TEXT, created_at TEXT);
CREATE TABLE IF NOT EXISTS tasks(id TEXT PRIMARY KEY, title TEXT NOT NULL, due TEXT, assignee TEXT, shoot_id TEXT, done INTEGER DEFAULT 0, created_by TEXT, created_at TEXT);
CREATE TABLE IF NOT EXISTS files(id TEXT PRIMARY KEY, original_name TEXT, stored_name TEXT, mime TEXT, size INTEGER, shoot_id TEXT, uploaded_by TEXT, created_at TEXT);
`);
app.use(express.json({limit:'2mb'}));
app.use(session({
  store: new SQLiteStore({db: 'sessions.sqlite', dir: DATA_DIR}),
  secret: process.env.SESSION_SECRET || 'CHANGE-THIS-SESSION-SECRET-BEFORE-DEPLOY',
  resave:false, saveUninitialized:false,
  cookie:{httpOnly:true, sameSite:'lax', secure:process.env.NODE_ENV==='production', maxAge: 7*24*60*60*1000}
}));
const auth=(req,res,next)=>req.session.user?next():res.status(401).json({error:'Сначала войдите по фамилии.'});
app.use(express.static(path.join(__dirname,'public')));

app.post('/api/login',(req,res)=>{
  const surname=String(req.body.surname||'').trim().replace(/\s+/g,' ');
  if(surname.length<2 || surname.length>40) return res.status(400).json({error:'Укажите фамилию длиной от 2 до 40 символов.'});
  let user=db.prepare('SELECT * FROM users WHERE surname=? COLLATE NOCASE').get(surname);
  if(!user){user={id:crypto.randomUUID(),surname};db.prepare('INSERT INTO users(id,surname,created_at) VALUES(?,?,?)').run(user.id,surname,new Date().toISOString());}
  req.session.user={id:user.id,surname:user.surname};
  res.json({user:req.session.user});
});
app.post('/api/logout',(req,res)=>req.session.destroy(()=>res.json({ok:true})));
app.get('/api/me',(req,res)=>res.json({user:req.session.user||null}));
app.get('/api/data',auth,(req,res)=>{
  const shoots=db.prepare('SELECT * FROM shoots ORDER BY date,time').all();
  const tasks=db.prepare('SELECT * FROM tasks ORDER BY due').all().map(t=>({...t,done:!!t.done}));
  const team=db.prepare('SELECT id,surname FROM users ORDER BY surname').all();
  const files=db.prepare('SELECT id,original_name,mime,size,shoot_id,uploaded_by,created_at FROM files ORDER BY created_at DESC').all();
  res.json({shoots,tasks,team,files,me:req.session.user});
});
app.post('/api/shoots',auth,(req,res)=>{
 const x=req.body; if(!String(x.title||'').trim())return res.status(400).json({error:'Название съёмки обязательно.'});
 const id=crypto.randomUUID();
 db.prepare(`INSERT INTO shoots(id,title,date,time,location,status,brief,responsible,created_by,created_at) VALUES(?,?,?,?,?,?,?,?,?,?)`)
 .run(id,x.title,x.date||'',x.time||'',x.location||'',x.status||'Запланирована',x.brief||'',x.responsible||'',req.session.user.surname,new Date().toISOString());
 res.json({id});
});
app.put('/api/shoots/:id',auth,(req,res)=>{
 const x=req.body;
 db.prepare(`UPDATE shoots SET title=?,date=?,time=?,location=?,status=?,brief=?,responsible=? WHERE id=?`)
 .run(x.title,x.date||'',x.time||'',x.location||'',x.status||'Запланирована',x.brief||'',x.responsible||'',req.params.id);
 res.json({ok:true});
});
app.delete('/api/shoots/:id',auth,(req,res)=>{
 db.prepare('DELETE FROM shoots WHERE id=?').run(req.params.id);
 db.prepare('UPDATE tasks SET shoot_id=NULL WHERE shoot_id=?').run(req.params.id);
 db.prepare('UPDATE files SET shoot_id=NULL WHERE shoot_id=?').run(req.params.id);
 res.json({ok:true});
});
app.post('/api/tasks',auth,(req,res)=>{
 const x=req.body;if(!String(x.title||'').trim())return res.status(400).json({error:'Название задачи обязательно.'});
 const id=crypto.randomUUID();
 db.prepare('INSERT INTO tasks(id,title,due,assignee,shoot_id,done,created_by,created_at) VALUES(?,?,?,?,?,0,?,?)')
 .run(id,x.title,x.due||'',x.assignee||'',x.shoot_id||null,req.session.user.surname,new Date().toISOString());
 res.json({id});
});
app.patch('/api/tasks/:id',auth,(req,res)=>{
 const t=db.prepare('SELECT * FROM tasks WHERE id=?').get(req.params.id);if(!t)return res.status(404).json({error:'Задача не найдена.'});
 db.prepare('UPDATE tasks SET done=? WHERE id=?').run(req.body.done?1:0,req.params.id);res.json({ok:true});
});
app.delete('/api/tasks/:id',auth,(req,res)=>{db.prepare('DELETE FROM tasks WHERE id=?').run(req.params.id);res.json({ok:true});});
const storage=multer.diskStorage({
 destination:(req,file,cb)=>cb(null,path.join(DATA_DIR,'uploads')),
 filename:(req,file,cb)=>cb(null,crypto.randomUUID()+path.extname(file.originalname).slice(0,12))
});
const upload=multer({storage,limits:{fileSize:25*1024*1024}});
app.post('/api/files',auth,upload.single('file'),(req,res)=>{
 if(!req.file)return res.status(400).json({error:'Выберите файл.'});
 const id=crypto.randomUUID(),shootId=req.body.shoot_id||null;
 db.prepare('INSERT INTO files(id,original_name,stored_name,mime,size,shoot_id,uploaded_by,created_at) VALUES(?,?,?,?,?,?,?,?)')
 .run(id,req.file.originalname,req.file.filename,req.file.mimetype,req.file.size,shootId,req.session.user.surname,new Date().toISOString());
 res.json({id});
});
app.get('/api/files/:id',auth,(req,res)=>{
 const f=db.prepare('SELECT * FROM files WHERE id=?').get(req.params.id);if(!f)return res.status(404).end();
 res.download(path.join(DATA_DIR,'uploads',f.stored_name),f.original_name);
});
app.delete('/api/files/:id',auth,(req,res)=>{
 const f=db.prepare('SELECT * FROM files WHERE id=?').get(req.params.id);if(f){try{fs.unlinkSync(path.join(DATA_DIR,'uploads',f.stored_name));}catch{}db.prepare('DELETE FROM files WHERE id=?').run(req.params.id);}res.json({ok:true});
});
app.get('*',(req,res)=>res.sendFile(path.join(__dirname,'public','index.html')));
app.listen(PORT,()=>console.log(`Кадры будущего: http://localhost:${PORT}`));
