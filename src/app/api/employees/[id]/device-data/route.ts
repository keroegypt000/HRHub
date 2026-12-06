// /api/employees/[id]/device-data — الكارت وكلمة السر والبصمات والوجه لموظف (صفحة الموظف)
// GET: عرض. PUT: تعديل الكارت/كلمة السر في البرنامج بس (بتترفع للجهاز مع «رفع للبصمة» لو خانته فاضية).
import { NextRequest } from 'next/server';
import { db } from '@/lib/db';
import { requireRead, requireWrite, handle, ok, fail } from '@/lib/api';
import { canWrite } from '@/lib/auth';
import { logAudit } from '@/lib/audit';
import { devicePin, samePin } from '@/lib/pin-match';
import { getBio, setCredentials } from '@/lib/zk/bio-store';
import { getUserRecords } from '@/lib/zk/user-records';
import { mergeDeviceData } from '@/lib/zk/employee-device-data';

async function load(id: string, showPassword: boolean) {
  const emp = await db.employee.findUnique({ where: { id }, select: { code: true, pin: true, name: true, photo: { select: { id: true, fileName: true } } } });
  if (!emp) return null;
  const pin = devicePin((emp.pin || emp.code || '').trim());
  const devices = await db.device.findMany({ where: { enabled: true, mode: 'push' }, select: { name: true, sn: true } });
  const withRecs = await Promise.all(devices.map(async (d) => {
    const recs = await getUserRecords(d.sn).catch(() => ({} as Record<string, Record<string, string>>));
    const rec = Object.values(recs).find((r) => samePin(r.pin, pin)) || null;
    return { name: d.name, rec };
  }));
  return { emp, data: mergeDeviceData({ pin, bio: await getBio(pin), devices: withRecs, photo: emp.photo, showPassword }) };
}

export async function GET(req: NextRequest, ctx: { params: Promise<{ id: string }> }) {
  return handle(async () => {
    const user = await requireRead(req, 'employees');
    const { id } = await ctx.params;
    const r = await load(id, canWrite(user, 'employees'));
    if (!r) return fail(404, 'الموظف غير موجود');
    return ok(r.data);
  });
}

const clean = (v: unknown, max: number) => (typeof v === 'string' ? v.trim().slice(0, max) : undefined);

export async function PUT(req: NextRequest, ctx: { params: Promise<{ id: string }> }) {
  return handle(async () => {
    const user = await requireWrite(req, 'employees');
    const { id } = await ctx.params;
    const body = await req.json().catch(() => ({}));
    const card = clean(body.card, 20);
    const password = clean(body.password, 8);
    if (card && !/^\d+$/.test(card)) return fail(400, 'رقم الكارت لازم يكون أرقام بس');
    if (password && !/^\d+$/.test(password)) return fail(400, 'كلمة السر على الجهاز لازم تكون أرقام بس (لحد 8)');
    const r = await load(id, true);
    if (!r) return fail(404, 'الموظف غير موجود');
    await setCredentials(r.data.pin, { card, password });
    await logAudit({ userId: user.id, action: 'update', entity: 'employee', entityId: id, description: `تعديل كارت/كلمة سر البصمة للموظف: ${r.emp.name}` });
    const after = await load(id, true);
    return ok(after!.data);
  });
}
