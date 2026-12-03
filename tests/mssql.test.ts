// النسخة المكتبية على Microsoft SQL Server: تحويل الـ schema + قواعد الحذف + نص الاتصال
import { describe, it, expect } from 'vitest';
import fs from 'fs';
import path from 'path';
import { createRequire } from 'module';
import { toMssql } from '../scripts/mssql-schema.mjs';
import { relationRules } from '@/lib/mssql-relations';

const require = createRequire(import.meta.url);
const { mssqlUrl } = require('../desktop/db.js');
const original = fs.readFileSync(path.join(__dirname, '..', 'prisma', 'schema.prisma'), 'utf8');
const out = toMssql(original);

describe('SQL Server schema', () => {
  it('uses sqlserver and a separate client', () => {
    expect(out).toContain('provider = "sqlserver"');
    expect(out).toContain('output   = "../node_modules/.prisma/client-mssql"');
    expect(out).not.toMatch(/provider\s*=\s*"postgresql"/);
  });

  it('every relation is NoAction in the database', () => {
    const rels = out.match(/@relation\([^)]*fields:[^)]*\)/g) || [];
    expect(rels.length).toBeGreaterThan(20);
    for (const r of rels) expect(r).toMatch(/onDelete: NoAction, onUpdate: NoAction\)$/);
  });

  it('keeps the original delete behaviour as notes (Cascade + SetNull)', () => {
    const lines = original.replace(/\r\n/g, '\n').split('\n').filter((l) => /@relation\([^)]*fields:/.test(l) && !l.trim().startsWith('//'));
    const expected = lines.filter((l) => /onDelete:\s*(Cascade|SetNull)/.test(l) || (!/onDelete:/.test(l) && /^\s*\w+\s+\w+\?/.test(l))).length;
    expect((out.match(/hrhub:onDelete=(Cascade|SetNull)/g) || []).length).toBe(expected);
    // مثال: حذف موظف يحذف عقوده، وحذف قسم أب يفرّغ parentId في الأقسام الفرعية
    expect(out).toMatch(/\/\/\/ hrhub:onDelete=Cascade\n\s*employee\s+Employee\s+@relation\(fields: \[employeeId\]/);
    expect(out).toMatch(/\/\/\/ hrhub:onDelete=SetNull\n\s*parent\s+Department\?/);
  });

  it('every text column has an explicit SQL Server size', () => {
    const fields = out.split('\n').filter((l) => /^\s*\w+\s+String\??(\s|$)/.test(l));
    expect(fields.length).toBeGreaterThan(50);
    for (const f of fields) expect(f).toMatch(/@db\.NVarChar\((191|Max)\)/);
    // المفاتيح والفهارس لا تكون NVARCHAR(MAX)
    expect(out).toMatch(/\n\s*code\s+String\s+@unique @db\.NVarChar\(191\)/);
    expect(out).toMatch(/\n\s*key\s+String\s+@id @db\.NVarChar\(191\)/);
  });

  it('relation rules read from the schema notes', () => {
    const rules = relationRules([
      { name: 'Contract', fields: [{ name: 'employee', type: 'Employee', documentation: 'hrhub:onDelete=Cascade', relationFromFields: ['employeeId'], relationToFields: ['id'] }] },
      { name: 'Department', fields: [{ name: 'parent', type: 'Department', documentation: 'hrhub:onDelete=SetNull', relationFromFields: ['parentId'], relationToFields: ['id'] }] },
      { name: 'AuditLog', fields: [{ name: 'user', type: 'User', relationFromFields: ['userId'], relationToFields: ['id'] }] },
    ]);
    expect(rules.get('Employee')).toEqual([{ child: 'Contract', fks: ['employeeId'], refs: ['id'], action: 'Cascade' }]);
    expect(rules.get('Department')?.[0].action).toBe('SetNull');
    expect(rules.has('User')).toBe(false);
  });
});

describe('SQL Server connection string', () => {
  it('sql login with port', () => {
    expect(mssqlUrl({ server: 'localhost', port: 1433, database: 'ADAMAS', auth: 'sql', user: 'sa' }, 'Pass123'))
      .toBe('sqlserver://localhost:1433;database=ADAMAS;user=sa;password=Pass123;encrypt=true;trustServerCertificate=true;connectTimeout=15');
  });
  it('named instance + windows login', () => {
    expect(mssqlUrl({ server: 'SRV', instance: 'SQLEXPRESS', database: 'HR', auth: 'windows', encrypt: false }, ''))
      .toBe('sqlserver://SRV\\SQLEXPRESS;database=HR;integratedSecurity=true;encrypt=false;trustServerCertificate=true;connectTimeout=15');
  });
  it('escapes special characters in the password', () => {
    expect(mssqlUrl({ server: 'x', database: 'd', auth: 'sql', user: 'u' }, 'a;b}c')).toContain('password={a;b}}c};');
  });
});
