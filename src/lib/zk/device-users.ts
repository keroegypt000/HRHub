// المستخدمين على جهاز البصمة نفسه: عرض القائمة + المسح من الجهاز (مش من البرنامج).
// جهاز الشبكة (4370): بنقرا ونمسح مباشرة. جهاز بيبعت للبرنامج (ADMS / SpeedFace): بنعرض آخر قائمة بعتها،
// والمسح بيتبعت أمر للجهاز ويتنفذ أول ما يتصل.
import { db } from '@/lib/db';
import { samePin } from '@/lib/pin-match';
import { queueCommands } from '@/lib/zk/adms';
import { isAccDevice } from '@/lib/zk/acc';
import { getUserRecords, requestUserList, deviceUserListKey } from '@/lib/zk/user-records';
import { deleteLocalUsers, listLocalDeviceUsers } from '@/lib/zk/local';
import { deviceUserRow } from '@/lib/zk/employee-device-data';

export interface DeviceUser {
  pin: string; name: string; card: string; hasPassword: boolean; admin: boolean;
  fingers: number | null; // null = الجهاز مبيبعتش عدد البصمات
  employee: { id: string; name: string; code: string } | null;
}
export interface DeviceUsersResult {
  device: { id: string; name: string; kind: 'local' | 'push' };
  users: DeviceUser[];
  /** للأجهزة اللي بتبعت: إمتى وصلت القائمة (null = لسه موصلتش) */
  listedAt: string | null;
}
export interface DeleteDeviceUsersResult { mode: 'deleted' | 'queued'; deleted: string[]; notOnDevice: string[]; failed: string[]; message: string }

/** أوامر مسح مستخدم من جهاز بيبعت للبرنامج */
export function deleteCommands(pin: string, acc: boolean): string[] {
  const p = pin.replace(/[\t\r\n=]/g, '');
  return acc
    ? [`DATA DELETE userauthorize Pin=${p}`, `DATA DELETE templatev10 Pin=${p}`, `DATA DELETE biophoto PIN=${p}`, `DATA DELETE user Pin=${p}`]
    : [`DATA DELETE USERINFO PIN=${p}`];
}

async function loadDevice(deviceId: string) {
  const d = await db.device.findUnique({ where: { id: deviceId } });
  if (!d) throw new Error('الجهاز غير موجود');
  if (d.vendor !== 'zkteco') throw new Error('عرض ومسح مستخدمين الجهاز متاح لأجهزة ZKTeco بس');
  return d;
}

async function attachEmployees<T extends { pin: string }>(users: T[]): Promise<(T & { employee: DeviceUser['employee'] })[]> {
  const emps = await db.employee.findMany({ select: { id: true, name: true, code: true, pin: true } });
  return users.map((u) => {
    const e = emps.find((x) => samePin(x.pin || x.code, u.pin));
    return { ...u, employee: e ? { id: e.id, name: e.name, code: e.code } : null };
  });
}

export async function listDeviceUsers(deviceId: string, refresh = false): Promise<DeviceUsersResult> {
  const d = await loadDevice(deviceId);
  if (d.mode === 'local') {
    if (!d.ipAddress) throw new Error('لم يُسجَّل عنوان IP للجهاز');
    const list = await listLocalDeviceUsers({ ip: d.ipAddress, port: d.port || 4370, commKey: d.commKey || undefined, timeoutMs: 10000 });
    const users = await attachEmployees(list.map((u) => ({ pin: u.pin, name: u.name, card: u.card, hasPassword: u.hasPassword, admin: u.admin, fingers: u.fingers.length })));
    return { device: { id: d.id, name: d.name, kind: 'local' }, users: sortByPin(users), listedAt: new Date().toISOString() };
  }
  if (refresh) await requestUserList(d.sn);
  const recs = Object.values(await getUserRecords(d.sn));
  const rows = recs.map((r) => {
    const row = deviceUserRow(d.name, r);
    return { pin: r.pin, name: r.name || '', card: row.card, hasPassword: row.hasPassword, admin: row.admin, fingers: null };
  });
  const listed = await db.setting.findUnique({ where: { key: deviceUserListKey(d.sn) } }).catch(() => null);
  return { device: { id: d.id, name: d.name, kind: 'push' }, users: sortByPin(await attachEmployees(rows)), listedAt: listed?.value || null };
}

const sortByPin = <T extends { pin: string }>(u: T[]) => [...u].sort((a, b) => (Number(a.pin) || 0) - (Number(b.pin) || 0) || a.pin.localeCompare(b.pin));

export async function deleteDeviceUsers(deviceId: string, pins: string[]): Promise<DeleteDeviceUsersResult> {
  const d = await loadDevice(deviceId);
  const clean = [...new Set(pins.map((p) => String(p).trim()).filter(Boolean))];
  if (!clean.length) throw new Error('اختار موظف واحد على الأقل');
  if (d.mode === 'local') {
    if (!d.ipAddress) throw new Error('لم يُسجَّل عنوان IP للجهاز');
    const r = await deleteLocalUsers({ ip: d.ipAddress, port: d.port || 4370, commKey: d.commKey || undefined, timeoutMs: 10000 }, clean);
    const parts = [`اتمسح ${r.deleted.length} من «${d.name}»`];
    if (r.notOnDevice.length) parts.push(`${r.notOnDevice.length} مش موجودين على الجهاز`);
    if (r.failed.length) parts.push(`${r.failed.length} الجهاز رفض مسحهم`);
    return { mode: 'deleted', ...r, message: parts.join(' — ') };
  }
  const recs = await getUserRecords(d.sn);
  const onDevice = clean.filter((p) => Object.values(recs).some((r) => samePin(r.pin, p)));
  const notOnDevice = clean.filter((p) => !onDevice.includes(p));
  const acc = await isAccDevice(d.sn).catch(() => false);
  // بنستخدم الرقم زي ما الجهاز بعته (005 ≠ 5 على بعض الأجهزة)
  const exact = onDevice.map((p) => Object.values(recs).find((r) => samePin(r.pin, p))!.pin);
  if (exact.length) {
    await queueCommands(d.sn, exact.flatMap((p) => deleteCommands(p, acc)));
    // نشيلهم من آخر قائمة محفوظة — ولو الجهاز ما نفذش هيرجعوا مع أول تحديث للقائمة
    const left: typeof recs = {};
    for (const [k, r] of Object.entries(recs)) if (!exact.includes(r.pin)) left[k] = r;
    const value = JSON.stringify(left);
    await db.setting.update({ where: { key: `adms:userrec:${d.sn}` }, data: { value } }).catch(() => {});
    await requestUserList(d.sn).catch(() => {});
  }
  return {
    mode: 'queued', deleted: exact, notOnDevice, failed: [],
    message: `اتبعت أمر مسح ${exact.length} لـ«${d.name}» — هيتنفذ أول ما الجهاز يتصل بالبرنامج${notOnDevice.length ? ` — ${notOnDevice.length} مش في آخر قائمة بعتها الجهاز` : ''}`,
  };
}

