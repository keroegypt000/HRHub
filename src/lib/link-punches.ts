// lib/link-punches.ts — ربط البصمات «غير المعروفة» بالموظف تلقائيًا عند إضافته أو تعديل رقمه
// البصمة تُسجَّل برقم الجهاز (PIN)؛ لو الموظف أضيف بعدها، نربط كل بصماته السابقة ونعيد حساب الحضور.
// الرقم يطابق حتى لو اختلفت الأصفار في البداية (الجهاز «5» = البرنامج «005»)، ولو الجهاز كان أضاف
// الشخص تلقائيًا كموظف منفصل يُدمج في الموظف الصحيح.
import { db } from '@/lib/db';
import { recomputeRange } from '@/lib/attendance';
import { pinVariants, findEmployeeByPin, mergeAutoDuplicates } from '@/lib/pin-match';

const dayKey = (d: Date) => new Date(d.getTime() + 3 * 3600_000).toISOString().slice(0, 10);

/** يربط البصمات غير المربوطة برقم الموظف (PIN أو الرقم الوظيفي) — يرجع عدد البصمات المربوطة */
export async function linkPunchesToEmployees(employeeIds: string[]): Promise<number> {
  if (!employeeIds.length) return 0;
  const touched = new Map<string, Date | null>();
  const merge = await mergeAutoDuplicates(employeeIds).catch(() => null);
  for (const t of merge?.touched || []) touched.set(t.id, t.from);

  const emps = await db.employee.findMany({ where: { id: { in: employeeIds } }, select: { id: true, pin: true, code: true } });
  let total = 0;
  for (const e of emps) {
    const keys = [...new Set([e.pin, e.code].filter((k): k is string => !!k && !!k.trim()).flatMap(pinVariants))];
    if (!keys.length) continue;
    const pins = await db.attendanceLog.groupBy({ by: ['pin'], where: { pin: { in: keys }, employeeId: null } });
    for (const { pin } of pins) {
      // نتأكد أن هذا الرقم يخص هذا الموظف فعلًا (لا يوجد موظف آخر أحق به)
      if ((await findEmployeeByPin(pin))?.id !== e.id) continue;
      const res = await db.attendanceLog.updateMany({ where: { pin, employeeId: null }, data: { employeeId: e.id } });
      if (res.count) { total += res.count; if (!touched.has(e.id)) touched.set(e.id, null); }
    }
  }
  if (touched.size) {
    // إعادة حساب الحضور من أقدم بصمة مربوطة (بحد أقصى سنة للخلف — الأقدم لا يؤثر على الرواتب الحالية)
    const ids = [...touched.keys()];
    const first = await db.attendanceLog.findFirst({ where: { employeeId: { in: ids } }, orderBy: { punchTime: 'asc' }, select: { punchTime: true } });
    const yearAgo = new Date(Date.now() - 365 * 86400_000);
    const from = first && first.punchTime > yearAgo ? first.punchTime : yearAgo;
    await recomputeRange({ from: dayKey(from), to: dayKey(new Date()), employeeIds: ids }).catch(() => {});
  }
  return total;
}

/** عند التشغيل: دمج كل المكررين الحاليين وإعادة حساب حضورهم */
export async function mergeAllAutoDuplicates(): Promise<{ merged: number; skipped: string[] }> {
  const r = await mergeAutoDuplicates();
  if (r.touched.length) {
    const yearAgo = new Date(Date.now() - 365 * 86400_000);
    const oldest = r.touched.map((t) => t.from).filter((d): d is Date => !!d).sort((a, b) => a.getTime() - b.getTime())[0];
    const from = oldest && oldest > yearAgo ? oldest : yearAgo;
    await recomputeRange({ from: dayKey(from), to: dayKey(new Date()), employeeIds: r.touched.map((t) => t.id) }).catch(() => {});
  }
  return { merged: r.merged, skipped: r.skipped };
}
