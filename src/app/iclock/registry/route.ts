// /iclock/registry — أجهزة التحكم بالدخول (acc) تسجل نفسها وترسل بياناتها (الموديل، IP، الإصدار)
// نرد برمز التسجيل، ونطلب منها رفع المستخدمين وكل السجلات المحفوظة عليها.
import { NextRequest } from 'next/server';
import { db } from '@/lib/db';
import { getSettings } from '@/lib/settings';
import { queueCommands } from '@/lib/zk/adms';
import { upsertDeviceAuto, clientIp } from '@/lib/zk/devices';
import { markAccDevice, registryCode, parseRegistry, accFetchAllCommands } from '@/lib/zk/acc';

export async function POST(req: NextRequest) {
  const sn = (req.nextUrl.searchParams.get('SN') || '').trim();
  if (!sn) return new Response('BAD REQUEST', { status: 400 });
  const settings = await getSettings();
  if (!settings.admsEnabled) return new Response('DISABLED', { status: 503 });

  const ip = clientIp(req.headers);
  const info = parseRegistry(await req.text().catch(() => ''));
  const accepted = await upsertDeviceAuto(sn, info.ip || ip, info.firmware);
  if (!accepted) return new Response('SN NOT REGISTERED', { status: 403 });

  const before = await db.device.findUnique({ where: { sn }, select: { model: true } });
  await db.device.updateMany({
    where: { sn },
    data: { lastSeenAt: new Date(), status: 'online', lastIp: info.ip || ip, ...(info.model && !before?.model ? { model: info.model } : {}) },
  }).catch(() => {});
  await markAccDevice(sn).catch(() => {});
  // كل تسجيل (أول اتصال أو بعد إعادة تشغيل الجهاز): اطلب المستخدمين والسجلات — المكرر يُرفض تلقائيًا
  await queueCommands(sn, accFetchAllCommands()).catch(() => {});

  return new Response(`RegistryCode=${registryCode(sn)}`, { status: 200, headers: { 'Content-Type': 'text/plain; charset=utf-8' } });
}

export async function GET(req: NextRequest) {
  return POST(req);
}
