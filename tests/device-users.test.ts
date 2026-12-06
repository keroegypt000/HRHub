// مسح مستخدمين من جهاز البصمة نفسه
import { describe, it, expect, vi } from 'vitest';
vi.mock('@/lib/db', () => ({ db: {} }));
import { deleteCommands } from '@/lib/zk/device-users';
import { recordIsAdmin, buildUserRecord } from '@/lib/zk/local';

describe('device user delete', () => {
  it('ADMS attendance devices: one DELETE USERINFO per user', () => {
    expect(deleteCommands('005', false)).toEqual(['DATA DELETE USERINFO PIN=005']);
  });

  it('SpeedFace (acc): removes door access, templates, photo, then the user', () => {
    const c = deleteCommands('100100', true);
    expect(c[c.length - 1]).toBe('DATA DELETE user Pin=100100');
    expect(c).toContain('DATA DELETE templatev10 Pin=100100');
    expect(c).toContain('DATA DELETE userauthorize Pin=100100');
  });

  it('cannot inject extra fields through the pin', () => {
    expect(deleteCommands('5\tName=x', false)).toEqual(['DATA DELETE USERINFO PIN=5Namex']);
  });

  it('reads the admin flag from the device record', () => {
    const r = buildUserRecord(28, 3, '7', 'A');
    expect(recordIsAdmin(r)).toBe(false);
    r[2] = 14;
    expect(recordIsAdmin(r)).toBe(true);
    const r72 = buildUserRecord(72, 3, '7', 'A');
    r72[2] = 14;
    expect(recordIsAdmin(r72)).toBe(true);
  });
});
