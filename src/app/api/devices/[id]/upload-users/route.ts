import { NextRequest } from 'next/server';
import { requireWrite, ok, fail, handle } from '@/lib/api';
import { uploadEmployeesToDevice } from '@/lib/zk/user-records';
import { parseFields } from '@/lib/zk/bio-store';
import { LocalDeviceError } from '@/lib/zk/local';

/** POST /api/devices/[id]/upload-users — رفع موظفي البرنامج إلى جهاز البصمة (الجدد فقط) */
export async function POST(req: NextRequest, ctx: { params: Promise<{ id: string }> }) {
  return handle(async () => {
    await requireWrite(req, 'devices');
    const { id } = await ctx.params;
    const body = await req.json().catch(() => ({} as { employeeIds?: string[]; fields?: unknown }));
    try {
      return ok(await uploadEmployeesToDevice(id, Array.isArray(body.employeeIds) ? body.employeeIds : undefined, parseFields(body.fields)));
    } catch (e) {
      if (e instanceof LocalDeviceError) return fail(502, e.message);
      if (e instanceof Error && /غير موجود|متاح|IP/.test(e.message)) return fail(400, e.message);
      throw e;
    }
  });
}
