// مزامنة اسم الموظف للأجهزة: نعيد كل حقول المستخدم كما هي ونغيّر الاسم فقط
import { describe, it, expect } from 'vitest';
import { accUserUpdate, attUserUpdate, parseAttUserRecords, parseAccUserRecords, deviceNameFor, fitBytes } from '@/lib/zk/user-records';
import { withNewName, findUserRecord } from '@/lib/zk/local';

describe('name sync to devices', () => {
  it('access device keeps card, password and privilege', () => {
    const [r] = parseAccUserRecords('user uid=1\tcardno=8326906\tpin=100100\tpassword=1238520\tgroup=1\tstarttime=0\tendtime=0\tname=\tprivilege=14\tdisable=0\tverify=0');
    expect(accUserUpdate(r, 'Ahmed Ali')).toBe('DATA UPDATE user CardNo=8326906\tPin=100100\tPassword=1238520\tGroup=1\tStartTime=0\tEndTime=0\tName=Ahmed Ali\tPrivilege=14\tDisable=0\tVerify=0');
  });

  it('attendance device keeps only the fields it sent', () => {
    const [r] = parseAttUserRecords('USER PIN=7\tName=Old\tPri=14\tPasswd=123\tCard=[0000]\tGrp=1\tTZ=0000000100000000\tVerify=0');
    expect(attUserUpdate(r, 'New Name')).toBe('DATA UPDATE USERINFO PIN=7\tName=New Name\tPri=14\tPasswd=123\tCard=[0000]\tGrp=1\tTZ=0000000100000000\tVerify=0');
  });

  it('prefers the English name and strips command characters', () => {
    expect(deviceNameFor({ name: 'أحمد علي', nameEn: 'Ahmed Ali' })).toBe('Ahmed Ali');
    expect(deviceNameFor({ name: 'أحمد\tعلي', nameEn: '' })).toBe('أحمد علي');
    expect(Buffer.byteLength(fitBytes('أحمد علي محمد', 8))).toBeLessThanOrEqual(8);
  });

  it('local 28-byte record: only the name bytes change', () => {
    const rec = Buffer.from('0f00003030330078412e4c617279200000000000000100002c010000', 'hex');
    const data = Buffer.concat([Buffer.from([28, 0, 0, 0]), rec]);
    const found = findUserRecord(data, '300', 1)!;
    expect(found.equals(rec)).toBe(true);
    const out = withNewName(found, 'Ali Hassan Mohamed');
    expect(out.subarray(8, 16).toString('utf8')).toBe('Ali Hass');
    expect(Buffer.concat([out.subarray(0, 8), out.subarray(16)]).equals(Buffer.concat([rec.subarray(0, 8), rec.subarray(16)]))).toBe(true);
  });
});
