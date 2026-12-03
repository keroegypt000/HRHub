// تحويل prisma/schema.prisma إلى نسخة Microsoft SQL Server (للنسخة المكتبية عند اختيار SQL Server)
// - الحقول النصية: NVARCHAR(MAX) للنصوص الطويلة (صور/JSON/ملاحظات)، و NVARCHAR(191) للمفاتيح والفهارس
//   (SQL Server لا يقبل فهرسة NVARCHAR(MAX)، وحد طول مفتاح الفهرس 1700 بايت)
// - العلاقات: SQL Server يرفض مسارات الحذف المتتالي المتعددة والعلاقات الذاتية بـ Cascade/SetNull،
//   فكل القيود تصبح NoAction، والسلوك الأصلي (Cascade / SetNull) يُكتب كتعليق «/// hrhub:onDelete=..»
//   ويقرؤه src/lib/mssql-relations.ts وقت التشغيل لينفذه قبل الحذف — نفس نتيجة SQLite و PostgreSQL.
// - عميل منفصل في node_modules/.prisma/client-mssql (يُختار وقت التشغيل بـ HRHUB_DB=mssql)

const KEY_LEN = 191;

export function toMssql(schema) {
  let s = schema.replace(/^﻿/, '').replace(/\r\n/g, '\n');
  s = s.replace(/provider\s*=\s*"(postgresql|sqlite)"/, 'provider = "sqlserver"');
  s = s.replace(/(generator client \{[^}]*provider\s*=\s*"prisma-client-js")/, '$1\n  output   = "../node_modules/.prisma/client-mssql"');

  return s.replace(/model (\w+) \{([\s\S]*?)\n\}/g, (_all, name, body) => {
    const lines = body.split('\n');
    const keys = new Set();
    const indexedFirst = new Set(); // أول عمود في فهرس/مفتاح موجود
    const fks = [];
    for (const l of lines) {
      const t = l.trim();
      const block = /^@@(index|unique|id)\(\[([^\]]+)\]/.exec(t);
      if (block) {
        const cols = block[2].split(',').map((c) => c.trim().replace(/\(.*$/, ''));
        cols.forEach((c) => keys.add(c));
        indexedFirst.add(cols[0]);
        continue;
      }
      const field = /^(\w+)\s+(\w+)(\??)(\[\])?\s*(.*)$/.exec(t);
      if (!field || t.startsWith('//') || t.startsWith('@@')) continue;
      const attrs = field[5];
      if (/@id\b|@unique\b/.test(attrs.split('//')[0])) { keys.add(field[1]); indexedFirst.add(field[1]); }
      const rel = /fields:\s*\[([^\]]+)\]/.exec(attrs);
      if (rel) for (const c of rel[1].split(',').map((x) => x.trim())) { keys.add(c); fks.push(c); }
    }
    const out = [];
    for (const l of lines) {
      // العلاقات: NoAction في القاعدة + السلوك الأصلي كتعليق توثيق
      const r = /^(\s*)(\w+)(\s+)(\w+)(\??)(\s+.*?)@relation\(([^)]*fields:[^)]*)\)(.*)$/.exec(l);
      if (r && !l.trim().startsWith('//')) {
        const [, ind, fname, sp, type, opt, mid, inner, tail] = r;
        const explicit = /onDelete:\s*(\w+)/.exec(inner)?.[1];
        const action = explicit || (opt ? 'SetNull' : 'Restrict');
        const clean = inner.replace(/,\s*onDelete:\s*\w+/, '').replace(/,\s*onUpdate:\s*\w+/, '');
        if (action === 'Cascade' || action === 'SetNull') out.push(`${ind}/// hrhub:onDelete=${action}`);
        out.push(`${ind}${fname}${sp}${type}${opt}${mid}@relation(${clean}, onDelete: NoAction, onUpdate: NoAction)${tail}`);
        continue;
      }
      const m = /^(\s*)(\w+)(\s+)String(\??)(\s*)(.*)$/.exec(l);
      if (!m || l.trim().startsWith('//')) { out.push(l); continue; }
      const [, ind, fname, sp, opt, , rest] = m;
      const ci = rest.indexOf('//');
      const attrs = (ci >= 0 ? rest.slice(0, ci) : rest).trim();
      const comment = ci >= 0 ? ' ' + rest.slice(ci) : '';
      if (/@db\./.test(attrs)) { out.push(l); continue; }
      const db = keys.has(fname) ? `@db.NVarChar(${KEY_LEN})` : '@db.NVarChar(Max)';
      out.push(`${ind}${fname}${sp}String${opt} ${[attrs, db].filter(Boolean).join(' ')}${comment}`);
    }
    // فهارس لمفاتيح العلاقات (SQL Server لا يفهرس المفاتيح الأجنبية تلقائيًا)
    const extra = [...new Set(fks)].filter((c) => !indexedFirst.has(c)).map((c) => `  @@index([${c}])`);
    return `model ${name} {${out.join('\n')}${extra.length ? '\n' + extra.join('\n') : ''}\n}`;
  });
}

// تشغيل مباشر: node scripts/mssql-schema.mjs > prisma/schema-mssql.prisma
if (process.argv[1] && import.meta.url.endsWith(process.argv[1].replace(/\\/g, '/').split('/').pop())) {
  const fs = await import('fs');
  const path = await import('path');
  const src = path.resolve(path.dirname(new URL(import.meta.url).pathname.replace(/^\/(\w:)/, '$1')), '..', 'prisma', 'schema.prisma');
  process.stdout.write(toMssql(fs.readFileSync(src, 'utf8')));
}
