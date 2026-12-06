// مزامنة اسم الموظف من البرنامج إلى أجهزة البصمة.
// نحفظ سجل المستخدم الكامل كما أرسله كل جهاز (الكارت، كلمة السر، الصلاحية...) ونعيد إرساله
// كما هو مع تغيير الاسم فقط — حتى لا يُمسح الكارت أو كلمة السر أو صلاحية المدير على الجهاز.
import { db } from '@/lib/db';
import { logAudit } from '@/lib/audit';
import { queueCommands } from '@/lib/zk/adms';
import { isAccDevice, parseKV } from '@/lib/zk/acc';
import { samePin } from '@/lib/pin-match';
import { getBio, parseFields, DEFAULT_FIELDS, type SyncFields } from '@/lib/zk/bio-store';
import type { LocalBioWrite } from '@/lib/zk/local';

type Rec = Record<string, string>;
const recKey = (sn: string) => `adms:userrec:${sn}`;

export async function getUserRecords(sn: string): Promise<Record<string, Rec>> {
  const row = await db.setting.findUnique({ where: { key: recKey(sn) } });
  try { return row?.value ? JSON.parse(row.value) : {}; } catch { return {}; }
}

/** حفظ سجلات المستخدمين كما وصلت من الجهاز (المفاتيح بأحرف صغيرة) */
export async function saveUserRecords(sn: string, records: Rec[], fromDevice = true): Promise<number> {
  const valid = records.filter((r) => r.pin && r.pin !== '0');
  if (!valid.length) return 0;
  const map = await getUserRecords(sn);
  for (const r of valid) map[r.pin] = r;
  const value = JSON.stringify(map);
  await db.setting.upsert({ where: { key: recKey(sn) }, update: { value }, create: { key: recKey(sn), value } });
  if (fromDevice) await noteUserListArrived(sn).catch((e) => console.warn('[device users]', e));
  return valid.length;
}

// ===== حماية بيانات الجهاز عند الرفع (أجهزة ADMS / SpeedFace) =====
// قبل ما نضيف موظف على جهاز بيبعت للبرنامج لازم نكون عارفين قائمة موظفين الجهاز كاملة وحديثة:
// لو بعتنا «إضافة» لرقم موجود فعلًا على الجهاز ممكن الكارت/كلمة السر/الصلاحية تتمسح.
// فبنطلب القائمة الأول، ولما توصل (ونستنى 20 ثانية لو جت على دفعات) الرفع يكمل لوحده.
const queryKey = (sn: string) => `adms:userquery:${sn}`;
const listKey = (sn: string) => `adms:userlist:${sn}`;
export const deviceUserListKey = listKey;
const pendingKey = (sn: string) => `adms:pendingupload:${sn}`;
const LIST_FRESH_MS = 30 * 60_000;
const QUERY_WAIT_MS = 15 * 60_000;

async function readTime(key: string): Promise<number> {
  const row = await db.setting.findUnique({ where: { key } }).catch(() => null);
  const t = row?.value ? new Date(row.value).getTime() : 0;
  return Number.isFinite(t) ? t : 0;
}
async function writeSetting(key: string, value: string) {
  await db.setting.upsert({ where: { key }, update: { value }, create: { key, value } });
}

/** اطلب من الجهاز قائمة كل موظفيه (الرد يوصل خلال ثواني لو متصل) */
export async function requestUserList(sn: string) {
  const acc = await isAccDevice(sn).catch(() => false);
  await queueCommands(sn, [acc ? 'DATA QUERY tablename=user,fielddesc=*,filter=*' : 'DATA QUERY USERINFO']);
  await writeSetting(queryKey(sn), new Date().toISOString());
}

/** هل وصلت قائمة موظفين الجهاز كاملة بعد آخر طلب ومن قريب؟ */
export async function userListFresh(sn: string): Promise<boolean> {
  const [q, l] = await Promise.all([readTime(queryKey(sn)), readTime(listKey(sn))]);
  return !!q && !!l && l >= q && Date.now() - l < LIST_FRESH_MS;
}

const pendingTimers = new Map<string, ReturnType<typeof setTimeout>>();

/** وصل مستخدمين من الجهاز: لو كنا طالبين القائمة نعتبرها وصلت، ونكمل أي رفع مستني */
async function noteUserListArrived(sn: string) {
  const q = await readTime(queryKey(sn));
  if (!q || Date.now() - q > QUERY_WAIT_MS) return;
  await writeSetting(listKey(sn), new Date().toISOString());
  const pend = await db.setting.findUnique({ where: { key: pendingKey(sn) } }).catch(() => null);
  if (!pend?.value) return;
  const old = pendingTimers.get(sn);
  if (old) clearTimeout(old);
  pendingTimers.set(sn, setTimeout(async () => {
    pendingTimers.delete(sn);
    try {
      const row = await db.setting.findUnique({ where: { key: pendingKey(sn) } });
      if (!row?.value) return;
      await db.setting.delete({ where: { key: pendingKey(sn) } }).catch(() => {});
      const p = JSON.parse(row.value) as { ids?: string[] | null; fields?: unknown; at?: string };
      if (p.at && Date.now() - new Date(p.at).getTime() > QUERY_WAIT_MS) return;
      const dev = await db.device.findFirst({ where: { sn }, select: { id: true } });
      if (dev) await uploadEmployeesToDevice(dev.id, p.ids || undefined, parseFields(p.fields));
    } catch (e) { console.warn('[device upload]', e); }
  }, 20_000));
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
      // الجهاز يخزن الرقم بدون أصفار في البداية («005» في البرنامج = «5» على الجهاز)
      const rec = recs[pin] ?? Object.values(recs).find((r) => samePin(r.pin, pin));
      if (!rec) { results.push({ device: d.name, result: 'not_on_device' }); continue; }
      const cmd = (await isAccDevice(d.sn)) ? accUserUpdate(rec, name) : attUserUpdate(rec, name);
      await queueCommands(d.sn, [cmd]);
      await saveUserRecords(d.sn, [{ ...rec, name }], false);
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

// ===== رفع الموظفين من البرنامج إلى جهاز البصمة =====

/** أمر إضافة مستخدم جديد لجهاز حضور (ADMS) */
const clean = (v: string) => v.replace(/[\t\r\n=]/g, '').trim();

export function attUserCreate(pin: string, name: string, card = '', password = ''): string {
  return `DATA UPDATE USERINFO PIN=${pin}\tName=${fitBytes(name, 24)}\tPri=0\tPasswd=${clean(password)}\tCard=${clean(card)}\tGrp=1\tTZ=0000000100000000\tVerify=0`;
}

/** أوامر إضافة مستخدم جديد لجهاز دخول (acc): المستخدم + صلاحية فتح الباب 1 طوال اليوم */
export function accUserCreate(pin: string, name: string, card = '', password = ''): string[] {
  return [
    'DATA UPDATE user ' + [`CardNo=${clean(card)}`, `Pin=${pin}`, `Password=${clean(password)}`, `Group=1`, `StartTime=0`, `EndTime=0`, `Name=${fitBytes(name, 48)}`, `Privilege=0`, `Disable=0`, `Verify=0`].join('\t'),
    `DATA UPDATE userauthorize Pin=${pin}\tAuthorizeTimezoneId=1\tAuthorizeDoorId=1`,
  ];
}

export interface UploadResult {
  device: string; mode: 'queued' | 'written' | 'waiting';
  added: { pin: string; name: string }[]; existing: number; renamed: number;
  invalid: { code: string; name: string; reason: string }[];
  message: string;
  bio?: { cards: number; passwords: number; fingers: number; fingersSkipped: number; note: string };
}

/**
 * رفع موظفي البرنامج إلى جهاز: الموظف الموجود على الجهاز (بنفس الرقم حتى بدون الأصفار) لا يُلمس،
 * والجديد يُضاف برقمه بدون أصفار (الجهاز يخزنه كعدد) ويُحفظ هذا الرقم على الموظف ليتطابق مع بصماته.
 */
export async function uploadEmployeesToDevice(deviceId: string, employeeIds?: string[], fields: SyncFields = DEFAULT_FIELDS): Promise<UploadResult> {
  const { devicePin, samePin: same } = await import('@/lib/pin-match');
  const d = await db.device.findUnique({ where: { id: deviceId } });
  if (!d) throw new Error('الجهاز غير موجود');
  if (d.vendor !== 'zkteco') throw new Error('رفع الموظفين متاح لأجهزة ZKTeco فقط');
  const emps = await db.employee.findMany({
    where: employeeIds?.length ? { id: { in: employeeIds } } : { status: { notIn: ['terminated', 'deceased'] } },
    select: { id: true, code: true, pin: true, name: true, nameEn: true },
    orderBy: { code: 'asc' },
  });
  const invalid: UploadResult['invalid'] = [];
  const list: { id: string; pin: string; name: string; hadPin: boolean }[] = [];
  for (const e of emps) {
    const raw = (e.pin || e.code || '').trim();
    if (!/^\d{1,9}$/.test(raw) || /^0+$/.test(raw)) { invalid.push({ code: e.code, name: e.name, reason: 'رقم البصمة لازم يكون أرقام فقط (اكتبه في خانة «رقم البصمة» للموظف)' }); continue; }
    list.push({ id: e.id, pin: devicePin(raw), name: deviceNameFor(e) || e.code, hadPin: !!e.pin });
  }
  // رقمان مختلفان في البرنامج يصيران نفس الرقم على الجهاز (مثل 5 و 005) → لا نرفع أيًّا منهما
  const counts = new Map<string, number>();
  for (const l of list) counts.set(l.pin, (counts.get(l.pin) || 0) + 1);
  const clash = list.filter((l) => (counts.get(l.pin) || 0) > 1);
  for (const c of clash) invalid.push({ code: c.pin, name: c.name, reason: 'نفس رقم موظف آخر بعد حذف الأصفار' });
  const ready = list.filter((l) => (counts.get(l.pin) || 0) === 1);

  let added: { pin: string; name: string }[] = [];
  let existing = 0;
  let renamed = 0;
  let mode: UploadResult['mode'] = 'queued';
  const bio = { cards: 0, passwords: 0, fingers: 0, fingersSkipped: 0, note: '' };
  if (d.mode === 'local') {
    if (!d.ipAddress) throw new Error('لم يُسجَّل عنوان IP للجهاز');
    const { addLocalUsers } = await import('@/lib/zk/local');
    const opts = { ip: d.ipAddress, port: d.port || 4370, commKey: d.commKey || undefined };
    const r = await addLocalUsers(opts, ready.map(({ pin, name }) => ({ pin, name })), fields.name);
    added = ready.filter((x) => r.added.includes(x.pin));
    existing = r.existing.length;
    renamed = r.renamed.length;
    mode = 'written';
    // الكارت / كلمة السر / البصمة المحفوظة في البرنامج → الجهاز (إضافة بس، الموجود ما بيتلمسش)
    if (fields.card || fields.password || fields.finger) {
      const items: LocalBioWrite[] = [];
      for (const x of ready) {
        const b = await getBio(x.pin);
        if (!b) continue;
        const it: LocalBioWrite = { pin: x.pin, card: fields.card ? b.card : undefined, password: fields.password ? b.password : undefined, fingers: fields.finger ? b.fingers : undefined, fpVersion: b.fpVersion };
        if (it.card || it.password || it.fingers?.length) items.push(it);
      }
      if (items.length) {
        const { writeLocalBio } = await import('@/lib/zk/local');
        try {
          const w = await writeLocalBio(opts, items);
          bio.cards = w.cards; bio.passwords = w.passwords; bio.fingers = w.fingers; bio.fingersSkipped = w.fingersSkipped;
          if (w.fingersSkipped) bio.note = `${w.fingersSkipped} بصمة مااتنقلتش (نوع البصمة على الجهاز مختلف أو الجهاز رفض)`;
        } catch (e) { bio.note = `تعذر رفع الكارت/كلمة السر/البصمة: ${e instanceof Error ? e.message : e}`; }
      } else bio.note = 'مفيش كارت/كلمة سر/بصمة محفوظة للموظفين دول — اسحبها الأول من الجهاز اللي متسجلين عليه';
    }
  } else {
    // لازم قائمة موظفين الجهاز تكون واصلة حديثًا — وإلا نطلبها والرفع يكمل لوحده لما توصل
    if (!(await userListFresh(d.sn))) {
      await requestUserList(d.sn);
      await writeSetting(pendingKey(d.sn), JSON.stringify({ ids: employeeIds?.length ? employeeIds : null, fields, at: new Date().toISOString() }));
      const message = `جاري قراءة موظفين «${d.name}» الأول علشان منغيّرش بيانات أي موظف موجود عليه — الرفع هيكمل لوحده خلال دقيقة لو الجهاز متصل`;
      await logAudit({ action: 'sync', entity: 'device', entityId: d.id, description: message }).catch(() => {});
      return { device: d.name, mode: 'waiting', added: [], existing: 0, renamed: 0, invalid, message };
    }
    const recs = await getUserRecords(d.sn);
    const { getDeviceUsers } = await import('@/lib/zk/adms');
    const names = await getDeviceUsers(d.sn).catch(() => ({} as Record<string, string>));
    const onDevice = [...Object.keys(recs), ...Object.keys(names)];
    const fresh = ready.filter((x) => !onDevice.some((p) => same(p, x.pin)));
    existing = ready.length - fresh.length;
    const acc = await isAccDevice(d.sn);
    // الكارت وكلمة السر المحفوظين بيتبعتوا مع الموظف الجديد بس (الموجود على الجهاز ما بيتلمسش)
    const extra = new Map<string, { card: string; password: string }>();
    if (fields.card || fields.password) {
      for (const x of fresh) {
        const b = await getBio(x.pin);
        const card = fields.card ? b?.card || '' : ''; const password = fields.password ? b?.password || '' : '';
        if (card || password) { extra.set(x.pin, { card, password }); if (card) bio.cards++; if (password) bio.passwords++; }
      }
    }
    if (fields.finger) bio.note = 'نقل البصمة متاح لأجهزة الشبكة (4370) بس حاليًا — الموظف يسجل بصمته على الجهاز ده';
    const ex = (pin: string) => extra.get(pin) || { card: '', password: '' };
    const cmds = fresh.flatMap((x) => (acc ? accUserCreate(x.pin, x.name, ex(x.pin).card, ex(x.pin).password) : [attUserCreate(x.pin, x.name, ex(x.pin).card, ex(x.pin).password)]));
    if (cmds.length) {
      await queueCommands(d.sn, cmds);
      await saveUserRecords(d.sn, fresh.map((x): Rec => (acc
        ? { pin: x.pin, name: x.name, cardno: ex(x.pin).card, password: ex(x.pin).password, group: '1', starttime: '0', endtime: '0', privilege: '0', disable: '0', verify: '0' }
        : { pin: x.pin, name: x.name, pri: '0', passwd: ex(x.pin).password, card: ex(x.pin).card, grp: '1', tz: '0000000100000000', verify: '0' })), false);
    }
    added = fresh;
    // موجودون على الجهاز باسم مختلف عن البرنامج → نرسل الاسم الجديد (باقي بياناتهم على الجهاز كما هي)
    const updates: string[] = []; const updatedRecs: Rec[] = [];
    for (const x of ready) {
      if (!fields.name || fresh.includes(x)) continue;
      const rec = recs[x.pin] ?? Object.values(recs).find((r) => same(r.pin, x.pin));
      if (!rec || (rec.name || '').trim() === fitBytes(x.name, acc ? 48 : 24).trim()) continue;
      updates.push(acc ? accUserUpdate(rec, x.name) : attUserUpdate(rec, x.name));
      updatedRecs.push({ ...rec, name: x.name });
    }
    if (updates.length) { await queueCommands(d.sn, updates); await saveUserRecords(d.sn, updatedRecs, false); }
    renamed = updates.length;
  }
  // رقم الجهاز يُحفظ على الموظف (لو فارغ) — بصماته القادمة تتطابق مباشرة
  for (const x of ready) {
    const e = emps.find((m) => m.id === x.id);
    if (e && !e.pin) await db.employee.update({ where: { id: e.id }, data: { pin: x.pin } }).catch(() => {});
  }
  const message = added.length
    ? (mode === 'queued'
      ? `تم تجهيز ${added.length} موظف للرفع على «${d.name}» — سيستلمهم الجهاز خلال دقيقة لو متصل`
      : `تم رفع ${added.length} موظف على «${d.name}»`)
      + (existing ? ` — ${existing} موجودين عليه بالفعل` : '')
    : `لا يوجد موظفون جدد للرفع — ${existing} موجودين على «${d.name}» بالفعل`;
  const bioText = [bio.fingers && `${bio.fingers} بصمة`, bio.cards && `${bio.cards} كارت`, bio.passwords && `${bio.passwords} كلمة سر`].filter(Boolean).join('، ');
  const fullMessage = message + (renamed ? ` — وتعديل اسم ${renamed} على الجهاز` : '')
    + (bioText ? ` — واتنقل: ${bioText}` : '') + (bio.note ? ` — ${bio.note}` : '');
  await logAudit({
    action: 'sync', entity: 'device', entityId: d.id,
    description: `${fullMessage}${invalid.length ? ` — لم يُرفع ${invalid.length}: ${invalid.slice(0, 10).map((i) => `${i.name} (${i.code})`).join('، ')}` : ''}`,
  }).catch(() => {});
  return { device: d.name, mode, added: added.map(({ pin, name }) => ({ pin, name })), existing, renamed, invalid, message: fullMessage, bio };
}
