// /iclock/cdata — نقطة ADMS الموحدة: handshake (GET options=all)، keep-alive (GET)،
// ATTLOG (POST)، USERINFO/FP (POST). بلا مصادقة مستخدم بطبيعة البروتوكول،
// مع تحقق SN وrate limit بسيط لمنع الإغراق.
import { NextRequest } from 'next/server';
import { db } from '@/lib/db';
import { handshakeText, takeCommands, saveStamp, saveDeviceUsers } from '@/lib/zk/adms';
import {
  parseATTLOG, parseUSERINFO,
} from '@/lib/zk/protocol';
import { getSettings } from '@/lib/settings';
import { resolveEmployeeByPin } from '@/lib/attendance';
import { logAudit } from '@/lib/audit';
import { parseAttPhoto, parseUserPhotos, savePunchPhoto, saveUserPhotos } from '@/lib/zk/photos';
import { upsertDeviceAuto, touchDevice } from '@/lib/zk/devices';
import { ingestPunches } from '@/lib/zk/ingest';
import { saveUserRecords, getUserRecords, parseAttUserRecords, parseAccUserRecords } from '@/lib/zk/user-records';
import { queueCommands } from '@/lib/zk/adms';
import {
  isAccRequest, markAccDevice, accConfigText, parseRtlog, parseAccPhoto, parseAccUsers, parseAccTransactions,
} from '@/lib/zk/acc';

// rate limit بسيط لكل SN على مسار ADMS (منع الإغراق)
const admsHits = new Map<string, { count: number; windowStart: number }>();

// تخفيف الحمل على قاعدة البيانات جدًا: كل استعلام يُحتسب عملية في Prisma Postgres،
// وkeep-alive كان يستدعي 4 استعلامات كل 30 ثانية لكل جهاز ≈ 11,500 عملية/يوم/جهاز —
// أي ping أسرع من 5 دقائق يُرد عليه "OK" من الذاكرة مباشرة بلا أي استعلام.
// الحالة على الشاشة تتحدث كل 5 دقائق، وعتبة الاعتبار offline الافتراضية 10 دقائق فما زالت صحيحة.
const KA_THROTTLE_MS = 5 * 60_000;
const kaHandled = new Map<string, number>();

function admsRateLimited(sn: string): boolean {
  const now = Date.now();
  const rec = admsHits.get(sn);
  if (!rec || now - rec.windowStart > 60_000) {
    admsHits.set(sn, { count: 1, windowStart: now });
    return false;
  }
  rec.count++;
  return rec.count > 600; // 600 طلب/دقيقة لكل جهاز — أقصى من أي جهاز حقيقي بكثير
}

/** GET: handshake أو keep-alive */
export async function GET(req: NextRequest) {
  const params = req.nextUrl.searchParams;
  const sn = (params.get('SN') || '').trim();
  const ip = req.headers.get('x-forwarded-for') || req.headers.get('x-real-ip') || 'unknown';

  if (!sn) return new Response('BAD REQUEST', { status: 400 });
  if (admsRateLimited(sn)) return new Response('BUSY', { status: 429 });

  const handshake = params.get('options') === 'all' || params.get('pushver');

  // مسار سريع: ping متكرر (أقل من 5 دقائق من آخر معالجة) — رد فوري من الذاكرة بلا قاعدة بيانات
  if (!handshake) {
    const now = Date.now();
    const last = kaHandled.get(sn) || 0;
    if (now - last < KA_THROTTLE_MS) {
      return new Response('OK', { status: 200, headers: { 'Content-Type': 'text/plain; charset=utf-8' } });
    }
  }

  const settings = await getSettings();
  if (!settings.admsEnabled) return new Response('DISABLED', { status: 503 });

  if (handshake) {
    const accepted = await upsertDeviceAuto(sn, ip, params.get('pushver') || undefined);
    if (!accepted) return new Response('SN NOT REGISTERED', { status: 403 });
    kaHandled.set(sn, Date.now());
    // أجهزة التحكم بالدخول (SpeedFace وغيرها) تنتظر إعدادات بروتوكول acc
    if (isAccRequest(params)) {
      await markAccDevice(sn).catch(() => {});
      // نحتاج سجلات المستخدمين الكاملة لمزامنة الأسماء — نطلبها مرة لو لم تصل بعد
      if (!Object.keys(await getUserRecords(sn).catch(() => ({}))).length) {
        await queueCommands(sn, ['DATA QUERY tablename=user,fielddesc=*,filter=*']).catch(() => {});
      }
      return new Response(accConfigText(sn), { status: 200, headers: { 'Content-Type': 'text/plain; charset=utf-8' } });
    }
    return new Response(await handshakeText(sn), {
      status: 200, headers: { 'Content-Type': 'text/plain; charset=utf-8' },
    });
  }

  // keep-alive — يُحدَّث الحالة مرة كل 5 دقائق كحد أقصى (بعد المسار السريع)
  kaHandled.set(sn, Date.now());
  const known = await touchDevice(sn, ip);
  if (!known) {
    const accepted = await upsertDeviceAuto(sn, ip);
    if (!accepted) return new Response('SN NOT REGISTERED', { status: 403 });
  }
  const commands = await takeCommands(sn);
  // لا أمر افتراضي: الجهاز يدفع السجلات الجديدة فورًا (RealTime=1)،
  // وإرسال CHECKIN مع كل ping كان يجعل الجهاز يعيد رفع سجلاته باستمرار —
  // استهلاك ضخم للعمليات وتكرارات تُرفض بالقيد الفريد. أوامر الجلب تُرسل يدويًا من صفحة الأجهزة.
  return new Response(commands.length ? commands.join('\n') : 'OK', {
    status: 200, headers: { 'Content-Type': 'text/plain; charset=utf-8' },
  });
}

/** POST: ATTLOG أو USERINFO أو FP */
export async function POST(req: NextRequest) {
  const params = req.nextUrl.searchParams;
  const sn = (params.get('SN') || '').trim();
  const table = params.get('table') || 'ATTLOG';
  const ip = req.headers.get('x-forwarded-for') || req.headers.get('x-real-ip') || 'unknown';

  if (!sn) return new Response('BAD REQUEST', { status: 400 });
  if (admsRateLimited(sn)) return new Response('BUSY', { status: 429 });

  const settings = await getSettings();
  if (!settings.admsEnabled) return new Response('DISABLED', { status: 503 });

  // touch باستعلام واحد بدل اثنين
  const touched = await touchDevice(sn, ip);
  if (!touched) {
    const accepted = await upsertDeviceAuto(sn, ip);
    if (!accepted) return new Response('SN NOT REGISTERED', { status: 403 });
  }

  // ===== أجهزة التحكم بالدخول (acc): أحداث فورية + صور + جداول =====
  if (table === 'options' || table === 'rtstate') return new Response('OK', { status: 200 });
  if (table === 'rtlog') {
    await ingestPunches(sn, parseRtlog(await req.text().catch(() => ''))).catch((e) => console.error('[acc rtlog]', e));
    return new Response('OK', { status: 200 });
  }
  if (table === 'tabledata') {
    const tablename = (params.get('tablename') || '').toLowerCase();
    const text = await req.text().catch(() => '');
    if (tablename === 'attphoto') {
      const photo = parseAccPhoto(text);
      if (photo) await savePunchPhoto(sn, photo).catch(() => {});
    } else if (tablename === 'user') {
      await saveDeviceUsers(sn, parseAccUsers(text)).catch(() => 0);
      await saveUserRecords(sn, parseAccUserRecords(text)).catch(() => 0);
    } else if (tablename === 'transaction') {
      await ingestPunches(sn, parseAccTransactions(text)).catch((e) => console.error('[acc transaction]', e));
    }
    return new Response('OK', { status: 200 });
  }

  // ===== ATTPHOTO: صورة لحظة البصمة (بيانات ثنائية) =====
  if (table === 'ATTPHOTO' || req.nextUrl.pathname.endsWith('/fdata')) {
    const buf = Buffer.from(await req.arrayBuffer().catch(() => new ArrayBuffer(0)));
    const photo = parseAttPhoto(buf);
    if (photo) await savePunchPhoto(sn, photo).catch(() => {});
    await saveStamp(sn, 'ATTPHOTO', params.get('Stamp')).catch(() => {});
    return new Response('OK', { status: 200 });
  }

  const body = await req.text().catch(() => '');

  // ===== صور الموظفين المسجلة على الجهاز (USERPIC/BIOPHOTO) — تأتي ضمن OPERLOG/USERINFO =====
  if (/Content=/.test(body)) {
    const saved = await saveUserPhotos(parseUserPhotos(body)).catch(() => 0);
    if (saved) {
      await logAudit({ action: 'sync', entity: 'device', entityId: sn, description: `استلام ${saved} صورة موظف من الجهاز ${sn}` });
    }
    if (table !== 'USERINFO' && table !== 'ATTLOG') return new Response('OK', { status: 200 });
  }
  if (table === 'OPERLOG') {
    await saveStamp(sn, 'OPERLOG', params.get('Stamp')).catch(() => {});
    // أسماء المستخدمين تأتي ضمن OPERLOG بصيغة USER PIN=..	Name=..
    await saveDeviceUsers(sn, parseUSERINFO(body)).catch(() => 0);
    await saveUserRecords(sn, parseAttUserRecords(body)).catch(() => 0);
  }
  if (table === 'OPERLOG' || table === 'USERPIC' || table === 'BIOPHOTO') return new Response('OK', { status: 200 });

  // ===== USERINFO: مزامنة أسماء وربط pin بموظف =====
  if (table === 'USERINFO' || table === 'FP') {
    const users = parseUSERINFO(body);
    await saveDeviceUsers(sn, users).catch(() => 0);
    await saveUserRecords(sn, parseAttUserRecords(body)).catch(() => 0);
    let linked = 0;
    for (const u of users) {
      const emp = await resolveEmployeeByPin(u.pin);
      if (emp) linked++;
    }
    await logAudit({
      action: 'sync', entity: 'device', entityId: sn,
      description: `مزامنة مستخدمين من الجهاز ${sn}: ${users.length} مستخدمًا، ${linked} مربوطًا`,
    });
    return new Response('OK', { status: 200 });
  }

  // ===== ATTLOG: السجلات الخام — إضافة فقط بلا تعديل أبدًا (قاعدة 2) =====
  const punches = parseATTLOG(body);
  await saveStamp(sn, 'ATTLOG', params.get('Stamp')).catch(() => {});
  if (!punches.length) return new Response('OK', { status: 200 });

  await ingestPunches(sn, punches);

  return new Response('OK', { status: 200 });
}
