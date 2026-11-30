// حفظ بصمات واردة من جهاز (ADMS أو أجهزة التحكم بالدخول) — إضافة فقط بلا تعديل أبدًا
import { db } from '@/lib/db';
import { ensureEmployeesForPins, recomputeDays } from '@/lib/auto-employees';
import { resolveEmployeeByPin } from '@/lib/attendance';
import { dateKey } from '@/lib/time';
import { logAudit } from '@/lib/audit';
import { linkPendingPhotos } from '@/lib/zk/photos';
import type { RawPunch } from '@/lib/zk/protocol';

export async function ingestPunches(sn: string, punches: RawPunch[]): Promise<{ inserted: number; duplicates: number; unknown: number }> {
  if (!punches.length) return { inserted: 0, duplicates: 0, unknown: 0 };
  let inserted = 0;
  let duplicates = 0;
  const unknownPins = new Set<string>();

  for (const p of punches) {
    const emp = await resolveEmployeeByPin(p.pin);
    try {
      await db.attendanceLog.create({
        data: {
          sn,
          pin: p.pin,
          employeeId: emp?.id || null,
          punchTime: p.punchTime,
          status: p.status,
          verify: p.verify,
          workCode: p.workCode || null,
          source: 'adms',
        },
      });
      inserted++;
      if (!emp) unknownPins.add(p.pin);
    } catch {
      // قيد فريد (sn,pin,punchTime,status) يمنع التكرار مهما أرسل الجهاز (قاعدة 3)
      duplicates++;
    }
  }

  // صور وصلت قبل سجلاتها
  if (inserted > 0) await linkPendingPhotos(sn, punches).catch(() => {});

  // الأرقام غير المسجلة تُضاف موظفين تلقائيًا (بيانات ناقصة) وتُربط بصماتها وتُحسب
  if (unknownPins.size) await ensureEmployeesForPins(unknownPins, sn).catch((e) => console.error('[auto-employees]', e));

  // إعادة حساب كل الأيام التي وصلت فيها بصمات (وليس اليوم فقط)
  const pairs = new Map<string, Set<string>>();
  for (const p of punches) {
    const emp = await resolveEmployeeByPin(p.pin);
    if (!emp || unknownPins.has(p.pin)) continue;
    if (!pairs.has(emp.id)) pairs.set(emp.id, new Set());
    pairs.get(emp.id)!.add(dateKey(p.punchTime));
  }
  await recomputeDays(pairs).catch(() => {});

  if (inserted > 0) {
    await logAudit({
      action: 'sync', entity: 'device', entityId: sn,
      description: `استقبال ${inserted} سجلة من الجهاز ${sn} (${duplicates} مكررة متجاهلة، ${unknownPins.size} pin غير معروف)`,
    });
  }
  return { inserted, duplicates, unknown: unknownPins.size };
}
