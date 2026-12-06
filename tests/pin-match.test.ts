// رقم البصمة على الجهاز «5» = الموظف «005» في البرنامج + رفع الموظفين للجهاز
import { describe, it, expect } from 'vitest';
import { pinVariants, devicePin, samePin, pickEmployee, AUTO_NOTE } from '@/lib/pin-match';
import { buildUserRecord, decodeUserRecords } from '@/lib/zk/local';
import { attUserCreate, accUserCreate } from '@/lib/zk/user-records';

const emp = (id: string, code: string, pin: string | null = null, auto = false) => ({ id, code, pin, notes: auto ? `${AUTO_NOTE} (جهاز)` : null });

describe('pin matching ignores leading zeros', () => {
  it('variants and device form', () => {
    expect(pinVariants('5')).toEqual(expect.arrayContaining(['5', '05', '005', '0005']));
    expect(pinVariants('005')).toEqual(expect.arrayContaining(['005', '5', '05']));
    expect(pinVariants('EMP-1')).toEqual(['EMP-1']);
    expect(devicePin('005')).toBe('5');
    expect(devicePin('0')).toBe('0');
    expect(samePin('005', '5')).toBe(true);
    expect(samePin('15', '5')).toBe(false);
  });

  it('device pin 5 goes to employee 005', () => {
    expect(pickEmployee('5', [emp('a', '005')])?.id).toBe('a');
  });

  it('the employee typed in the program wins over the one the device auto-created', () => {
    expect(pickEmployee('5', [emp('auto', '5', '5', true), emp('real', '005')])?.id).toBe('real');
  });

  it('exact match still wins, and two loose matches is ambiguous', () => {
    expect(pickEmployee('05', [emp('a', '005'), emp('b', '05')])?.id).toBe('b');
    expect(pickEmployee('5', [emp('a', '005'), emp('b', '05')])).toBeNull();
    expect(pickEmployee('7', [emp('a', '005')])).toBeNull();
  });
});

describe('upload employees to device', () => {
  it('builds user records the device format can read back', () => {
    for (const size of [28, 72] as const) {
      const rec = buildUserRecord(size, 12, '5', 'Ahmed Ali');
      expect(rec.length).toBe(size);
      const data = Buffer.concat([Buffer.alloc(4), rec]);
      const [u] = decodeUserRecords(data, 1);
      expect(u.pin).toBe('5');
      expect(u.uid).toBe(12);
      expect(u.name).toBe(size === 28 ? 'Ahmed Al' : 'Ahmed Ali'); // 28 بايت: الاسم 8 حروف
    }
  });

  it('ADMS and access-control commands', () => {
    expect(attUserCreate('5', 'Ahmed')).toBe('DATA UPDATE USERINFO PIN=5\tName=Ahmed\tPri=0\tPasswd=\tCard=\tGrp=1\tTZ=0000000100000000\tVerify=0');
    const acc = accUserCreate('5', 'Ahmed');
    expect(acc[0]).toContain('DATA UPDATE user CardNo=\tPin=5\t');
    expect(acc[0]).toContain('Name=Ahmed');
    expect(acc[1]).toBe('DATA UPDATE userauthorize Pin=5\tAuthorizeTimezoneId=1\tAuthorizeDoorId=1');
  });
});

describe('names edited on the device come back to the program', () => {
  it('temporary name is replaced, Arabic name keeps and English goes to nameEn', async () => {
    const { nameFromDevice } = await import('@/lib/pin-match');
    expect(nameFromDevice({ name: 'موظف 005' }, 'Ahmed Ali', '5')).toEqual({ name: 'Ahmed Ali' });
    expect(nameFromDevice({ name: 'أحمد علي', nameEn: null }, 'Ahmed Ali', '5')).toEqual({ nameEn: 'Ahmed Ali' });
    expect(nameFromDevice({ name: 'أحمد علي', nameEn: 'Ahmed Ali' }, 'Ahmed Ali', '5')).toBeNull();
    expect(nameFromDevice({ name: 'Ahmed Ali' }, 'Ahmed Aly', '5')).toEqual({ name: 'Ahmed Aly' });
  });
  it('ignores empty, numeric, placeholder and truncated device names', async () => {
    const { nameFromDevice } = await import('@/lib/pin-match');
    expect(nameFromDevice({ name: 'أحمد' }, '', '5')).toBeNull();
    expect(nameFromDevice({ name: 'أحمد' }, '5', '5')).toBeNull();
    expect(nameFromDevice({ name: 'أحمد' }, 'موظف 5', '5')).toBeNull();
    expect(nameFromDevice({ name: 'x', nameEn: 'Mohamed Abdelrahman' }, 'Mohamed ', '5')).toBeNull();
  });
  it('device-imported employees count as auto (the typed employee wins)', async () => {
    const { pickEmployee, IMPORT_NOTE } = await import('@/lib/pin-match');
    const cands = [{ id: 'imp', code: '5', pin: '5', notes: `${IMPORT_NOTE} جهاز` }, { id: 'real', code: '005', pin: null, notes: null }];
    expect(pickEmployee('5', cands)?.id).toBe('real');
  });
});
