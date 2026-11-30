// /iclock/push — جهاز التحكم بالدخول يطلب إعدادات الاتصال بعد التسجيل
import { NextRequest } from 'next/server';
import { getSettings } from '@/lib/settings';
import { touchDevice, clientIp } from '@/lib/zk/devices';
import { accConfigText } from '@/lib/zk/acc';

export async function POST(req: NextRequest) {
  const sn = (req.nextUrl.searchParams.get('SN') || '').trim();
  if (!sn) return new Response('BAD REQUEST', { status: 400 });
  const settings = await getSettings();
  if (!settings.admsEnabled) return new Response('DISABLED', { status: 503 });
  if (!(await touchDevice(sn, clientIp(req.headers)))) return new Response('SN NOT REGISTERED', { status: 403 });
  return new Response(accConfigText(sn), { status: 200, headers: { 'Content-Type': 'text/plain; charset=utf-8' } });
}

export async function GET(req: NextRequest) {
  return POST(req);
}
