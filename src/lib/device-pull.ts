// lib/device-pull.ts — سحب البصمات من جهاز على الشبكة المحلية (ZKTeco 4370 أو ACTAtek REST/SOAP)
// يستخدمه زر «سحب الآن» في صفحة الأجهزة + السحب التلقائي في النسخة المكتبية
import { db } from '@/lib/db';
import { getDeviceUsers, saveDeviceUsers } from '@/lib/zk/adms';
import { ensureEmployeesForPins } from '@/lib/auto-employees';
import { logAudit } from '@/lib/audit';
import { pullFromLocalDevice, getLocalDeviceUsers, getLocalDeviceInfo, LocalDeviceError } from '@/lib/zk/local';
import { pullFromActatek, getActatekUsers, ActatekError } from '@/lib/actatek';
import { linkPunchesToEmployees } from '@/lib/link-punches';
import { savePunchPhoto, punchPhotoKey } from '@/lib/zk/photos';
import { resolveEmployeeByPin, recomputeRange } from '@/lib/attendance';
import { decryptSecret } from '@/lib/settings';
import { saveBio, DEFAULT_FIELDS, type SyncFields } from '@/lib/zk/bio-store';

export class DevicePullError extends Error {}

const dayKey = (d: Date) => new Date(d.getTime() + 3 * 3600_000).toISOString().slice(0, 10);

export interface DevicePullResult {
  pulled: true; deviceSn: string; totalOnDevice: number; inserted: number; duplicates: number;
  photos: number; daysRecomputed: number; matchedUsers: number; usersOnDevice: number;
  durationMs: number; message: string; api?: string;
}

/** يسجل نتيجة آخر اتصال على الجهاز (تظهر في الجدول: متصل/غير متصل + السبب) */
async function markDevice(id: string, error: string | null) {
  await db.device.update({ where: { id }, data: error ? { status: 'offline', lastError: error } : { status: 'online', lastError: null, lastSeenAt: new Date() } }).catch(() => {});
}

export async function pullDevice(deviceId: string, userId?: string | null): Promise<DevicePullResult> {
  try {
    return await pullDeviceOnce(deviceId, userId);
  } catch (e) {
    if (e instanceof DevicePullError) await markDevice(deviceId, e.message);
    throw e;
  }
}

async function pullDeviceOnce(deviceId: string, userId?: string | null): Promise<DevicePullResult> {
  const started = Date.now();
  const device = await db.device.findUnique({ where: { id: deviceId } });
  if (!device) throw new DevicePullError('الجهاز غير موجود');
  if (!device.enabled) throw new DevicePullError('الجهاز معطّل — فعّله أولًا');
  if (!device.ipAddress) throw new DevicePullError('لم يُسجَّل عنوان IP للجهاز — عدّل الجهاز وأدخل IP الشبكة الخاص به');

  let sn = device.sn;
  let punches: { pin: string; punchTime: Date; status: number; verify: number; photo?: Buffer; workCode?: string }[] = [];
  let users: { pin: string; name: string }[] = [];
  let source = 'local';
  let api: string | undefined;

  if (device.vendor === 'actatek') {
    if (!device.apiUser || !device.apiPassword) throw new DevicePullError('أدخل اسم مستخدم وكلمة سر جهاز ACTAtek في بيانات الجهاز');
    // أول سحب: آخر 60 يومًا — بعدها من آخر سحب ناقص يومين (تغطية أي تأخير)
    const from = device.lastPullAt ? new Date(device.lastPullAt.getTime() - 2 * 86400_000) : new Date(Date.now() - 60 * 86400_000);
    try {
      const r = await pullFromActatek({
        ip: device.ipAddress, port: device.port && device.port !== 4370 ? device.port : null, https: device.useHttps,
        username: device.apiUser, password: decryptSecret(device.apiPassword),
      }, from, new Date(Date.now() + 3600_000));
      api = r.api;
      source = 'actatek';
      punches = r.punches.map((p) => ({ pin: p.pin, punchTime: p.punchTime, status: p.status, verify: p.accessMethod === 'FACE' ? 15 : 1, photo: p.photo, workCode: p.trigger }));
      users = r.punches.filter((p) => p.userName).map((p) => ({ pin: p.pin, name: p.userName as string }));
      if (r.punches[0]?.terminalSN) sn = r.punches[0].terminalSN;
    } catch (e) {
      throw new DevicePullError(e instanceof ActatekError ? e.message : `تعذر الاتصال بجهاز ACTAtek ${device.ipAddress}`);
    }
  } else {
    try {
      const r = await pullFromLocalDevice({ ip: device.ipAddress, port: device.port || 4370, timeoutMs: 8000, commKey: device.commKey || undefined });
      punches = r.punches;
      users = r.users;
      sn = r.info.sn?.trim() || device.sn;
    } catch (e) {
      if (e instanceof LocalDeviceError) throw new DevicePullError(e.message);
      console.warn('[device-pull]', e);
      throw new DevicePullError(`تعذر الاتصال بالجهاز المحلي ${device.ipAddress} — تأكد أن هذا الجهاز يصل إليه على المنفذ ${device.port || 4370}`);
    }
  }
  // ACTAtek: السجلات تُحفظ باسم SN المسجل للجهاز (العلاقة بجدول الأجهزة)
  if (device.vendor === 'actatek') sn = device.sn;

  let inserted = 0; let duplicates = 0; let photos = 0;
  const days = new Set<string>();
  const unknownPins = new Set<string>();
  for (const p of punches) {
    const emp = await resolveEmployeeByPin(p.pin);
    try {
      await db.attendanceLog.create({
        data: { sn, pin: p.pin, employeeId: emp?.id || null, punchTime: p.punchTime, status: p.status, verify: p.verify, workCode: p.workCode || null, source },
      });
      inserted++;
      if (!emp) unknownPins.add(p.pin);
      days.add(dayKey(p.punchTime));
    } catch {
      duplicates++;
    }
    if (p.photo && await savePunchPhoto(sn, { pin: p.pin, punchTime: p.punchTime, fileName: punchPhotoKey(sn, p.pin, p.punchTime), data: p.photo }).catch(() => false)) photos++;
  }

  // ربط موظفين بلا PIN بالاسم المسجل على الجهاز
  let matchedUsers = 0;
  const seen = new Set<string>();
  for (const u of users) {
    if (!u.name || seen.has(u.pin)) continue;
    seen.add(u.pin);
    if (await resolveEmployeeByPin(u.pin)) continue;
    const byName = await db.employee.findFirst({ where: { name: u.name, pin: null } });
    if (byName) { await db.employee.update({ where: { id: byName.id }, data: { pin: u.pin } }); matchedUsers++; }
  }

  // أرقام جديدة على الجهاز → موظفون تلقائيًا (بيانات ناقصة) — أول سحب لجهاز قديم: آخر 30 يومًا فقط
  if (unknownPins.size) {
    const recent = new Date(Date.now() - 30 * 86400_000);
    const active = punches.filter((p) => unknownPins.has(p.pin) && p.punchTime >= recent).map((p) => p.pin);
    if (users.length) await saveDeviceUsers(sn, users).catch(() => 0);
    await ensureEmployeesForPins(active, sn).catch((e) => console.error('[auto-employees]', e));
  }
  const sorted = [...days].sort();
  if (sorted.length) await recomputeRange({ from: sorted[0], to: sorted[sorted.length - 1] }).catch(() => {});

  await db.device.update({
    where: { id: device.id },
    data: {
      lastPullAt: new Date(), lastSeenAt: new Date(), status: 'online', lastError: null,
      sn: sn !== device.sn && !(await db.device.findUnique({ where: { sn } })) ? sn : device.sn,
    },
  });

  if (inserted || userId) {
    await logAudit({
      userId: userId || undefined, action: 'sync', entity: 'device', entityId: device.id,
      description: `سحب من ${device.name} (${device.ipAddress}${api ? ` — ACTAtek ${api.toUpperCase()}` : ''}): ${inserted} سجلة جديدة، ${duplicates} مكررة، ${photos} صورة`,
    });
  }

  return {
    pulled: true, deviceSn: sn, totalOnDevice: punches.length, inserted, duplicates, photos,
    daysRecomputed: sorted.length, matchedUsers, usersOnDevice: users.length, durationMs: Date.now() - started, api,
    message: inserted
      ? `تم سحب ${inserted} سجلة جديدة${photos ? ` و${photos} صورة` : ''} (${duplicates} مكررة متجاهلة) — أعيد حساب ${sorted.length} يوم`
      : `لا سجلات جديدة — كل ${punches.length} سجلة على الجهاز مستوردة مسبقًا`,
  };
}

/** سحب كل الأجهزة المحلية المفعلة (السحب التلقائي) — لا يرمي أخطاء */
export async function pullAllLocalDevices(): Promise<void> {
  const devices = await db.device.findMany({ where: { enabled: true, mode: 'local', ipAddress: { not: null } }, select: { id: true, name: true } });
  for (const d of devices) {
    try { await pullDevice(d.id); } catch (e) {
      console.warn(`[auto-pull] ${d.name}: ${e instanceof Error ? e.message : e}`);
    }
  }
}

/** طلب «سحب من البصمة» لجهاز يرسل للبرنامج: الرد يصل لاحقًا فنتذكر الطلب 15 دقيقة */
const importReqKey = (sn: string) => `adms:importreq:${sn}`;
async function markImportRequested(sn: string, pins: string[] | null) {
  const value = JSON.stringify({ at: new Date().toISOString(), pins });
  await db.setting.upsert({ where: { key: importReqKey(sn) }, update: { value }, create: { key: importReqKey(sn), value } }).catch(() => {});
}
/** طلب سحب حديث؟ يرجع أرقام الموظفين المختارين (null = الكل) أو false */
export async function importRequestedRecently(sn: string): Promise<{ pins: string[] | null } | false> {
  const row = await db.setting.findUnique({ where: { key: importReqKey(sn) } }).catch(() => null);
  if (!row?.value) return false;
  let at = row.value; let pins: string[] | null = null;
  try { const p = JSON.parse(row.value); at = p.at; pins = Array.isArray(p.pins) ? p.pins : null; } catch { /* صيغة قديمة: تاريخ فقط */ }
  return Date.now() - new Date(at).getTime() < 15 * 60_000 ? { pins } : false;
}

/**
 * تطبيق مستخدمي الجهاز على الموظفين: «5» على الجهاز = «005» في البرنامج،
 * الاسم المعدل على الجهاز ينزل على البرنامج، ورقم الجهاز يُحفظ لو فاضي.
 * create=true: الرقم غير الموجود في البرنامج يُضاف موظفًا جديدًا.
 */
export async function applyDeviceUsers(deviceName: string, users: { pin: string; name: string }[], create: boolean, useNames = true) {
  const { matchEmployeeByPin, nameFromDevice, IMPORT_NOTE } = await import('@/lib/pin-match');
  let created = 0; let existing = 0;
  const createdList: { code: string; name: string }[] = [];
  const renamedList: { code: string; from: string; to: string }[] = [];
  const ambiguous: string[] = [];
  const toLink: string[] = [];
  for (const { pin, name: rawName } of users) {
    if (!pin) continue;
    const found = await matchEmployeeByPin(pin);
    if (found === 'ambiguous') { ambiguous.push(pin); continue; }
    if (found) {
      existing++; toLink.push(found.id);
      const emp = await db.employee.findUnique({ where: { id: found.id }, select: { code: true, name: true, nameEn: true, pin: true } });
      if (!emp) continue;
      const patch = useNames ? nameFromDevice(emp, rawName, pin) : null;
      const data = { ...(patch || {}), ...(emp.pin ? {} : { pin }) };
      if (Object.keys(data).length) await db.employee.update({ where: { id: found.id }, data });
      if (patch) renamedList.push({ code: emp.code, from: patch.name ? emp.name : (emp.nameEn || ''), to: (patch.name || patch.nameEn)! });
      continue;
    }
    if (!create) continue;
    const name = rawName || `موظف ${pin}`;
    const emp = await db.employee.create({ data: { code: pin, pin, name, status: 'active', basicSalary: 0, notes: `${IMPORT_NOTE} ${deviceName}` } });
    created++; toLink.push(emp.id); createdList.push({ code: pin, name });
  }
  return { created, existing, createdList, renamedList, ambiguous, toLink };
}

export interface ImportUsersResult {
  onDevice: number; created: number; existing: number; linkedPunches: number; renamed: number;
  createdList: { code: string; name: string }[]; renamedList: { code: string; from: string; to: string }[];
  ambiguous: string[]; message: string;
  bio?: { cards: number; passwords: number; fingers: number; note: string };
}

/**
 * استيراد الموظفين المسجلين على جهاز البصمة: كل رقم غير موجود في النظام يُضاف موظفًا جديدًا
 * (الرقم الوظيفي = رقم الجهاز)، ثم تُربط كل بصماته السابقة. الموجودون لا يُعدَّلون.
 */
export async function importDeviceUsers(deviceId: string, userId?: string | null, employeeIds?: string[], fields: SyncFields = DEFAULT_FIELDS): Promise<ImportUsersResult> {
  const device = await db.device.findUnique({ where: { id: deviceId } });
  if (!device) throw new DevicePullError('الجهاز غير موجود');
  // موظفين مختارين فقط: أرقامهم (رقم البصمة أو الرقم الوظيفي)
  const { samePin, devicePin } = await import('@/lib/pin-match');
  const onlyPins = employeeIds?.length
    ? (await db.employee.findMany({ where: { id: { in: employeeIds } }, select: { pin: true, code: true } })).flatMap((e) => [e.pin, e.code].filter(Boolean) as string[])
    : null;
  const wanted = (pin: string) => !onlyPins || onlyPins.some((p) => samePin(p, pin) || p === pin);

  let users: { pin: string; name: string }[];
  if (device.mode === 'push' && device.vendor !== 'actatek') {
    // جهاز يرسل للبرنامج: الأسماء التي أرسلها الجهاز + كل رقم له بصمات غير مربوطة من هذا الجهاز
    const names = await getDeviceUsers(device.sn);
    const pins = await db.attendanceLog.groupBy({ by: ['pin'], where: { sn: device.sn, employeeId: null } });
    const all = new Set([...Object.keys(names), ...pins.map((p) => p.pin)]);
    users = [...all].map((pin) => ({ pin, name: names[pin] || '' }));
    // اطلب الأسماء من الجهاز (تُحدَّث تلقائيًا عند وصولها)
    // أجهزة الدخول (SpeedFace وغيرها) لها أمر مختلف لقراءة المستخدمين
    const { requestUserList } = await import('@/lib/zk/user-records');
    await requestUserList(device.sn).catch(() => {});
    // الرد يوصل بعد ثواني: أسماء الجهاز وقتها تتطبق على الموظفين بنفس الطريقة (لمدة 15 دقيقة)
    await markImportRequested(device.sn, onlyPins);
  } else try {
    if (!device.ipAddress) throw new DevicePullError('لم يُسجَّل عنوان IP للجهاز — عدّل الجهاز وأدخل IP الشبكة الخاص به');
    if (device.vendor === 'actatek') {
      if (!device.apiUser || !device.apiPassword) throw new DevicePullError('أدخل اسم مستخدم وكلمة سر جهاز ACTAtek في بيانات الجهاز');
      users = await getActatekUsers({
        ip: device.ipAddress, port: device.port && device.port !== 4370 ? device.port : null, https: device.useHttps,
        username: device.apiUser, password: decryptSecret(device.apiPassword),
      });
    } else {
      users = await getLocalDeviceUsers({ ip: device.ipAddress, port: device.port || 4370, commKey: device.commKey || undefined });
    }
  } catch (e) {
    if (e instanceof DevicePullError) throw e;
    throw new DevicePullError(e instanceof ActatekError || e instanceof LocalDeviceError ? e.message : `تعذر قراءة الموظفين من الجهاز ${device.ipAddress}`);
  }

  const unique = new Map<string, string>();
  for (const u of users) if (u.pin && !unique.has(u.pin) && wanted(u.pin)) unique.set(u.pin, u.name);
  const { created, existing, createdList, renamedList, ambiguous, toLink } = await applyDeviceUsers(device.name, [...unique].map(([pin, name]) => ({ pin, name })), true, fields.name);
  const linkedPunches = await linkPunchesToEmployees(toLink);

  // الكارت / كلمة السر / البصمة: بتتحفظ في البرنامج علشان تترفع على جهاز تاني (قراءة فقط من الجهاز)
  const bio = { cards: 0, passwords: 0, fingers: 0, note: '' };
  if (fields.card || fields.password || fields.finger) {
    try {
      if (device.mode === 'local' && device.vendor === 'zkteco' && device.ipAddress) {
        const { readLocalBio } = await import('@/lib/zk/local');
        const r = await readLocalBio({ ip: device.ipAddress, port: device.port || 4370, commKey: device.commKey || undefined }, fields.finger);
        for (const u of r.users) {
          if (!unique.has(u.pin)) continue;
          const fingers = fields.finger ? r.fingers[devicePin(u.pin)] || [] : [];
          const patch = { card: fields.card ? u.card : undefined, password: fields.password ? u.password : undefined, fingers, fpVersion: r.fpVersion, from: device.name };
          if (!patch.card && !patch.password && !fingers.length) continue;
          await saveBio(u.pin, patch);
          if (patch.card) bio.cards++;
          if (patch.password) bio.passwords++;
          bio.fingers += fingers.length;
        }
      } else if (device.mode === 'push' && device.vendor === 'zkteco') {
        const { getUserRecords } = await import('@/lib/zk/user-records');
        const recs = await getUserRecords(device.sn);
        for (const r of Object.values(recs)) {
          if (!unique.has(r.pin)) continue;
          const card = fields.card ? (r.cardno || r.card || '').replace(/^0+$/, '') : '';
          const password = fields.password ? (r.password || r.passwd || '') : '';
          if (!card && !password) continue;
          await saveBio(r.pin, { card: card || undefined, password: password || undefined, from: device.name });
          if (card) bio.cards++;
          if (password) bio.passwords++;
        }
        if (fields.finger) bio.note = 'البصمة بتتسحب من أجهزة الشبكة (4370) بس حاليًا';
      } else if (fields.finger) bio.note = 'البصمة مش متاحة لهذا الجهاز';
    } catch (e) {
      bio.note = `تعذر قراءة الكارت/كلمة السر/البصمة: ${e instanceof Error ? e.message : e}`;
    }
  }
  const bioText = [bio.fingers && `${bio.fingers} بصمة`, bio.cards && `${bio.cards} كارت`, bio.passwords && `${bio.passwords} كلمة سر`].filter(Boolean).join('، ');

  await logAudit({
    userId: userId || undefined, action: 'create', entity: 'employee', entityId: device.id,
    description: `سحب الموظفين من الجهاز ${device.name}: ${created} جديد، ${existing} موجود، ${renamedList.length} اسم اتعدل، ربط ${linkedPunches} بصمة`
      + (renamedList.length ? ` — ${renamedList.slice(0, 20).map((r) => `${r.code}: ${r.from || '—'} ← ${r.to}`).join('، ')}` : '')
      + (ambiguous.length ? ` — أرقام مكررة لم تُربط: ${ambiguous.join('، ')}` : ''),
  });

  return {
    bio, onDevice: unique.size, created, existing, linkedPunches, createdList, renamed: renamedList.length, renamedList, ambiguous,
    message: (created
      ? `تمت إضافة ${created} موظف من الجهاز وربط ${linkedPunches} بصمة — أكمل بياناتهم (الراتب، القسم، تاريخ التعيين) من صفحة الموظفين`
      : `كل موظفي الجهاز (${unique.size}) موجودون في النظام — رُبطت ${linkedPunches} بصمة`)
      + (renamedList.length ? ` — اتحدّث اسم ${renamedList.length} موظف من الجهاز` : '')
      + (bioText ? ` — اتحفظ في البرنامج: ${bioText}` : '')
      + (bio.note ? ` — ${bio.note}` : '')
      + (ambiguous.length ? ` — تنبيه: الأرقام ${ambiguous.join('، ')} لها أكثر من موظف في البرنامج (مثل 05 و 005) — صحّح رقم البصمة يدويًا` : ''),
  };
}

export interface DeviceTestResult {
  ok: boolean; message: string; kind: string;
  info?: { model?: string; sn?: string; users?: number; logs?: number; capacity?: number; protocol?: string; firmware?: string };
  admsGuide?: string[];
}

/** اختبار الاتصال: يتصل بالجهاز ويقرأ بياناته فقط (بدون سحب أو تعديل) */
export async function testDevice(deviceId: string, serverHint: string): Promise<DeviceTestResult> {
  const device = await db.device.findUnique({ where: { id: deviceId } });
  if (!device) throw new DevicePullError('الجهاز غير موجود');
  if (device.mode === 'push') {
    const seen = device.lastSeenAt && Date.now() - device.lastSeenAt.getTime() < 10 * 60_000;
    return {
      ok: !!seen, kind: 'zk-push',
      message: seen ? `الجهاز يرسل للبرنامج — آخر اتصال ${device.lastSeenAt?.toISOString()}` : 'الجهاز لم يتصل بالبرنامج بعد — اضبط إعدادات السيرفر على الجهاز كالتالي:',
      admsGuide: [
        'من قائمة الجهاز: Comm ← Cloud Server Setting (أو ADMS)',
        `Server Address: ${serverHint.split(':')[0]}`,
        `Server Port: ${serverHint.split(':')[1] || '3000'}`,
        'فعّل Enable Domain Name = لا، ثم احفظ وأعد تشغيل الجهاز',
        'الجهاز يتصل خلال دقيقة ويظهر «متصل» هنا',
      ],
    };
  }
  if (!device.ipAddress) throw new DevicePullError('لم يُسجَّل عنوان IP للجهاز');
  try {
    if (device.vendor === 'actatek') {
      if (!device.apiUser || !device.apiPassword) throw new DevicePullError('أدخل اسم مستخدم وكلمة سر جهاز ACTAtek');
      const users = await getActatekUsers({
        ip: device.ipAddress, port: device.port && device.port !== 4370 ? device.port : null, https: device.useHttps,
        username: device.apiUser, password: decryptSecret(device.apiPassword),
      });
      await markDevice(device.id, null);
      return { ok: true, kind: 'actatek', message: `تم الاتصال بجهاز ACTAtek بنجاح — عليه ${users.length} موظف`, info: { users: users.length } };
    }
    const info = await getLocalDeviceInfo({ ip: device.ipAddress, port: device.port || 4370, commKey: device.commKey || undefined });
    await markDevice(device.id, null);
    if (info.sn && device.sn.startsWith('LOCAL-') && !(await db.device.findUnique({ where: { sn: info.sn } }))) {
      await db.device.update({ where: { id: device.id }, data: { sn: info.sn } }).catch(() => {});
    }
    return { ok: true, kind: 'zk-local', message: `تم الاتصال بالجهاز بنجاح — عليه ${info.logs ?? '?'} بصمة و${info.users ?? '?'} موظف`, info };
  } catch (e) {
    const known = e instanceof DevicePullError || e instanceof ActatekError || e instanceof LocalDeviceError;
    if (!known) console.warn('[device-test]', e);
    const msg = known ? (e as Error).message : `تعذر الاتصال بالجهاز ${device.ipAddress} (${e instanceof Error ? e.message : String(e)})`;
    await markDevice(device.id, msg);
    return { ok: false, kind: device.vendor === 'actatek' ? 'actatek' : 'zk-local', message: msg };
  }
}
