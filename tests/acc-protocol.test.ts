// بروتوكول أجهزة التحكم بالدخول (SpeedFace-V5L) — عينات حقيقية من الجهاز
import { describe, it, expect } from 'vitest';
import {
  parseRtlog, parseAccTransactions, parseAccUsers, parseAccPhoto, parseRegistry, decodeAccTime,
  accConfigText, registryCode, isAccRequest,
} from '@/lib/zk/acc';

const kw = (d: Date) => new Date(d.getTime() + 3 * 3600_000).toISOString().slice(0, 19).replace('T', ' ');

describe('acc protocol', () => {
  it('detects access-control devices', () => {
    expect(isAccRequest(new URLSearchParams('SN=AJE1262000388&options=all&pushver=3.1.2&DeviceType=acc'))).toBe(true);
    expect(isAccRequest(new URLSearchParams('SN=X&options=all&pushver=2.4.1'))).toBe(false);
  });

  it('config contains registry and a stable code', () => {
    const t = accConfigText('AJE1262000388');
    expect(t).toContain('registry=ok');
    expect(t).toContain(`RegistryCode=${registryCode('AJE1262000388')}`);
    expect(registryCode('AJE1262000388')).toBe(registryCode('AJE1262000388'));
  });

  it('rtlog: keeps person punches, skips door events (pin=0)', () => {
    const body = [
      'time=2026-11-24 19:17:53\tpin=0\tcardno=0\teventaddr=1\tevent=206\tinoutstatus=2\tverifytype=200\tindex=12\tsitecode=0',
      'time=2026-11-30 12:49:18\tpin=100100\tcardno=8326906\teventaddr=1\tevent=3\tinoutstatus=0\tverifytype=4\tindex=20',
    ].join('\n');
    const p = parseRtlog(body);
    expect(p).toHaveLength(1);
    expect(p[0].pin).toBe('100100');
    expect(kw(p[0].punchTime)).toBe('2026-11-30 12:49:18');
    expect(p[0].verify).toBe(4);
    expect(p[0].status).toBe(0);
  });

  it('decodes packed transaction time', () => {
    expect(kw(decodeAccTime(864996558)!)).toBe('2026-11-30 12:49:18');
    expect(kw(decodeAccTime(865000068)!)).toBe('2026-11-30 13:47:48');
  });

  it('transactions: history with packed time', () => {
    const body = [
      'transaction index=12\tcardno=0\tpin=0\tverified=200\tdoorid=1\teventtype=206\tinoutstate=2\ttime_second=864501473\tmaskflag=255',
      'transaction index=20\tcardno=8326906\tpin=100100\tverified=4\tdoorid=1\teventtype=3\tinoutstate=0\ttime_second=864996558\tmaskflag=255',
      'transaction index=21\tcardno=8326906\tpin=100100\tverified=4\tdoorid=1\teventtype=3\tinoutstate=1\ttime_second=864996560\tmaskflag=255',
    ].join('\n');
    const p = parseAccTransactions(body);
    expect(p).toHaveLength(2);
    expect(kw(p[1].punchTime)).toBe('2026-11-30 12:49:20');
    expect(p[1].status).toBe(1);
  });

  it('users', () => {
    const u = parseAccUsers('user uid=1\tcardno=8326906\tpin=100100\tpassword=1\tgroup=1\tstarttime=0\tendtime=0\tname=Ahmed Ali\tprivilege=14\tdisable=0\tverify=0');
    expect(u).toEqual([{ pin: '100100', name: 'Ahmed Ali' }]);
  });

  it('punch photo (base64)', () => {
    const jpeg = Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), Buffer.alloc(200, 7)]);
    const ph = parseAccPhoto(`pin=20261130124918-100100.jpg\tsn=AJE1262000388\tsize=${jpeg.length}\tphoto=${jpeg.toString('base64')}`);
    expect(ph?.pin).toBe('100100');
    expect(kw(ph!.punchTime)).toBe('2026-11-30 12:49:18');
    expect(ph?.data.length).toBe(jpeg.length);
  });

  it('registry info', () => {
    const r = parseRegistry('DeviceType=acc,~DeviceName=SpeedFace-V5L,FirmVer=ZAM230-NF50VA-Ver1.3.9,IPAddress=192.168.1.227,GATEIPAddress=0.0.0.0');
    expect(r).toEqual({ model: 'SpeedFace-V5L', ip: '192.168.1.227', firmware: 'ZAM230-NF50VA-Ver1.3.9' });
  });
});

describe('acc stored photos', () => {
  it('querydata ATTPHOTO body (one photo, trailing newline)', async () => {
    const { parseAccPhoto, accFetchAllCommands } = await import('@/lib/zk/acc');
    const jpeg = Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), Buffer.alloc(500, 3)]);
    const ph = parseAccPhoto(`pin=20261130124920-100100.jpg\tsn=AJE1262000388\tsize=${jpeg.length}\tphoto=${jpeg.toString('base64')}\n`);
    expect(ph?.pin).toBe('100100');
    expect(ph?.data.equals(jpeg)).toBe(true);
    expect(accFetchAllCommands().some((c) => c.includes('tablename=ATTPHOTO'))).toBe(true);
  });
});
