// صفحة الموظف: الكارت وكلمة السر والبصمات والوجه
import { describe, it, expect } from 'vitest';
import { mergeDeviceData, deviceUserRow, fingerName } from '@/lib/zk/employee-device-data';

const base = { pin: '100100', devices: [], photo: null, showPassword: true };

describe('employee device data', () => {
  it('names fingers by ZKTeco number', () => {
    expect(fingerName(5)).toBe('إبهام اليد اليمنى');
    expect(fingerName(0)).toBe('خنصر اليد اليسرى');
    expect(fingerName(12)).toBe('صباع 12');
  });

  it('reads SpeedFace user records (card, password, admin)', () => {
    const r = deviceUserRow('SpeedFace', { pin: '100100', cardno: '8326906', password: '1238520', privilege: '14' });
    expect(r).toEqual({ device: 'SpeedFace', card: '8326906', hasPassword: true, admin: true });
    expect(deviceUserRow('X', { pin: '1', cardno: '0' }).card).toBe('');
  });

  it('program values win; device fills the gaps', () => {
    const devices = [{ name: 'SpeedFace', rec: { pin: '100100', cardno: '8326906', password: '1238520' } }];
    const fromDevice = mergeDeviceData({ ...base, bio: null, devices });
    expect(fromDevice.card).toBe('8326906');
    expect(fromDevice.password).toBe('1238520');
    const own = mergeDeviceData({ ...base, bio: { card: '555', password: '42' }, devices });
    expect(own.card).toBe('555');
    expect(own.password).toBe('42');
    expect(own.onDevices[0].card).toBe('8326906'); // الجهاز يفضل ظاهر زي ما هو
  });

  it('hides the password from users without write permission', () => {
    const d = mergeDeviceData({ ...base, bio: { password: '42' }, showPassword: false });
    expect(d.password).toBeNull();
    expect(d.hasPassword).toBe(true);
  });

  it('lists stored fingers sorted (read-only) and detects a face from the device photo', () => {
    const d = mergeDeviceData({
      ...base, bio: { fingers: [{ fid: 6, tmpl: 'QUFB' }, { fid: 5, tmpl: 'QUFBQUFB' }], from: 'cave1' },
      photo: { id: 'f1', fileName: 'device-100100.jpg' },
    });
    expect(d.fingers.map((f) => f.fid)).toEqual([5, 6]);
    expect(d.fingers[0]).toMatchObject({ name: 'إبهام اليد اليمنى', size: 6, from: 'cave1' });
    expect(d.face).toEqual({ registered: true, photoId: 'f1' });
    expect(mergeDeviceData({ ...base, bio: null, photo: { id: 'x', fileName: 'me.jpg' } }).face.registered).toBe(false);
  });
});
