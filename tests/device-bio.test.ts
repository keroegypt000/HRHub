// نقل الكارت وكلمة السر والبصمة بين أجهزة الشبكة: باقي سجل المستخدم ما يتغيرش
import { describe, it, expect } from 'vitest';
import { buildUserRecord, bioFields, withCardPassword, decodeTemplates } from '@/lib/zk/local';
import { parseFields } from '@/lib/zk/bio-store';
import { attUserCreate, accUserCreate } from '@/lib/zk/user-records';

describe('card and password on device user records', () => {
  for (const size of [28, 72] as const) {
    it(`${size}-byte record: sets card/password and keeps uid, pin, name, privilege`, () => {
      const rec = buildUserRecord(size, 7, '5', 'Ahmed');
      rec[2] = 14; // مدير
      expect(bioFields(rec)).toEqual({ card: '', password: '' });
      const out = withCardPassword(rec, '5393344', '1234');
      expect(bioFields(out)).toEqual({ card: '5393344', password: '1234' });
      expect(out.readUInt16LE(0)).toBe(7);
      expect(out[2]).toBe(14);
      const nameAt = size === 28 ? 8 : 11;
      expect(out.subarray(nameAt, nameAt + 5).toString()).toBe('Ahmed');
      // نفس الطول ونفس كل البايتات خارج الكارت وكلمة السر
      const diff = [...out].map((b, i) => (b !== rec[i] ? i : -1)).filter((i) => i >= 0);
      const allowed = size === 28 ? [3, 4, 5, 6, 7, 16, 17, 18, 19] : [3, 4, 5, 6, 7, 8, 9, 10, 35, 36, 37, 38];
      expect(diff.every((i) => allowed.includes(i))).toBe(true);
    });
  }
  it('rejects a non-numeric card', () => {
    const rec = buildUserRecord(28, 1, '9', 'X');
    expect(bioFields(withCardPassword(rec, 'abc')).card).toBe('');
  });
});

describe('fingerprint templates', () => {
  it('decodes the device template list', () => {
    const t1 = Buffer.from([1, 2, 3, 4]); const t2 = Buffer.from([9, 9]);
    const rec = (uid: number, fid: number, t: Buffer) => { const h = Buffer.alloc(6); h.writeUInt16LE(6 + t.length, 0); h.writeUInt16LE(uid, 2); h[4] = fid; h[5] = 1; return Buffer.concat([h, t]); };
    const body = Buffer.concat([rec(3, 0, t1), rec(4, 6, t2)]);
    const size = Buffer.alloc(4); size.writeUInt32LE(body.length, 0);
    const out = decodeTemplates(Buffer.concat([size, body]));
    expect(out.map((x) => [x.uid, x.fid, x.valid, [...x.tmpl]])).toEqual([[3, 0, 1, [1, 2, 3, 4]], [4, 6, 1, [9, 9]]]);
  });
});

describe('sync switches', () => {
  it('defaults to name only, unknown values are off', () => {
    expect(parseFields(undefined)).toEqual({ name: true, card: false, password: false, finger: false });
    expect(parseFields({ card: true, finger: 1, name: false })).toEqual({ name: false, card: true, password: false, finger: true });
  });
  it('new users carry card and password, without tab injection', () => {
    expect(attUserCreate('5', 'A', '123', '9\t9')).toContain('Passwd=99\tCard=123\t');
    expect(accUserCreate('5', 'A', '123', '77')[0]).toContain('CardNo=123\tPin=5\tPassword=77\t');
  });
});
