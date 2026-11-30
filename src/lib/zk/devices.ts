// تسجيل أجهزة البصمة التي تتصل بالبرنامج (ADMS) — مشترك بين مسارات /iclock
import { db } from '@/lib/db';
import { getSettings } from '@/lib/settings';
import { logAudit } from '@/lib/audit';

/** يضيف الجهاز تلقائيًا إن كان القبول التلقائي مفعّلًا — يرجع false إن كان الجهاز مرفوضًا */
export async function upsertDeviceAuto(sn: string, ip: string, pushVersion?: string): Promise<boolean> {
  const settings = await getSettings();
  const existing = await db.device.findUnique({ where: { sn } });
  if (existing) return true;
  if (!settings.autoAcceptDevices) return false;
  // قبول تلقائي مع توثيق
  await db.device.create({
    data: { sn, name: `جهاز جديد ${sn.slice(-6)}`, status: 'online', lastSeenAt: new Date(), lastIp: ip, pushVersion },
  });
  await logAudit({
    action: 'sync', entity: 'device', entityId: sn,
    description: `قبول تلقائي لجهاز جديد: ${sn} — وثّقه في صفحة الأجهزة`,
  });
  return true;
}

/** تحديث «آخر ظهور» باستعلام واحد — يرجع false إن لم يكن الجهاز مسجلًا */
export async function touchDevice(sn: string, ip: string): Promise<boolean> {
  const res = await db.device.updateMany({
    where: { sn },
    data: { lastSeenAt: new Date(), lastIp: ip, status: 'online' },
  }).catch(() => ({ count: 0 }));
  return res.count > 0;
}

/** عنوان المرسل كما تمرره البوابة الأمامية */
export function clientIp(headers: Headers): string {
  return headers.get('x-forwarded-for') || headers.get('x-real-ip') || 'unknown';
}
