// مطابقة رقم البصمة بالموظف مع تجاهل الأصفار في البداية:
// أجهزة ZKTeco تخزن الرقم كعدد، فالموظف «005» في البرنامج يظهر على الجهاز «5» — هما نفس الشخص.
import { db } from '@/lib/db';
import { logAudit } from '@/lib/audit';

export const AUTO_NOTE = 'أضيف تلقائيًا من جهاز البصمة — أكمل بياناته';
/** ملاحظة الموظفين الذين أنشأهم زر «استيراد/سحب الموظفين من الجهاز» */
export const IMPORT_NOTE = 'مستورد من جهاز البصمة';
/** موظف أنشأه الجهاز أو الاستيراد (وليس مكتوبًا يدويًا في البرنامج) */
export const isAutoEmployee = (notes?: string | null) => !!notes && (notes.startsWith(AUTO_NOTE) || notes.startsWith(IMPORT_NOTE));

/** «5» و «05» و «005» ... (للأرقام فقط) — الأرقام التي فيها حروف تبقى كما هي */
export function pinVariants(pin: string): string[] {
  const p = String(pin ?? '').trim();
  if (!/^\d+$/.test(p)) return p ? [p] : [];
  const core = p.replace(/^0+/, '') || '0';
  const out = new Set([p, core]);
  for (let n = core.length + 1; n <= 10; n++) out.add(core.padStart(n, '0'));
  return [...out];
}

/** الرقم كما يخزنه الجهاز (بدون أصفار في البداية) */
export function devicePin(pin: string): string {
  const p = String(pin ?? '').trim();
  return /^\d+$/.test(p) ? p.replace(/^0+/, '') || '0' : p;
}

export const samePin = (a?: string | null, b?: string | null) => !!a && !!b && devicePin(a) === devicePin(b);

type Cand = { id: string; pin: string | null; code: string; notes: string | null };

/**
 * اختيار الموظف لرقم بصمة: المطابقة الحرفية أولًا، ثم المطابقة بدون الأصفار.
 * الموظف المسجل يدويًا يتقدم على الموظف الذي أضافه الجهاز تلقائيًا.
 * لو أكثر من موظف يدوي يطابق بدون أصفار (غموض) لا نختار أحدًا.
 */
export function pickEmployee(pin: string, cands: Cand[]): Cand | null {
  const p = String(pin).trim();
  const exact = (c: Cand) => c.pin === p || c.code === p;
  const manual = cands.filter((c) => !isAutoEmployee(c.notes));
  const auto = cands.filter((c) => isAutoEmployee(c.notes));
  for (const group of [manual, auto]) {
    const ex = group.find((c) => c.pin === p) || group.find(exact);
    if (ex) return ex;
    const loose = group.filter((c) => samePin(c.pin, p) || samePin(c.code, p));
    if (loose.length === 1) return loose[0];
    if (loose.length > 1) return null;
  }
  return null;
}

/** مثل findEmployeeByPin لكن يميّز «غير موجود» عن «أكثر من موظف بنفس الرقم» (لا ننشئ موظفًا جديدًا وقتها) */
export async function matchEmployeeByPin(pin: string): Promise<{ id: string } | 'ambiguous' | null> {
  const v = pinVariants(pin);
  if (!v.length) return null;
  const cands = await db.employee.findMany({
    where: { OR: [{ pin: { in: v } }, { code: { in: v } }] },
    select: { id: true, pin: true, code: true, notes: true },
  });
  const e = pickEmployee(pin, cands);
  if (e) return { id: e.id };
  return cands.some((c) => samePin(c.pin, pin) || samePin(c.code, pin)) ? 'ambiguous' : null;
}

const hasArabic = (s: string) => /[\u0600-\u06FF]/.test(s);
const isPlaceholder = (name: string, pin: string) => {
  const m = /^موظف\s+(\S+)$/.exec(name.trim());
  return !name.trim() || (!!m && samePin(m[1], pin));
};

/**
 * الاسم كما هو على جهاز البصمة → ما يتغير في ملف الموظف (أو null لو لا تغيير):
 * الاسم المؤقت «موظف 5» يُستبدل، والاسم العربي يبقى ويُحفظ اسم الجهاز (إنجليزي) في «الاسم بالإنجليزي».
 * الجهاز يقص الأسماء الطويلة، فلو اسم البرنامج يبدأ باسم الجهاز نعتبره نفس الاسم.
 */
export function nameFromDevice(emp: { name: string; nameEn?: string | null }, deviceName: string, pin: string): { name?: string; nameEn?: string } | null {
  const dn = String(deviceName ?? '').replace(/\s+/g, ' ').trim();
  if (!dn || /^\d+$/.test(dn) || isPlaceholder(dn, pin)) return null;
  const cur = ((emp.nameEn || '').trim() || emp.name.trim()).replace(/\s+/g, ' ');
  if (cur === dn || cur.startsWith(dn)) return null;
  if (isPlaceholder(emp.name, pin)) return { name: dn };
  if (hasArabic(emp.name) && !hasArabic(dn)) return (emp.nameEn || '').trim() === dn ? null : { nameEn: dn };
  return { name: dn };
}

export async function findEmployeeByPin(pin: string): Promise<{ id: string } | null> {
  const v = pinVariants(pin);
  if (!v.length) return null;
  const cands = await db.employee.findMany({
    where: { OR: [{ pin: { in: v } }, { code: { in: v } }] },
    select: { id: true, pin: true, code: true, notes: true },
  });
  const e = pickEmployee(pin, cands);
  return e ? { id: e.id } : null;
}

/**
 * دمج الموظفين الذين أضافهم الجهاز تلقائيًا (مثل «5») في الموظف المسجل يدويًا بنفس الرقم (مثل «005»):
 * تُنقل بصماته وملفاته للموظف الصحيح ويُحذف المكرر — فقط لو المكرر ليس عليه أي بيانات أخرى
 * (عقود، رواتب، إجازات، سلف...). يرجع الموظفين الذين استلموا بصمات لإعادة حساب حضورهم.
 */
export async function mergeAutoDuplicates(onlyEmployeeIds?: string[]): Promise<{ merged: number; skipped: string[]; touched: { id: string; from: Date | null }[] }> {
  const autos = await db.employee.findMany({
    where: { OR: [{ notes: { startsWith: AUTO_NOTE } }, { notes: { startsWith: IMPORT_NOTE } }] },
    select: { id: true, pin: true, code: true, name: true, notes: true, photoId: true, basicSalary: true },
  });
  const skipped: string[] = [];
  const touched: { id: string; from: Date | null }[] = [];
  let merged = 0;
  for (const a of autos) {
    const pin = a.pin || a.code;
    if (!pin || !/^\d+$/.test(pin)) continue;
    const v = pinVariants(pin);
    const manual = (await db.employee.findMany({
      where: { id: { not: a.id }, OR: [{ pin: { in: v } }, { code: { in: v } }] },
      select: { id: true, pin: true, code: true, name: true, notes: true, photoId: true },
    })).filter((m) => !isAutoEmployee(m.notes) && (samePin(m.pin, pin) || samePin(m.code, pin)));
    if (manual.length !== 1) continue;
    const m = manual[0];
    if (onlyEmployeeIds && !onlyEmployeeIds.includes(m.id) && !onlyEmployeeIds.includes(a.id)) continue;

    const where = { employeeId: a.id };
    const other = (await Promise.all([
      db.contract.count({ where }), db.payslip.count({ where }), db.leaveRequest.count({ where }),
      db.loan.count({ where }), db.custody.count({ where }), db.departureSettlement.count({ where }),
      db.employeeRequest.count({ where }), db.passport.count({ where }), db.iqama.count({ where }),
      db.healthCard.count({ where }), db.employeeInsurance.count({ where }), db.workInjury.count({ where }),
      db.payrollAdjustment.count({ where }), db.attendanceException.count({ where }),
      db.employee.count({ where: { managerId: a.id } }), db.user.count({ where: { employeeId: a.id } }),
    ])).reduce((s, n) => s + n, 0);
    // لو أحد أكمل بيانات المكرر (راتب) لا نحذفه تلقائيًا
    if (other > 0 || Number(a.basicSalary || 0) > 0) { skipped.push(`${a.name} (${a.code}) ↔ ${m.name} (${m.code})`); continue; }

    const first = await db.attendanceLog.findFirst({ where, orderBy: { punchTime: 'asc' }, select: { punchTime: true } });
    await db.attendanceLog.updateMany({ where, data: { employeeId: m.id } });
    await db.fileUpload.updateMany({ where, data: { employeeId: m.id } });
    await db.dailyAttendance.deleteMany({ where });
    await db.shiftAssignment.deleteMany({ where });
    const photo = a.photoId;
    await db.employee.delete({ where: { id: a.id } });
    // رقم الجهاز يُحفظ على الموظف الصحيح لتكون المطابقة مباشرة بعد ذلك
    await db.employee.update({ where: { id: m.id }, data: { ...(m.pin ? {} : { pin }), ...(!m.photoId && photo ? { photoId: photo } : {}) } });
    touched.push({ id: m.id, from: first?.punchTime || null });
    merged++;
    await logAudit({
      action: 'update', entity: 'employee', entityId: m.id,
      description: `دمج الموظف «${a.name}» (رقم الجهاز ${pin}) الذي أضافه الجهاز تلقائيًا في «${m.name}» (${m.code}) — نفس الرقم بدون الأصفار`,
    }).catch(() => {});
  }
  return { merged, skipped, touched };
}
