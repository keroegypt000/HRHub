// HRHub — النسخة المكتبية (Windows)
// يشغّل سيرفر النظام + قاعدة بيانات SQLite محلية على نفس الجهاز، ويفتح نافذة البرنامج.
// السيرفر يستمع على الشبكة الداخلية (0.0.0.0) لكي:
//   • تفتح أجهزة الموظفين الأخرى النظام من المتصفح: http://IP-الجهاز:3000
//   • ترسل أجهزة ZKTeco بصماتها (ADMS) إلى نفس العنوان، ويسحب النظام من أجهزة ACTAtek/ZKTeco تلقائيًا
// إغلاق النافذة يخفيها في شريط المهام (السيرفر يظل يعمل لاستقبال البصمات)، والخروج من أيقونة الشريط.
const { app, BrowserWindow, Tray, Menu, shell, dialog, nativeImage, ipcMain, safeStorage } = require('electron');
const path = require('path');
const fs = require('fs');
const http = require('http');
const os = require('os');
const crypto = require('crypto');
const { spawn } = require('child_process');
const { startFront, freePort } = require('./front');
const dbx = require('./db');

if (!app.requestSingleInstanceLock()) { app.quit(); process.exit(0); }

const RES = app.isPackaged ? path.join(process.resourcesPath, 'app-server') : path.join(__dirname, 'app');
const DATA = process.env.HRHUB_DATA || path.join(process.env.ProgramData || app.getPath('userData'), 'HRHub');
const DB_FILE = path.join(DATA, 'hrhub.db');
const LOG_DIR = path.join(DATA, 'logs');
const BACKUP_DIR = path.join(DATA, 'backups');
const ICON = path.join(__dirname, 'icon.png');
const VERSION = app.getVersion();
const APP_NAME = 'ADAMAS';
const TITLE = `${APP_NAME} — الإصدار ${VERSION}`;

let win = null; let tray = null; let server = null; let quitting = false;
let config = null;
// السيرفر الداخلي (127.0.0.1) خلف البوابة الأمامية التي تستقبل HTTP و HTTPS على منفذ البرنامج
let internalPort = null;

function ensureDirs() { for (const d of [DATA, LOG_DIR, BACKUP_DIR]) fs.mkdirSync(d, { recursive: true }); }

/** إعدادات ثابتة: المنفذ + مفتاح التشفير (يُولد مرة واحدة ولا يتغير أبدًا) */
function loadConfig() {
  const file = path.join(DATA, 'config.json');
  let c = {};
  try { c = JSON.parse(fs.readFileSync(file, 'utf8')); } catch {}
  let changed = false;
  if (!c.port) { c.port = 3000; changed = true; }
  if (!c.appSecret) { c.appSecret = crypto.randomBytes(32).toString('hex'); changed = true; }
  if (c.autoPullMinutes === undefined) { c.autoPullMinutes = 5; changed = true; }
  if (changed) fs.writeFileSync(file, JSON.stringify(c, null, 2));
  return c;
}

function log(line) {
  try { fs.appendFileSync(path.join(LOG_DIR, 'server.log'), `[${new Date().toISOString()}] ${line}\n`); } catch {}
}

const SQLITE_URL = `file:${DB_FILE.replace(/\\/g, '/')}`;
const isMssql = (d = config.database) => !!d && d.type === 'mssql';

/** نص الاتصال بقاعدة البيانات المختارة (الافتراضية أو SQL Server) */
function databaseUrl(d = config.database) {
  if (!isMssql(d)) return SQLITE_URL;
  return dbx.mssqlUrl(d, d.auth === 'windows' ? '' : (d._plain ?? dbx.decryptPassword(safeStorage, d.password)));
}

function saveConfig() {
  const { _plain, ...db } = config.database || {};
  fs.writeFileSync(path.join(DATA, 'config.json'), JSON.stringify({ ...config, database: config.database ? db : undefined }, null, 2));
}

function serverEnv(d = config.database) {
  return {
    ...process.env,
    ELECTRON_RUN_AS_NODE: '1',
    NODE_ENV: 'production',
    PORT: String(internalPort || config.port),
    HOSTNAME: internalPort ? '127.0.0.1' : '0.0.0.0',
    DATABASE_URL: databaseUrl(d),
    HRHUB_DB: isMssql(d) ? 'mssql' : 'sqlite',
    APP_SECRET: config.appSecret,
    HRHUB_AUTOPULL_MINUTES: String(config.autoPullMinutes || 0),
    HRHUB_DESKTOP: '1',
    NEXT_TELEMETRY_DISABLED: '1',
    PRISMA_HIDE_UPDATE_MESSAGE: '1',
    CHECKPOINT_DISABLE: '1',
  };
}

/** SQL Server: نسخة على السيرفر نفسه (مجلد النسخ الافتراضي له) — يوميًا 7 ملفات بأيام الأسبوع، واليدوية ملف منفصل */
async function backupSql(manual = false) {
  const day = new Date(Date.now() + 3 * 3600_000);
  const today = day.toISOString().slice(0, 10);
  if (!manual && config.lastSqlBackup === today) return null;
  const name = manual ? 'ADAMAS-manual.bak' : `ADAMAS-${['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'][day.getUTCDay()]}.bak`;
  const r = await dbx.backupMssql(path.join(RES, 'server'), databaseUrl(), config.database.database, name);
  log(`sql backup ${name}: ${r.ok ? r.file : r.message}`);
  if (r.ok && !manual) { config.lastSqlBackup = today; saveConfig(); }
  return r;
}

/** نسخة احتياطية تلقائية يوميًا (آخر 30 نسخة) */
function backup(manual = false) {
  if (isMssql()) return null;
  if (!fs.existsSync(DB_FILE)) return null;
  const stamp = new Date(Date.now() + 3 * 3600_000).toISOString().slice(0, 16).replace(/[-:T]/g, '');
  const name = `hrhub-${manual ? 'manual-' : ''}${stamp}.db`;
  const today = stamp.slice(0, 8);
  const existing = fs.readdirSync(BACKUP_DIR).filter((f) => f.endsWith('.db')).sort();
  if (!manual && existing.some((f) => f.includes(`-${today}`) && !f.includes('manual'))) return null;
  const dest = path.join(BACKUP_DIR, name);
  fs.copyFileSync(DB_FILE, dest);
  const auto = existing.filter((f) => !f.includes('manual'));
  for (const old of auto.slice(0, Math.max(0, auto.length - 29))) { try { fs.unlinkSync(path.join(BACKUP_DIR, old)); } catch {} }
  return dest;
}

/** إنشاء/تحديث جداول قاعدة البيانات حسب نسخة البرنامج (prisma db push — لا يحذف بيانات) */
async function syncDatabase(d = config.database) {
  // SQL Server: قيد UNIQUE على حقل اختياري بيمنع أكتر من سجل فاضي — نشيله الأول (بدون لمس البيانات)
  const relaxFile = path.join(RES, 'prisma', 'mssql-relaxed.json');
  if (isMssql(d) && fs.existsSync(relaxFile)) {
    const r = await dbx.relaxUniques(path.join(RES, 'server'), serverEnv(d).DATABASE_URL, JSON.parse(fs.readFileSync(relaxFile, 'utf8')));
    log(`relax uniques: ${JSON.stringify(r)}`);
    if (!r.ok) return String(r.message);
  }
  return pushSchema(d);
}

function pushSchema(d) {
  return new Promise((resolve) => {
    const cli = path.join(RES, 'prisma-cli', 'node_modules', 'prisma', 'build', 'index.js');
    const pushMssql = path.join(RES, 'prisma', 'schema-mssql-push.prisma');
    const schema = path.join(RES, 'prisma', isMssql(d) ? (fs.existsSync(pushMssql) ? 'schema-mssql-push.prisma' : 'schema-mssql.prisma') : 'schema.prisma');
    if (!fs.existsSync(cli)) { log('prisma cli missing — skip db sync'); return resolve(true); }
    const env = serverEnv(d);
    const engine = fs.readdirSync(path.join(RES, 'prisma-cli', 'node_modules', '@prisma', 'engines')).find((f) => /^schema-engine.*\.exe$/.test(f));
    if (engine) env.PRISMA_SCHEMA_ENGINE_BINARY = path.join(RES, 'prisma-cli', 'node_modules', '@prisma', 'engines', engine);
    const p = spawn(process.execPath, [cli, 'db', 'push', '--skip-generate', '--schema', schema], { env, windowsHide: true, cwd: DATA });
    let out = '';
    p.stdout.on('data', (d) => (out += d)); p.stderr.on('data', (d) => (out += d));
    p.on('close', (code) => {
      const clean = out.trim().replace(/password=[^;\s"]*/gi, 'password=***');
      log(`db push ${isMssql(d) ? 'sqlserver' : 'sqlite'} (${code}): ${clean}`);
      resolve(code === 0 ? true : clean);
    });
  });
}

function startServer() {
  const cwd = path.join(RES, 'server');
  server = spawn(process.execPath, [path.join(cwd, 'server.js')], { env: serverEnv(), cwd, windowsHide: true });
  server.stdout.on('data', (d) => log(String(d).trim()));
  server.stderr.on('data', (d) => log(`ERR ${String(d).trim()}`));
  server.on('exit', (code) => {
    log(`server exited ${code}`);
    server = null;
    if (!quitting) setTimeout(startServer, 3000); // إعادة تشغيل تلقائية لو توقف
  });
}

function waitForServer(timeoutMs = 90_000) {
  const started = Date.now();
  return new Promise((resolve) => {
    const tryOnce = () => {
      const req = http.get({ host: '127.0.0.1', port: config.port, path: '/api/health', timeout: 2000 }, (res) => {
        res.resume();
        if (res.statusCode === 200) return resolve(true);
        again();
      });
      req.on('error', again); req.on('timeout', () => { req.destroy(); });
    };
    const again = () => (Date.now() - started > timeoutMs ? resolve(false) : setTimeout(tryOnce, 700));
    tryOnce();
  });
}

function lanAddresses() {
  return Object.values(os.networkInterfaces()).flat()
    .filter((i) => i && i.family === 'IPv4' && !i.internal).map((i) => `http://${i.address}:${config.port}`);
}

function createWindow() {
  win = new BrowserWindow({
    width: 1366, height: 860, minWidth: 1000, minHeight: 640, show: false,
    title: TITLE, icon: ICON, autoHideMenuBar: true,
    webPreferences: { contextIsolation: true, nodeIntegration: false, spellcheck: false },
  });
  win.loadFile(path.join(__dirname, 'splash.html'), { query: { v: VERSION } });
  // عنوان النافذة يظل يحمل رقم الإصدار حتى بعد تحميل النظام
  win.on('page-title-updated', (e) => { e.preventDefault(); win.setTitle(TITLE); });
  win.once('ready-to-show', () => win.show());
  // نوافذ الطباعة (window.open فارغة) تُفتح داخل البرنامج، والروابط الخارجية في المتصفح
  win.webContents.setWindowOpenHandler(({ url }) => {
    if (!url || url === 'about:blank' || url.startsWith(`http://127.0.0.1:${config.port}`)) {
      return { action: 'allow', overrideBrowserWindowOptions: { autoHideMenuBar: true, icon: ICON } };
    }
    shell.openExternal(url);
    return { action: 'deny' };
  });
  win.on('close', (e) => {
    if (quitting) return;
    e.preventDefault();
    win.hide();
    if (tray && !config.trayHintShown) {
      tray.displayBalloon?.({ title: `${APP_NAME} يعمل في الخلفية`, content: `النظام مستمر في استقبال البصمات. افتحه أو اخرج منه من أيقونة ${APP_NAME} بجوار الساعة.` });
      config.trayHintShown = true;
      saveConfig();
    }
  });
}

function showWindow() { if (!win) createWindow(); win.show(); win.focus(); }

function buildTray() {
  tray = new Tray(nativeImage.createFromPath(ICON).resize({ width: 16, height: 16 }));
  tray.setToolTip(`${APP_NAME} ${VERSION} — نظام الموارد البشرية`);
  const login = app.getLoginItemSettings().openAtLogin;
  tray.setContextMenu(Menu.buildFromTemplate([
    { label: `${APP_NAME} — الإصدار ${VERSION}`, enabled: false },
    { type: 'separator' },
    { label: `فتح ${APP_NAME}`, click: showWindow },
    { label: 'فتح في المتصفح', click: () => shell.openExternal(`http://127.0.0.1:${config.port}`) },
    { label: 'عناوين الشبكة (للأجهزة والموظفين)', click: () => dialog.showMessageBox({ type: 'info', title: APP_NAME, message: 'افتح النظام من أي جهاز على نفس الشبكة:', detail: `${lanAddresses().join('\n') || 'لا توجد شبكة'}\n\nوعنوان سيرفر ADMS لأجهزة ZKTeco: نفس الـ IP والمنفذ ${config.port}` }) },
    { type: 'separator' },
    { label: 'نسخة احتياطية الآن', click: async () => {
      if (isMssql()) {
        const r = await backupSql(true);
        return dialog.showMessageBox({ type: r.ok ? 'info' : 'error', title: APP_NAME, message: r.ok ? `تم حفظ النسخة على سيرفر SQL:\n${r.file}` : `تعذر عمل النسخة على سيرفر SQL:\n${dbx.explain(r)}` });
      }
      const f = backup(true); dialog.showMessageBox({ type: 'info', message: f ? `تم حفظ النسخة:\n${f}` : 'لا توجد بيانات بعد' });
    } },
    { label: `قاعدة البيانات: ${isMssql() ? `SQL Server (${config.database.server}${config.database.instance ? '\\' + config.database.instance : ''} / ${config.database.database})` : 'الافتراضية'}…`, click: () => openDbSetup(false) },
    { label: 'فتح مجلد البيانات والنسخ', click: () => shell.openPath(DATA) },
    { label: 'التشغيل مع ويندوز', type: 'checkbox', checked: login, click: (i) => app.setLoginItemSettings({ openAtLogin: i.checked, args: ['--hidden'] }) },
    { type: 'separator' },
    { label: 'خروج نهائي (إيقاف استقبال البصمات)', click: () => { quitting = true; app.quit(); } },
  ]));
  tray.on('double-click', showWindow);
}

// ===== اختيار قاعدة البيانات (أول تشغيل بعد التثبيت، أو من أيقونة البرنامج) =====
let setupWin = null; let setupDone = null; let setupError = '';
const hasLocalData = () => { try { return fs.statSync(DB_FILE).size > 0; } catch { return false; } };

/** بيانات الشاشة → إعداد قاعدة بيانات (كلمة السر الفارغة عند التعديل = نفس المحفوظة) */
function candidateFrom(d) {
  if (d.type !== 'mssql') return { type: 'sqlite' };
  const prev = isMssql() ? config.database : null;
  const c = {
    type: 'mssql', server: d.server || 'localhost', instance: d.instance || '', port: Number(d.port) || 1433,
    database: d.database || 'ADAMAS', auth: d.auth === 'windows' ? 'windows' : 'sql', user: d.user || '', encrypt: d.encrypt !== false,
  };
  let plain = d.password || '';
  if (!plain && prev && c.auth === 'sql' && prev.user === c.user && prev.server === c.server) {
    try { plain = dbx.decryptPassword(safeStorage, prev.password); } catch {}
  }
  c._plain = c.auth === 'windows' ? '' : plain;
  return c;
}

ipcMain.handle('db:current', () => ({
  database: config.database ? { ...config.database, password: undefined } : { type: 'sqlite' },
  current: isMssql() ? 'mssql' : 'sqlite', hasLocalData: hasLocalData(), firstRun: !!setupDone, error: setupError, preferred: preferredDb,
}));
ipcMain.handle('db:test', async (_e, d) => {
  const c = candidateFrom(d);
  if (c.type !== 'mssql') return { ok: true, message: 'القاعدة الافتراضية لا تحتاج اختبار' };
  if (c.auth === 'sql' && (!c.user || !c._plain)) return { ok: false, message: 'اكتب اسم المستخدم وكلمة السر' };
  return dbx.testMssql(path.join(RES, 'server'), c, c._plain);
});
ipcMain.handle('db:cancel', () => { if (setupWin && !setupDone) setupWin.close(); });
ipcMain.handle('db:save', async (e, d) => {
  const progress = (t) => { try { e.sender.send('db:progress', t); } catch {} };
  const c = candidateFrom(d);
  if (c.type === 'mssql') {
    if (c.auth === 'sql' && (!c.user || !c._plain)) return { ok: false, message: 'اكتب اسم المستخدم وكلمة السر' };
    const t = await dbx.testMssql(path.join(RES, 'server'), c, c._plain);
    if (!t.ok) return t;
    progress('تم الاتصال — جارٍ إنشاء/تحديث الجداول على SQL Server...');
    const synced = await syncDatabase(c);
    if (synced !== true) return { ok: false, message: `تعذر إنشاء الجداول على SQL Server:\n${dbx.explain({ message: String(synced) })}` };
    if (d.migrate && hasLocalData() && !isMssql()) {
      progress('جارٍ نقل البيانات الحالية إلى SQL Server...');
      const m = await dbx.migrateToMssql(path.join(RES, 'server'), SQLITE_URL, databaseUrl(c), (p) => p.progress && progress(`جارٍ نقل البيانات: ${p.progress} (${p.count})`));
      if (!m.ok) {
        const msg = String(m.message || '');
        return { ok: false, message: msg.startsWith('NOT_EMPTY') ? 'قاعدة SQL Server فيها بيانات بالفعل — لم يتم النقل حتى لا تتكرر البيانات. ألغِ خيار «انقل بياناتي» لاستخدامها كما هي، أو اختر اسم قاعدة جديد.' : `تعذر نقل البيانات (لم يتغير شيء):\n${msg.slice(0, 500)}` };
      }
      log(`migrated ${m.total} rows sqlite -> sqlserver`);
      progress(`تم نقل ${m.total} سجل`);
    }
  }
  const { _plain, ...store } = c;
  if (c.type === 'mssql') store.password = c.auth === 'windows' ? '' : dbx.encryptPassword(safeStorage, _plain);
  const changed = JSON.stringify(store) !== JSON.stringify(config.database || null);
  config.database = store; setupError = '';
  saveConfig();
  log(`database: ${c.type === 'mssql' ? `sqlserver ${c.server}${c.instance ? '\\' + c.instance : ':' + c.port}/${c.database} (${c.auth})` : 'sqlite'}`);
  if (setupDone) { const done = setupDone; setupDone = null; setupWin?.close(); done(); return { ok: true, message: 'تم الحفظ' }; }
  if (changed) { setTimeout(() => { quitting = true; app.relaunch(); app.exit(0); }, 1200); return { ok: true, message: 'تم الحفظ — جارٍ إعادة تشغيل البرنامج...' }; }
  setupWin?.close();
  return { ok: true, message: 'لا يوجد تغيير' };
});

/** نافذة الاختيار. firstRun: البرنامج ينتظر الاختيار قبل التشغيل */
function openDbSetup(firstRun, error = '') {
  setupError = error;
  if (setupWin) { setupWin.show(); setupWin.focus(); return Promise.resolve(); }
  setupWin = new BrowserWindow({
    width: 700, height: 760, resizable: true, minimizable: false, title: `${APP_NAME} — قاعدة البيانات`, icon: ICON, autoHideMenuBar: true,
    webPreferences: { contextIsolation: true, nodeIntegration: false, preload: path.join(__dirname, 'db-setup-preload.js') },
  });
  setupWin.loadFile(path.join(__dirname, 'db-setup.html'));
  const p = firstRun ? new Promise((resolve) => { setupDone = resolve; }) : Promise.resolve();
  setupWin.on('closed', () => {
    setupWin = null;
    // إغلاق نافذة أول تشغيل بدون اختيار = الخروج (لا نشغّل على قاعدة غير محددة)
    if (setupDone) { setupDone = null; quitting = true; app.quit(); }
  });
  return p;
}

/** اختيار صفحة «قاعدة البيانات» في التسطيب (installer.nsh) — يُقرأ مرة واحدة ثم يُحذف */
let preferredDb = null;
function takeInstallerChoice() {
  const f = path.join(DATA, 'db-choice.txt');
  let v = '';
  try { v = fs.readFileSync(f, 'utf8').replace(/^﻿/, '').trim(); } catch { return null; }
  try { fs.unlinkSync(f); } catch {}
  return v === 'mssql' || v === 'sqlite' ? v : null;
}

/** تحديد القاعدة قبل التشغيل: العملاء الحاليون يبقون على الافتراضية، والتثبيت الجديد يختار */
async function ensureDatabaseChoice() {
  const choice = takeInstallerChoice();
  if (choice) log(`installer database choice: ${choice}`);
  // اختار SQL Server في التسطيب → شاشة بيانات الاتصال قبل التشغيل (ونقل البيانات الحالية لو موجودة)
  if (choice === 'mssql' && !isMssql()) { preferredDb = 'mssql'; await openDbSetup(true); return; }
  // اختار الافتراضية في تسطيب جديد → بدون أي شاشة
  if (choice === 'sqlite' && !config.database) { config.database = { type: 'sqlite' }; saveConfig(); return; }
  if (!config.database) {
    if (hasLocalData()) { config.database = { type: 'sqlite' }; saveConfig(); return; }
    await openDbSetup(true);
    return;
  }
  if (isMssql() && config.database.auth !== 'windows') {
    try { dbx.decryptPassword(safeStorage, config.database.password); } catch {
      config.database = { ...config.database, password: '' };
      await openDbSetup(true, 'تعذر قراءة كلمة سر SQL Server المحفوظة (ربما مستخدم ويندوز مختلف) — أعد إدخالها.');
    }
  }
}

app.on('second-instance', showWindow);
app.on('window-all-closed', (e) => e.preventDefault?.());
app.on('before-quit', () => { quitting = true; if (server) server.kill(); });

app.whenReady().then(async () => {
  ensureDirs();
  config = loadConfig();
  log(`HRHub desktop ${app.getVersion()} — data: ${DATA}`);
  await ensureDatabaseChoice();
  log(`database: ${isMssql() ? `sqlserver ${config.database.server}${config.database.instance ? '\\' + config.database.instance : ':' + config.database.port}/${config.database.database}` : 'sqlite'}`);
  buildTray();
  const hidden = process.argv.includes('--hidden');
  if (!hidden) createWindow();

  try { backup(false); } catch (e) { log(`backup failed: ${e}`); }
  let synced = await syncDatabase();
  // SQL Server: عند تشغيل ويندوز قد يبدأ البرنامج قبل خدمة SQL — ننتظر حتى دقيقتين
  for (let i = 0; isMssql() && synced !== true && /P1001|Can't reach|timed out|ECONNREFUSED/i.test(String(synced)) && i < 12; i++) {
    await new Promise((r) => setTimeout(r, 10_000));
    synced = await syncDatabase();
  }
  if (synced !== true && isMssql()) {
    const choice = dialog.showMessageBoxSync({
      type: 'error', title: APP_NAME, buttons: ['إعدادات قاعدة البيانات', 'إعادة المحاولة', 'خروج'], defaultId: 1, cancelId: 2,
      message: 'تعذر الاتصال بقاعدة بيانات SQL Server',
      detail: `${dbx.explain({ message: String(synced) })}\n\nالتفاصيل في:\n${path.join(LOG_DIR, 'server.log')}`,
    });
    if (choice === 0) { openDbSetup(false); return; }
    quitting = true;
    if (choice === 1) app.relaunch();
    app.exit(0);
    return;
  }
  if (synced !== true) {
    dialog.showErrorBox(APP_NAME, `تعذر تحديث قاعدة البيانات. البيانات لم تُمس.\n\nالتفاصيل في:\n${path.join(LOG_DIR, 'server.log')}`);
  }
  if (isMssql()) backupSql(false).catch((e) => log(`sql backup failed: ${e}`));
  // البوابة الأمامية: أجهزة البصمة الحديثة (SpeedFace وغيرها) ترسل HTTPS على نفس المنفذ
  if (config.httpsGateway !== false) {
    try {
      internalPort = await freePort();
      await startFront({ port: config.port, targetPort: internalPort, certDir: path.join(DATA, 'tls'), log });
      log(`gateway on ${config.port} (http + https) -> 127.0.0.1:${internalPort}`);
    } catch (e) {
      log(`gateway failed (${e.message}) — server listens directly on ${config.port}`);
      internalPort = null;
    }
  }
  startServer();
  const ok = await waitForServer();
  if (!ok) {
    dialog.showErrorBox(APP_NAME, `لم يبدأ السيرفر على المنفذ ${config.port}.\nربما برنامج آخر يستخدم نفس المنفذ — غيّر "port" في:\n${path.join(DATA, 'config.json')}`);
    return;
  }
  if (win) win.loadURL(`http://127.0.0.1:${config.port}`);
});
