// /api/devices/[id]/users — المستخدمين على جهاز البصمة نفسه
// GET: القائمة (?refresh=1 يطلب قائمة جديدة من الأجهزة اللي بتبعت للبرنامج)
// DELETE: مسح مستخدمين من الجهاز نفسه (مش من البرنامج) — لازم confirm: true من نافذة التأكيد
import { NextRequest } from 'next/server';
import { requireRead, requireWrite, ok, fail, handle } from '@/lib/api';
import { logAudit } from '@/lib/audit';
import { LocalDeviceError } from '@/lib/zk/local';
import { deleteDeviceUsers, listDeviceUsers } from '@/lib/zk/device-users';

const known = (e: unknown) => e instanceof LocalDeviceError ? fail(502, e.message)
  : e instanceof Error && /غير موجود|متاح|IP|اختار/.test(e.message) ? fail(400, e.message) : null;

export async function GET(req: NextRequest, ctx: { params: Promise<{ id: string }> }) {
  return handle(async () => {
    await requireRead(req, 'devices');
    const { id } = await ctx.params;
    try { return ok(await listDeviceUsers(id, req.nextUrl.searchParams.get('refresh') === '1')); }
    catch (e) { const r = known(e); if (r) return r; throw e; }
  });
}

export async function DELETE(req: NextRequest, ctx: { params: Promise<{ id: string }> }) {
  return handle(async () => {
    const user = await requireWrite(req, 'devices');
    const { id } = await ctx.params;
    const body = await req.json().catch(() => ({} as { pins?: unknown; confirm?: unknown }));
    if (body.confirm !== true) return fail(400, 'لازم تأكيد المسح من نافذة التأكيد');
    const pins = Array.isArray(body.pins) ? body.pins.map(String) : [];
    if (pins.length > 500) return fail(400, 'أقصى عدد في المرة 500');
    try {
      const r = await deleteDeviceUsers(id, pins);
      await logAudit({
        userId: user.id, action: 'delete', entity: 'device', entityId: id,
        description: `مسح من جهاز البصمة نفسه: ${r.deleted.join('، ') || '—'}${r.mode === 'queued' ? ' (أمر مبعوت للجهاز)' : ''}`,
      });
      return ok(r);
    } catch (e) { const r = known(e); if (r) return r; throw e; }
  });
}
