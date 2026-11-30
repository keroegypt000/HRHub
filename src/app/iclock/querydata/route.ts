// /iclock/querydata — نتائج أوامر DATA QUERY من أجهزة التحكم بالدخول:
// tablename=user (المستخدمون وأسماؤهم) و tablename=transaction (كل السجلات المحفوظة على الجهاز)
import { NextRequest } from 'next/server';
import { getSettings } from '@/lib/settings';
import { saveDeviceUsers } from '@/lib/zk/adms';
import { touchDevice, clientIp } from '@/lib/zk/devices';
import { ingestPunches } from '@/lib/zk/ingest';
import { parseAccUsers, parseAccTransactions } from '@/lib/zk/acc';
import { logAudit } from '@/lib/audit';
import { saveUserRecords, parseAccUserRecords } from '@/lib/zk/user-records';

export async function POST(req: NextRequest) {
  const params = req.nextUrl.searchParams;
  const sn = (params.get('SN') || '').trim();
  if (!sn) return new Response('BAD REQUEST', { status: 400 });
  const settings = await getSettings();
  if (!settings.admsEnabled) return new Response('DISABLED', { status: 503 });
  if (!(await touchDevice(sn, clientIp(req.headers)))) return new Response('SN NOT REGISTERED', { status: 403 });

  const tablename = (params.get('tablename') || '').trim();
  const body = await req.text().catch(() => '');
  const count = body.split(/\r?\n/).filter((l) => l.trim()).length;

  if (tablename.toLowerCase() === 'user') {
    const users = parseAccUsers(body);
    await saveDeviceUsers(sn, users).catch(() => 0);
    await saveUserRecords(sn, parseAccUserRecords(body)).catch(() => 0);
    await logAudit({ action: 'sync', entity: 'device', entityId: sn, description: `مزامنة ${users.length} مستخدم من الجهاز ${sn}` }).catch(() => {});
  } else if (tablename.toLowerCase() === 'transaction') {
    await ingestPunches(sn, parseAccTransactions(body)).catch((e) => console.error('[acc querydata]', e));
  }
  return new Response(`${tablename || 'data'}=${count}`, { status: 200, headers: { 'Content-Type': 'text/plain; charset=utf-8' } });
}
