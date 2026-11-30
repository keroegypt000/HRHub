// بروتوكول PUSH لأجهزة التحكم بالدخول من ZKTeco (DeviceType=acc) — مثل SpeedFace-V5L بنظام الدخول
// التسجيل: options=all → registry → push، ثم الأحداث الفورية table=rtlog وصور ATTPHOTO،
// والسجلات القديمة والمستخدمون عبر أوامر DATA QUERY وتصل على /iclock/querydata.
import crypto from 'crypto';
import { db } from '@/lib/db';
import { parseDeviceTime, type RawPunch } from '@/lib/zk/protocol';
import { parsePhotoName, type PunchPhoto } from '@/lib/zk/photos';

const typeKey = (sn: string) => `adms:type:${sn}`;

export function isAccRequest(params: URLSearchParams): boolean {
  return (params.get('DeviceType') || '').toLowerCase() === 'acc';
}

/** تمييز الجهاز كجهاز تحكم بالدخول (لاختيار صيغة الأوامر) */
export async function markAccDevice(sn: string) {
  await db.setting.upsert({ where: { key: typeKey(sn) }, update: { value: 'acc' }, create: { key: typeKey(sn), value: 'acc' } });
}

export async function isAccDevice(sn: string): Promise<boolean> {
  const row = await db.setting.findUnique({ where: { key: typeKey(sn) } });
  return row?.value === 'acc';
}

/** رمز تسجيل ثابت لكل جهاز */
export function registryCode(sn: string): string {
  return 'AD' + crypto.createHash('sha256').update(`adamas:${sn}`).digest('hex').slice(0, 10);
}

/** إعدادات الاتصال التي يطلبها الجهاز (رد options=all و /iclock/push) */
export function accConfigText(sn: string): string {
  const session = crypto.createHash('md5').update(`${sn}:${new Date().toISOString().slice(0, 10)}`).digest('hex').toUpperCase();
  return [
    'registry=ok',
    `RegistryCode=${registryCode(sn)}`,
    'ServerVersion=3.1.2',
    'ServerName=ADMS',
    'PushProtVer=3.1.2',
    'ErrorDelay=30',
    'RequestDelay=3',
    'TransTimes=00:00\t14:00',
    'TransInterval=1',
    'TransTables=User\tTransaction',
    'Realtime=1',
    `SessionID=${session}`,
    'TimeoutSec=10',
  ].join('\n');
}

/** أوامر «ارفع كل السجلات والمستخدمين» لأجهزة الدخول */
export function accFetchAllCommands(): string[] {
  return [
    'DATA QUERY tablename=user,fielddesc=*,filter=*',
    'DATA QUERY tablename=transaction,fielddesc=*,filter=*',
    // صور لحظة البصمة المحفوظة على الجهاز — تصل صورة واحدة في كل طلب على /iclock/querydata
    'DATA QUERY tablename=ATTPHOTO,fielddesc=*,filter=*',
  ];
}

/** "a=1\tb=2" → {a:'1', b:'2'} (يتجاهل بادئة اسم الجدول مثل "user " أو "transaction ") */
export function parseKV(line: string): Record<string, string> {
  const out: Record<string, string> = {};
  const clean = line.replace(/^(user|transaction|userauthorize|biophoto|templatev10)\s+/i, '');
  for (const part of clean.split('\t')) {
    const i = part.indexOf('=');
    if (i > 0) out[part.slice(0, i).trim().toLowerCase()] = part.slice(i + 1).trim();
  }
  return out;
}

/** بيانات الجسم: الرسالة الواحدة قد تحتوي عدة أسطر */
function lines(body: string): string[] {
  return body.split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
}

/** رقم موظف حقيقي (الأحداث الخاصة بالباب نفسه تأتي برقم 0) */
function validPin(pin: string | undefined): pin is string {
  return !!pin && pin !== '0' && /^[A-Za-z0-9_-]{1,24}$/.test(pin);
}

/**
 * الأحداث التي تخص شخصًا تحقق منه الجهاز: أكواد أقل من 100 (الأكواد 100+ إنذارات و200+ حالات الباب).
 * حتى «رفض الدخول» يعني أن الشخص كان موجودًا ومعرَّفًا عند الجهاز.
 */
function personEvent(code: string | undefined): boolean {
  const n = Number(code ?? 0);
  return Number.isFinite(n) && n >= 0 && n < 100;
}

/** inoutstate: 0 دخول، 1 خروج، 2 غير محدد → دخول (المسمى يُستنتج لاحقًا من الترتيب) */
const inOut = (v: string | undefined) => (v === '1' ? 1 : 0);
const verifyOf = (v: string | undefined) => { const n = Number(v); return Number.isFinite(n) && n < 200 ? n : 0; };

/** الأحداث الفورية: time=..\tpin=..\tevent=..\tinoutstatus=..\tverifytype=.. */
export function parseRtlog(body: string): RawPunch[] {
  const out: RawPunch[] = [];
  for (const l of lines(body)) {
    const r = parseKV(l);
    if (!validPin(r.pin) || !personEvent(r.event)) continue;
    const punchTime = parseDeviceTime(r.time || '');
    if (!punchTime) continue;
    out.push({ pin: r.pin, punchTime, status: inOut(r.inoutstatus), verify: verifyOf(r.verifytype) });
  }
  return out;
}

/** ترميز وقت ZK (ثوانٍ في تقويم 12×31 منذ 2000، بتوقيت الجهاز = الكويت) → لحظة */
export function decodeAccTime(packed: number): Date | null {
  if (!Number.isFinite(packed) || packed <= 0) return null;
  const second = packed % 60;
  let t = (packed - second) / 60;
  const minute = t % 60;
  t = (t - minute) / 60;
  const hour = t % 24;
  t = (t - hour) / 24;
  const day = (t % 31) + 1;
  t = (t - (day - 1)) / 31;
  const month0 = t % 12;
  const year = (t - month0) / 12 + 2000;
  const d = new Date(Date.UTC(year, month0, day, hour, minute, second) - 3 * 3600_000);
  return Number.isFinite(d.getTime()) && year >= 2000 && year <= 2100 ? d : null;
}

/** سجلات قديمة: transaction pin=..\tverified=..\teventtype=..\tinoutstate=..\ttime_second=.. */
export function parseAccTransactions(body: string): RawPunch[] {
  const out: RawPunch[] = [];
  for (const l of lines(body)) {
    const r = parseKV(l);
    if (!validPin(r.pin) || !personEvent(r.eventtype)) continue;
    const punchTime = r.time_second ? decodeAccTime(Number(r.time_second)) : parseDeviceTime(r.time || '');
    if (!punchTime) continue;
    out.push({ pin: r.pin, punchTime, status: inOut(r.inoutstate), verify: verifyOf(r.verified) });
  }
  return out;
}

/** مستخدمو الجهاز: user uid=..\tpin=..\tname=.. */
export function parseAccUsers(body: string): { pin: string; name: string }[] {
  const out: { pin: string; name: string }[] = [];
  for (const l of lines(body)) {
    const r = parseKV(l);
    if (validPin(r.pin)) out.push({ pin: r.pin, name: r.name || '' });
  }
  return out;
}

/** صورة لحظة البصمة: pin=20261130124918-100100.jpg\tsn=..\tsize=..\tphoto=<base64> */
export function parseAccPhoto(body: string): PunchPhoto | null {
  const r = parseKV(body.trim());
  if (!r.pin || !r.photo) return null;
  const parsed = parsePhotoName(r.pin);
  if (!parsed) return null;
  const data = Buffer.from(r.photo.replace(/\s+/g, ''), 'base64');
  if (data.length < 100 || data[0] !== 0xff || data[1] !== 0xd8) return null;
  return { ...parsed, fileName: r.pin, data };
}

/** بيانات التسجيل: "DeviceType=acc,~DeviceName=SpeedFace-V5L,...,IPAddress=..." */
export function parseRegistry(body: string): { model?: string; ip?: string; firmware?: string } {
  const out: Record<string, string> = {};
  for (const part of body.split(/[,\n]/)) {
    const i = part.indexOf('=');
    if (i > 0) out[part.slice(0, i).trim().replace(/^~/, '').toLowerCase()] = part.slice(i + 1).trim();
  }
  return { model: out.devicename || undefined, ip: out.ipaddress || undefined, firmware: out.firmver || undefined };
}
