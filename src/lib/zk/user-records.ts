// مزامنة اسم الموظف من البرنامج إلى أجهزة البصمة.
// نحفظ سجل المستخدم الكامل كما أرسله كل جهاز (الكارت، كلمة السر، الصلاحية...) ونعيد إرساله
// كما هو مع تغيير الاسم فقط — حتى لا يُمسح الكارت أو كلمة السر أو صلاحية المدير على الجهاز.
import { db } from '@/lib/db';
import { logAudit } from '@/lib/audit';
import { queueCommands } from '@/lib/zk/adms';
import { isAccDevice, parseKV } from '@/lib/zk/acc';

type Rec = Record<string, string>;
const recKey = (sn: string) => `adms:userrec:${sn}`;

export async function getUserRecords(sn: string): Promise<Record<string, Rec>> {
  const row = await db.setting.findUnique({ where: { key: recKey(sn) } });
  try { return row?.value ? JSON.parse(row.value) : {}; } catch { return {}; }
}

/** حفظ سجلات المستخدمين كما وصلت من الجهاز (المفاتيح بأحرف صغيرة) */
export async function saveUserRecords(sn: string, records: Rec[]): Promise<number> {
  const valid = records.filter((r) => r.pin && r.pin !== '0');
  if (!valid.length) return 0;
  const map = await getUserRecords(sn);
  for (const r of valid) map[r.pin] = r;
  const value = JSON.stringify(map);
  await db.setting.upsert({ where: { key: recKey(sn) }, update: { value }, create: { key: recKey(sn), value } });
  return valid.length;
}

/** أجهزة الحضور (ADMS): أسطر "USER PIN=1\tName=..\tPri=0\tPasswd=..\tCard=.." */
export function parseAttUserRecords(body: string): Rec[] {
  const out: Rec[] = [];
  for (const line of body.split(/\r?\n/)) {
    const l = line.trim().replace(/^USER\s+/i, '');
    if (!/^PIN=/i.test(l)) continue;
    const r: Rec = {};
    for (const part of l.split('\t')) {
      const i = part.indexOf('=');
      if (i > 0) r[part.slice(0, i).trim().toLowerCase()] = part.slice(i + 1).trim();
    }
    if (r.pin) out.push(r);
  }
  return out;
}

/** أجهزة الدخول (acc): أسطر "user uid=1\tcardno=..\tpin=..\tname=.." */
export function parseAccUserRecords(body: string): Rec[] {
  return body.split(/\r?\n/).map((l) => l.trim()).filter(Boolean).map(parseKV).filter((r) => r.pin && r.pin !== '0');
}

/** الاسم المرسل للجهاز: الإنجليزي إن وُجد (الشاشات تعرضه بشكل سليم) وإلا العربي — بلا رموز تكسر الأمر */
export function deviceNameFor(emp: { name: string; nameEn?: string | null }): string {
  return ((emp.nameEn || '').trim() || emp.name.trim()).replace(/[\t\r\n=]/g, ' ').replace(/\s+/g, ' ').trim();
}

/** قص الاسم لحد بايتات الجهاز بدون كسر حرف UTF-8 */
export function fitBytes(s: string, max: number): string {
  let out = '';
  for (const ch of s) {
    if (Buffer.byteLength(out + ch, 'utf8') > max) break;
    out += ch;
  }
  return out;
}

/** أمر تعديل مستخدم لجهاز دخول — نفس كل الحقول السابقة مع اسم جديد */
export function accUserUpdate(r: Rec, name: string): string {
  const f = (k: string, d = '') => (r[k] ?? d);
  return 'DATA UPDATE user ' + [
    `CardNo=${f('cardno')}`, `Pin=${r.pin}`, `Password=${f('password')}`, `Group=${f('group', '0')}`,
    `StartTime=${f('starttime', '0')}`, `EndTime=${f('endtime', '0')}`, `Name=${fitBytes(name, 48)}`,
    `Privilege=${f('privilege', '0')}`, `Disable=${f('disable', '0')}`, `Verify=${f('verify', '0')}`,
  ].join('\t');
}

/** أمر تعديل مستخدم لجهاز حضور (ADMS) — الحقول الموجودة في سجل الجهاز فقط */
export function attUserUpdate(r: Rec, name: string): string {
  const keys: [string, string][] = [['pri', 'Pri'], ['passwd', 'Passwd'], ['card', 'Card'], ['grp', 'Grp'], ['tz', 'TZ'], ['verify', 'Verify'], ['vicecard', 'ViceCard']];
  const parts = [`PIN=${r.pin}`, `Name=${fitBytes(name, 24)}`];
  for (const [k, K] of keys) if (r[k] !== undefined) parts.push(`${K}=${r[k]}`);
  return `DATA UPDATE USERINFO ${parts.join('\t')}`;
}

export interface NameSyncResult { device: string; result: 'queued' | 'updated' | 'not_on_device' | 'failed'; detail?: string }

/**
 * يرسل الاسم الجديد لكل جهاز عليه هذا الموظف:
 * أجهزة ADMS/الدخول عبر طابور الأوامر (تنفذ في أول اتصال)، والأجهزة المحلية (منفذ 4370) مباشرة.
 */
export async function syncEmployeeNameToDevices(employeeId: string): Promise<NameSyncResult[]> {
  const emp = await db.employee.findUnique({ where: { id: employeeId }, select: { name: true, nameEn: true, pin: true, code: true } });
  if (!emp) return [];
  const pin = (emp.pin || emp.code || '').trim();
  const name = deviceNameFor(emp);
  if (!pin || !name) return [];

  const devices = await db.device.findMany({ where: { enabled: true, vendor: 'zkteco' } });
  const results: NameSyncResult[] = [];
  for (const d of devices) {
    try {
      if (d.mode === 'local') {
        if (!d.ipAddress) continue;
        const { renameLocalUser } = await import('@/lib/zk/local');
        const r = await renameLocalUser({ ip: d.ipAddress, port: d.port || 4370, commKey: d.commKey || undefined }, pin, name);
        results.push({ device: d.name, result: r });
        continue;
      }
      const recs = await getUserRecords(d.sn);
      const rec = recs[pin];
      if (!rec) { results.push({ device: d.name, result: 'not_on_device' }); continue; }
      const cmd = (await isAccDevice(d.sn)) ? accUserUpdate(rec, name) : attUserUpdate(rec, name);
      await queueCommands(d.sn, [cmd]);
      await saveUserRecords(d.sn, [{ ...rec, name }]);
      results.push({ device: d.name, result: 'queued' });
    } catch (e) {
      results.push({ device: d.name, result: 'failed', detail: e instanceof Error ? e.message : String(e) });
    }
  }

  const done = results.filter((r) => r.result === 'queued' || r.result === 'updated');
  const failed = results.filter((r) => r.result === 'failed');
  if (done.length || failed.length) {
    await logAudit({
      action: 'sync', entity: 'employee', entityId: employeeId,
      description: `إرسال اسم «${name}» (رقم ${pin}) إلى أجهزة البصمة: ${done.map((r) => r.device).join('، ') || '—'}`
        + (failed.length ? ` — تعذر: ${failed.map((r) => `${r.device} (${r.detail})`).join('، ')}` : ''),
    }).catch(() => {});
  }
  return results;
}
