// بروتوكول ZKTeco PUSH (ADMS): ردّ الـ handshake القياسي + الطوابع (Stamps) + طابور الأوامر
// الجهاز يرفع السجلات الأحدث من الطابع الذي نرسله له — None = ارفع كل ما عندك
import { db } from '@/lib/db';

const TABLES = ['ATTLOG', 'OPERLOG', 'ATTPHOTO'] as const;
type Table = (typeof TABLES)[number];
const stampKey = (sn: string, t: Table) => `adms:stamp:${t}:${sn}`;
const cmdKey = (sn: string) => `devicecmd:${sn}`;

export async function getStamp(sn: string, table: Table): Promise<string> {
  const row = await db.setting.findUnique({ where: { key: stampKey(sn, table) } });
  return row?.value || 'None';
}

/** يحفظ آخر طابع وصلنا من الجهاز (حتى لا يعيد رفع كل شيء بعد إعادة التشغيل) */
export async function saveStamp(sn: string, table: string, stamp: string | null) {
  if (!stamp || !/^\d+$/.test(stamp) || !(TABLES as readonly string[]).includes(table)) return;
  const key = stampKey(sn, table as Table);
  const cur = await db.setting.findUnique({ where: { key } });
  if (cur?.value && cur.value !== 'None' && Number(cur.value) >= Number(stamp)) return;
  await db.setting.upsert({ where: { key }, update: { value: stamp }, create: { key, value: stamp } });
}

/** تصفير الطوابع: الجهاز يعيد رفع كل السجلات والصور من البداية */
export async function resetStamps(sn: string) {
  await db.setting.deleteMany({ where: { key: { in: TABLES.map((t) => stampKey(sn, t)) } } });
}

/** ردّ الـ handshake القياسي (GET /iclock/cdata?options=all) */
export async function handshakeText(sn: string): Promise<string> {
  const [att, op, photo] = await Promise.all([getStamp(sn, 'ATTLOG'), getStamp(sn, 'OPERLOG'), getStamp(sn, 'ATTPHOTO')]);
  return [
    `GET OPTION FROM: ${sn}`,
    `ATTLOGStamp=${att}`,
    `OPERLOGStamp=${op === 'None' ? '9999' : op}`,
    `ATTPHOTOStamp=${photo}`,
    'ErrorDelay=30',
    'Delay=10',
    'TransTimes=00:00;14:05',
    'TransInterval=1',
    'TransFlag=TransData AttLog OpLog AttPhoto EnrollUser ChgUser EnrollFP ChgFP UserPic',
    'TimeZone=3',
    'Realtime=1',
    'Encrypt=None',
  ].join('\n');
}

/** إضافة أوامر للجهاز — تُسلَّم في أول getrequest */
export async function queueCommands(sn: string, commands: string[]) {
  const row = await db.setting.findUnique({ where: { key: cmdKey(sn) } });
  let list: string[] = [];
  try { list = row?.value ? (row.value.startsWith('[') ? JSON.parse(row.value) : [row.value]) : []; } catch { list = []; }
  // نفس الأمر المكرر (مثل «ارفع كل السجلات») لا يُضاف مرتين
  for (const c of commands) if (!list.includes(c)) list.push(c);
  const value = JSON.stringify(list.slice(-QUEUE_MAX));
  await db.setting.upsert({ where: { key: cmdKey(sn) }, update: { value }, create: { key: cmdKey(sn), value } });
}

/** حد الطابور (رفع موظفين كثيرين = أمر لكل موظف) وعدد الأوامر في كل رد على الجهاز */
const QUEUE_MAX = 5000;
const PER_REQUEST = 20;

/** أخذ دفعة من الأوامر المعلقة بصيغة C:<id>:<cmd> — الباقي يُسلَّم في الطلبات التالية */
export async function takeCommands(sn: string): Promise<string[]> {
  const row = await db.setting.findUnique({ where: { key: cmdKey(sn) } });
  if (!row?.value) return [];
  let list: string[];
  try { list = row.value.startsWith('[') ? JSON.parse(row.value) : [row.value]; } catch { list = [row.value]; }
  list = list.filter(Boolean);
  const now = list.slice(0, PER_REQUEST);
  const rest = list.slice(PER_REQUEST);
  if (rest.length) await db.setting.update({ where: { key: cmdKey(sn) }, data: { value: JSON.stringify(rest) } }).catch(() => {});
  else await db.setting.delete({ where: { key: cmdKey(sn) } }).catch(() => {});
  const base = Date.now() % 100000;
  return now.map((c, i) => (c.startsWith('C:') ? c : `C:${base + i}:${c}`));
}

/** أوامر «ارفع كل السجلات والصور والمستخدمين» */
export function fetchAllCommands(): string[] {
  const end = new Date(Date.now() + 3 * 3600_000 + 86400_000).toISOString().slice(0, 10);
  return [
    'CHECK',
    `DATA QUERY ATTLOG StartTime=2000-01-01 00:00:00\tEndTime=${end} 23:59:59`,
    `DATA QUERY ATTPHOTO StartTime=2000-01-01 00:00:00\tEndTime=${end} 23:59:59`,
    'DATA QUERY USERINFO',
  ];
}

// ===== مستخدمو الجهاز (الرقم والاسم) كما يرسلهم في USERINFO / OPERLOG =====
const usersKey = (sn: string) => `adms:users:${sn}`;

export async function getDeviceUsers(sn: string): Promise<Record<string, string>> {
  const row = await db.setting.findUnique({ where: { key: usersKey(sn) } });
  try { return row?.value ? JSON.parse(row.value) : {}; } catch { return {}; }
}

/** حفظ أسماء مستخدمي الجهاز + تحديث أسماء الموظفين المستوردين باسم مؤقت «موظف <رقم>» */
export async function saveDeviceUsers(sn: string, users: { pin: string; name: string }[]): Promise<number> {
  const valid = users.filter((u) => u.pin && u.name);
  if (!valid.length) return 0;
  const map = await getDeviceUsers(sn);
  for (const u of valid) map[u.pin] = u.name;
  const value = JSON.stringify(map);
  await db.setting.upsert({ where: { key: usersKey(sn) }, update: { value }, create: { key: usersKey(sn), value } });
  let renamed = 0;
  // بعد ضغط «سحب من البصمة»: رد الجهاز يتطبق كامل (ربط بالرقم بدون أصفار + الأسماء المعدلة + الموظفين الجدد)
  const dp = await import('@/lib/device-pull');
  const req = await dp.importRequestedRecently(sn);
  if (req) {
    try {
      const { samePin: same } = await import('@/lib/pin-match');
      const dev = await db.device.findFirst({ where: { sn }, select: { name: true } });
      const list = req.pins ? valid.filter((u) => req.pins!.some((p) => same(p, u.pin) || p === u.pin)) : valid;
      const r = await dp.applyDeviceUsers(dev?.name || sn, list, true);
      if (r.toLink.length) {
        const { linkPunchesToEmployees } = await import('@/lib/link-punches');
        await linkPunchesToEmployees(r.toLink);
      }
      if (r.created || r.renamedList.length) {
        const { logAudit } = await import('@/lib/audit');
        await logAudit({
          action: 'sync', entity: 'device', entityId: sn,
          description: `سحب من البصمة ${dev?.name || sn}: ${r.created} موظف جديد، ${r.renamedList.length} اسم اتعدل`
            + (r.renamedList.length ? ` — ${r.renamedList.slice(0, 20).map((x) => `${x.code}: ${x.from || '—'} ← ${x.to}`).join('، ')}` : ''),
        }).catch(() => {});
      }
      return r.renamedList.length;
    } catch (e) { console.warn('[device users]', e); }
  }
  const { pinVariants, samePin } = await import('@/lib/pin-match');
  for (const u of valid) {
    // «5» على الجهاز = «005» في البرنامج — نستبدل الاسم المؤقت «موظف 5» / «موظف 005» فقط
    const v = pinVariants(u.pin);
    const cands = await db.employee.findMany({ where: { OR: [{ pin: { in: v } }, { code: { in: v } }], name: { startsWith: 'موظف ' } }, select: { id: true, name: true } });
    for (const c of cands) {
      const m = /^موظف\s+(\S+)$/.exec(c.name.trim());
      if (!m || !samePin(m[1], u.pin)) continue;
      await db.employee.update({ where: { id: c.id }, data: { name: u.name } });
      renamed++;
    }
  }
  return renamed;
}
