// SQL Server: حقل اختياري @unique بيمنع أكتر من سجل فاضي — نسخة تجهيز الجداول بتشيله وتحط فهرس عادي
import { describe, it, expect } from 'vitest';
import fs from 'fs';
import { toMssql, toMssqlPush, relaxedUniques } from '../scripts/mssql-schema.mjs';

const real: string = toMssql(fs.readFileSync('prisma/schema.prisma', 'utf8'));
const push: string = toMssqlPush(real);

describe('SQL Server push schema', () => {
  it('lists exactly the optional unique fields', () => {
    expect(relaxedUniques(real)).toEqual([
      { table: 'User', name: 'User_employeeId_key' },
      { table: 'Employee', name: 'Employee_photoId_key' },
      { table: 'Employee', name: 'Employee_civilId_key' },
    ]);
  });
  it('drops @unique only on optional fields, keeps required uniques', () => {
    expect(push).not.toMatch(/civilId\s+String\?[^\n]*@unique/);
    expect(push).not.toMatch(/employeeId\s+String\?[^\n]*@unique/);
    expect(push).toMatch(/username\s+String @unique/);
    expect(push).toMatch(/@@index\(\[civilId\]\)/);
  });
  it('turns the matching 1:1 back-relations into lists and nothing else', () => {
    expect(push).toMatch(/userAccount\s+User\[\]\s+@relation\("UserEmployee"\)/);
    expect(push).toMatch(/empPhoto\s+Employee\[\]\s+@relation\("EmpPhoto"\)/);
    const changed = real.split('\n').filter((l) => !push.split('\n').includes(l));
    expect(changed).toHaveLength(5);
  });
});
