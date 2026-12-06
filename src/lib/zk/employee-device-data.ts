// بيانات الموظف على أجهزة البصمة (لصفحة الموظف): الكارت وكلمة السر (قابلة للتعديل في البرنامج)،
// والبصمات والوجه (للعرض بس — مقفولة: بتتسجل على الجهاز نفسه ومينفعش تتعدل من البرنامج).

/** أسماء الصوابع حسب ترقيم ZKTeco (0-9) */
export const FINGER_NAMES = [
  'خنصر اليد اليسرى', 'بنصر اليد اليسرى', 'وسطى اليد اليسرى', 'سبابة اليد اليسرى', 'إبهام اليد اليسرى',
  'إبهام اليد اليمنى', 'سبابة اليد اليمنى', 'وسطى اليد اليمنى', 'بنصر اليد اليمنى', 'خنصر اليد اليمنى',
] as const;
export const fingerName = (fid: number) => FINGER_NAMES[fid] ?? `صباع ${fid}`;

export interface DeviceUserRow { device: string; card: string; hasPassword: boolean; admin: boolean }
export interface EmployeeDeviceData {
  pin: string;
  card: string;
  password: string | null; // null = المستخدم معندوش صلاحية يشوفها
  hasPassword: boolean;
  fingers: { fid: number; name: string; size: number; from: string }[];
  face: { registered: boolean; photoId: string | null };
  onDevices: DeviceUserRow[];
  updatedAt: string | null;
}

type Rec = Record<string, string>;

/** سجل مستخدم جهاز ADMS/SpeedFace → صف عرض */
export function deviceUserRow(device: string, r: Rec): DeviceUserRow {
  const card = (r.cardno || r.card || '').replace(/^\[|\]$/g, '').trim();
  return {
    device,
    card: card && card !== '0' ? card : '',
    hasPassword: !!(r.password || r.passwd),
    admin: Number(r.privilege || r.pri || 0) >= 14,
  };
}

/** دمج المحفوظ في البرنامج مع اللي على الأجهزة: البرنامج الأول، ولو فاضي ناخد من الجهاز */
export function mergeDeviceData(input: {
  pin: string;
  bio: { card?: string; password?: string; fingers?: { fid: number; tmpl: string }[]; from?: string; updatedAt?: string } | null;
  devices: { name: string; rec: Rec | null }[];
  photo: { id: string; fileName: string } | null;
  showPassword: boolean;
}): EmployeeDeviceData {
  const onDevices = input.devices.filter((d) => d.rec).map((d) => deviceUserRow(d.name, d.rec as Rec));
  const devicePassword = input.devices.map((d) => d.rec?.password || d.rec?.passwd || '').find(Boolean) || '';
  const password = input.bio?.password || devicePassword;
  const fingers = (input.bio?.fingers || [])
    .map((f) => ({ fid: f.fid, name: fingerName(f.fid), size: Math.floor((f.tmpl?.length || 0) * 3 / 4), from: input.bio?.from || '' }))
    .sort((a, b) => a.fid - b.fid);
  const face = !!input.photo && input.photo.fileName.startsWith('device-');
  return {
    pin: input.pin,
    card: input.bio?.card || onDevices.find((d) => d.card)?.card || '',
    password: input.showPassword ? password : null,
    hasPassword: !!password,
    fingers,
    face: { registered: face, photoId: face ? input.photo!.id : null },
    onDevices,
    updatedAt: input.bio?.updatedAt || null,
  };
}
