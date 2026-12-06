// التقارير: الأيام الأحدث فوق، وداخل اليوم بترتيب الوقت (الدخول ثم الخروج)
import { describe, it, expect } from 'vitest';
import { newestDaysFirst } from '@/lib/punch-types';
import { groupByEmployee } from '@/lib/report-summary';

const day = (d: Date) => new Date(d.getTime() + 3 * 3600_000).toISOString().slice(0, 10);
const p = (code: string, iso: string) => ({ code, punchTime: new Date(iso) });

describe('report order', () => {
  it('punches: per employee, newest punch first (also inside the day)', () => {
    const logs = [
      p('2', '2026-12-01T05:00:00Z'), p('10', '2026-12-01T05:00:00Z'),
      p('2', '2026-12-05T13:00:00Z'), p('2', '2026-12-05T05:00:00Z'), p('2', '2026-12-03T05:00:00Z'),
    ];
    const out = newestDaysFirst(logs, (l) => l.code, day).map((l) => `${l.code} ${l.punchTime.toISOString().slice(5, 13)}`);
    expect(out).toEqual(['2 12-05T13', '2 12-05T05', '2 12-03T05', '2 12-01T05', '10 12-01T05']);
  });

  it('grouped tables: newest date first inside each employee', () => {
    const headers = ['الموظف', 'الرقم', 'التاريخ', 'الوقت', 'تأخير (د)'];
    const rows = [
      ['أحمد', '1', '2026-12-01', '08:10', 10],
      ['أحمد', '1', '2026-12-04', '08:05', 5],
      ['أحمد', '1', '2026-12-02', '08:20', 20],
    ];
    const g = groupByEmployee(headers, rows).filter((r) => !r.subtotal).map((r) => r.row[2]);
    expect(g).toEqual(['2026-12-04', '2026-12-02', '2026-12-01']);
  });
});

describe('report order inside a day', () => {
  it('grouped tables: newest time first inside the same day', () => {
    const headers = ['الموظف', 'الرقم', 'التاريخ', 'الوقت'];
    const rows = [
      ['أحمد', '1', '2026-12-04', '08:05'],
      ['أحمد', '1', '2026-12-04', '17:00'],
      ['أحمد', '1', '2026-12-03', '08:00'],
    ];
    const g = groupByEmployee(headers, rows).filter((r) => !r.subtotal).map((r) => `${r.row[2]} ${r.row[3]}`);
    expect(g).toEqual(['2026-12-04 17:00', '2026-12-04 08:05', '2026-12-03 08:00']);
  });
});
