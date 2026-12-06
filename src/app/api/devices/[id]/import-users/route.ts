import { NextRequest } from 'next/server';
import { requireWrite, ok, fail, handle } from '@/lib/api';
import { importDeviceUsers, DevicePullError } from '@/lib/device-pull';
import { parseFields } from '@/lib/zk/bio-store';

/** POST /api/devices/[id]/import-users — إضافة موظفي جهاز البصمة للنظام وربط بصماتهم */
export async function POST(req: NextRequest, ctx: { params: Promise<{ id: string }> }) {
  return handle(async () => {
    const user = await requireWrite(req, 'employees');
    const { id } = await ctx.params;
    try {
      const body = await req.json().catch(() => ({} as { employeeIds?: string[]; fields?: unknown }));
      return ok(await importDeviceUsers(id, user.id, Array.isArray(body.employeeIds) ? body.employeeIds : undefined, parseFields(body.fields)));
    } catch (e) {
      if (e instanceof DevicePullError) return fail(502, e.message);
      throw e;
    }
  });
}
