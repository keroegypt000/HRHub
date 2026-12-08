// اختيار قاعدة البيانات للنسخة المكتبية: الافتراضية (SQLite داخل البرنامج) أو Microsoft SQL Server موجود عند العميل.
// الإعداد محفوظ في config.json → database، وكلمة سر SQL مشفرة بتشفير ويندوز (DPAPI عبر safeStorage).
const { spawn } = require('child_process');

/** قيمة داخل نص الاتصال: الرموز الخاصة تُحاط بأقواس {} */
function esc(v) {
  const s = String(v ?? '');
  return /[;=[\]{}]/.test(s) ? '{' + s.replace(/}/g, '}}') + '}' : s;
}

/** نص اتصال Prisma لـ SQL Server */
function mssqlUrl(d, password, database = d.database) {
  let host = (d.server || 'localhost').trim();
  if (d.instance && d.instance.trim()) host += `\\${d.instance.trim()}`;
  else host += `:${Number(d.port) || 1433}`;
  const parts = [`sqlserver://${host}`, `database=${esc(database)}`];
  if (d.auth === 'windows') parts.push('integratedSecurity=true');
  else parts.push(`user=${esc(d.user)}`, `password=${esc(password)}`);
  parts.push(`encrypt=${d.encrypt === false ? 'false' : 'true'}`, 'trustServerCertificate=true', 'connectTimeout=15');
  return parts.join(';');
}

function encryptPassword(safeStorage, plain) {
  if (!plain) return '';
  try { if (safeStorage.isEncryptionAvailable()) return 'dpapi:' + safeStorage.encryptString(plain).toString('base64'); } catch {}
  return 'plain:' + Buffer.from(plain, 'utf8').toString('base64');
}
function decryptPassword(safeStorage, stored) {
  if (!stored) return '';
  if (stored.startsWith('dpapi:')) return safeStorage.decryptString(Buffer.from(stored.slice(6), 'base64'));
  if (stored.startsWith('plain:')) return Buffer.from(stored.slice(6), 'base64').toString('utf8');
  return stored;
}

/** تشغيل كود قصير بعملاء Prisma الموجودين داخل السيرفر — يرجع آخر سطر JSON */
function runNode(serverDir, code, env, onLine, timeoutMs = 600_000) {
  return new Promise((resolve) => {
    const p = spawn(process.execPath, ['-e', code], {
      cwd: serverDir, windowsHide: true,
      env: { ...process.env, ELECTRON_RUN_AS_NODE: '1', PRISMA_HIDE_UPDATE_MESSAGE: '1', CHECKPOINT_DISABLE: '1', ...env },
    });
    let out = ''; let err = '';
    const t = setTimeout(() => p.kill(), timeoutMs);
    p.stdout.on('data', (d) => (out += d));
    p.stderr.on('data', (d) => {
      err += d;
      if (onLine) for (const l of String(d).split('\n')) { try { onLine(JSON.parse(l)); } catch {} }
    });
    p.on('close', () => {
      clearTimeout(t);
      const last = out.trim().split('\n').pop() || '';
      try { resolve(JSON.parse(last)); } catch { resolve({ ok: false, message: (err || out || 'no output').trim().slice(-800) }); }
    });
  });
}

const TEST_CODE = `
const { PrismaClient } = require('.prisma/client-mssql/default');
(async () => {
  const c = new PrismaClient({ datasourceUrl: process.env.DATABASE_URL });
  try {
    const r = await c.$queryRawUnsafe("SELECT CAST(SERVERPROPERTY('ProductVersion') AS nvarchar(64)) AS v, CAST(SERVERPROPERTY('Edition') AS nvarchar(128)) AS e, DB_NAME() AS db");
    console.log(JSON.stringify({ ok: true, version: r[0].v, edition: r[0].e, database: r[0].db }));
  } catch (e) {
    console.log(JSON.stringify({ ok: false, code: e.errorCode || e.code || '', message: String(e.message || e) }));
  } finally { await c.$disconnect().catch(() => {}); }
})();`;

/** رسالة عربية واضحة حسب خطأ Prisma */
function explain(r) {
  const m = r.message || '';
  if (r.code === 'P1001' || /Can't reach|ETIMEDOUT|ECONNREFUSED|timed out/i.test(m))
    return 'لا يمكن الوصول لسيرفر SQL. تأكد من اسم السيرفر/الـ Instance، وأن خدمة SQL Server تعمل، وأن TCP/IP مفعّل، وأن الجدار الناري يسمح بالمنفذ (1433) — ولو تستخدم Instance مسمّى تأكد أن خدمة SQL Server Browser تعمل.';
  if (r.code === 'P1000' || /Login failed|authentication/i.test(m))
    return 'اسم المستخدم أو كلمة السر غير صحيحة، أو تسجيل الدخول بحسابات SQL غير مفعّل على السيرفر (Mixed Mode).';
  if (r.code === 'P1003' || /does not exist|Cannot open database/i.test(m))
    return 'قاعدة البيانات غير موجودة.';
  if (r.code === 'P1011' || /TLS|certificate|encrypt/i.test(m))
    return 'مشكلة في تشفير الاتصال — جرّب إلغاء خيار «تشفير الاتصال».';
  return m.split('\n').filter(Boolean).slice(-2).join(' ').slice(0, 400) || 'خطأ غير معروف';
}

/** اختبار الاتصال: لو القاعدة غير موجودة نتأكد من بيانات الدخول على master (البرنامج سينشئها) */
async function testMssql(serverDir, d, password) {
  const r = await runNode(serverDir, TEST_CODE, { DATABASE_URL: mssqlUrl(d, password) }, null, 60_000);
  if (r.ok) return { ok: true, message: `تم الاتصال ✓ — ${r.edition || 'SQL Server'} (${r.version}) — قاعدة البيانات «${r.database}» موجودة` };
  const first = explain(r);
  if (first === 'قاعدة البيانات غير موجودة.') {
    const m = await runNode(serverDir, TEST_CODE, { DATABASE_URL: mssqlUrl(d, password, 'master') }, null, 60_000);
    if (m.ok) return { ok: true, willCreate: true, message: `تم الاتصال ✓ — ${m.edition || 'SQL Server'} (${m.version}). قاعدة البيانات «${d.database}» غير موجودة وسيُنشئها البرنامج تلقائيًا (يلزم صلاحية إنشاء قواعد البيانات).` };
    return { ok: false, message: explain(m) };
  }
  return { ok: false, message: first, detail: (r.message || '').slice(0, 600) };
}

/** نقل البيانات من القاعدة الافتراضية إلى SQL Server (مرة واحدة، والقاعدة الهدف فارغة) */
const MIGRATE_CODE = `
const S = require('.prisma/client/default');
const M = require('.prisma/client-mssql/default');
(async () => {
  const src = new S.PrismaClient({ datasourceUrl: process.env.SRC_URL });
  const dst = new M.PrismaClient({ datasourceUrl: process.env.DATABASE_URL });
  const dlg = (n) => n[0].toLowerCase() + n.slice(1);
  const models = M.Prisma.dmmf.datamodel.models;
  let total = 0; let off = false;
  try {
    for (const m of models) {
      if ((await dst[dlg(m.name)].count()) > 0) throw new Error('NOT_EMPTY:' + m.name);
    }
    await dst.$executeRawUnsafe("EXEC sp_MSforeachtable 'ALTER TABLE ? NOCHECK CONSTRAINT ALL'"); off = true;
    for (const m of models) {
      const d = dlg(m.name);
      const ids = m.primaryKey ? m.primaryKey.fields : m.fields.filter((f) => f.isId).map((f) => f.name);
      const orderBy = ids.map((f) => ({ [f]: 'asc' }));
      let skip = 0;
      for (;;) {
        const rows = await src[d].findMany({ skip, take: 500, orderBy });
        if (!rows.length) break;
        await dst[d].createMany({ data: rows });
        skip += rows.length; total += rows.length;
        console.error(JSON.stringify({ progress: m.name, count: skip }));
      }
    }
    console.log(JSON.stringify({ ok: true, total }));
  } catch (e) {
    console.log(JSON.stringify({ ok: false, message: String(e.message || e) }));
  } finally {
    if (off) await dst.$executeRawUnsafe("EXEC sp_MSforeachtable 'ALTER TABLE ? WITH CHECK CHECK CONSTRAINT ALL'").catch((e) => console.error(String(e)));
    await src.$disconnect().catch(() => {}); await dst.$disconnect().catch(() => {});
  }
})();`;

function migrateToMssql(serverDir, sqliteUrl, url, onProgress) {
  return runNode(serverDir, MIGRATE_CODE, { SRC_URL: sqliteUrl, DATABASE_URL: url }, onProgress, 3_600_000);
}

/** نسخة احتياطية على سيرفر SQL (مجلد النسخ الافتراضي للسيرفر) — 7 ملفات متجددة بأيام الأسبوع + يدوية */
function backupMssql(serverDir, url, database, name) {
  const db = String(database).replace(/]/g, ']]');
  const file = String(name).replace(/'/g, "''");
  const code = `
const { PrismaClient } = require('.prisma/client-mssql/default');
(async () => {
  const c = new PrismaClient({ datasourceUrl: process.env.DATABASE_URL });
  try {
    await c.$executeRawUnsafe("BACKUP DATABASE [${db}] TO DISK = N'${file}' WITH INIT, NAME = N'ADAMAS backup'");
    const r = await c.$queryRawUnsafe("SELECT TOP 1 physical_device_name AS f FROM msdb.dbo.backupmediafamily f JOIN msdb.dbo.backupset s ON s.media_set_id = f.media_set_id WHERE s.database_name = DB_NAME() ORDER BY s.backup_finish_date DESC").catch(() => []);
    console.log(JSON.stringify({ ok: true, file: (r[0] && r[0].f) || '${file}' }));
  } catch (e) { console.log(JSON.stringify({ ok: false, message: String(e.message || e) })); }
  finally { await c.$disconnect().catch(() => {}); }
})();`;
  return runNode(serverDir, code, { DATABASE_URL: url }, null, 600_000);
}

const RELAX_CODE = `
const { PrismaClient } = require('.prisma/client-mssql/default');
(async () => {
  const c = new PrismaClient({ datasourceUrl: process.env.DATABASE_URL });
  const want = JSON.parse(process.env.RELAX_LIST || '[]');
  const dropped = [];
  try {
    for (const w of want) {
      if (!/^\\w+$/.test(w.table) || !/^\\w+$/.test(w.name)) continue;
      const rows = await c.$queryRawUnsafe(
        "SELECT CAST(i.is_unique_constraint AS int) AS uc FROM sys.indexes i JOIN sys.tables t ON t.object_id = i.object_id " +
        "WHERE SCHEMA_NAME(t.schema_id) = 'dbo' AND t.name = @P1 AND i.name = @P2 AND i.is_unique = 1 AND i.is_primary_key = 0", w.table, w.name);
      if (!rows.length) continue;
      const sql = rows[0].uc ? 'ALTER TABLE [dbo].[' + w.table + '] DROP CONSTRAINT [' + w.name + ']' : 'DROP INDEX [' + w.name + '] ON [dbo].[' + w.table + ']';
      await c.$executeRawUnsafe(sql);
      dropped.push(w.name);
    }
    console.log(JSON.stringify({ ok: true, dropped }));
  } catch (e) { console.log(JSON.stringify({ ok: false, message: String(e && e.message || e) })); }
  finally { await c.$disconnect(); }
})();
`;

/** يشيل قيود UNIQUE القديمة من الحقول الاختيارية (لا يمس أي بيانات) — قبل تجهيز الجداول */
function relaxUniques(serverDir, url, list) {
  return runNode(serverDir, RELAX_CODE, { DATABASE_URL: url, RELAX_LIST: JSON.stringify(list || []) }, null, 120_000);
}

module.exports = { relaxUniques, mssqlUrl, encryptPassword, decryptPassword, testMssql, migrateToMssql, backupMssql, explain };
