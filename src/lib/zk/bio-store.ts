// بيانات الدخول اللي اتسحبت من أجهزة البصمة لكل رقم موظف (بدون الأصفار): الكارت، كلمة السر، قوالب البصمة.
// بتتحفظ علشان تترفع على جهاز تاني. الوجه مش بيتنقل: كل موديل بيسجله بطريقة مختلفة.
import { db } from '@/lib/db';
import { devicePin } from '@/lib/pin-match';

export interface StoredFinger { fid: number; valid: number; tmpl: string }
export interface BioRecord {
  card?: string; password?: string;
  fingers?: StoredFinger[];
  /** نسخة خوارزمية البصمة على الجهاز اللي اتسحبت منه (~ZKFPVersion) */
  fpVersion?: string;
  from?: string; updatedAt?: string;
}

/** البيانات اللي ينفع تتنقل بين الأجهزة */
export interface SyncFields { name: boolean; card: boolean; password: boolean; finger: boolean }
export const DEFAULT_FIELDS: SyncFields = { name: true, card: false, password: false, finger: false };
export function parseFields(v: unknown): SyncFields {
  const o = (v && typeof v === 'object' ? v : {}) as Partial<Record<keyof SyncFields, unknown>>;
  return {
    name: o.name === undefined ? true : !!o.name,
    card: !!o.card, password: !!o.password, finger: !!o.finger,
  };
}

const key = (pin: string) => `bio:${devicePin(pin)}`;

export async function getBio(pin: string): Promise<BioRecord | null> {
  const row = await db.setting.findUnique({ where: { key: key(pin) } }).catch(() => null);
  try { return row?.value ? JSON.parse(row.value) : null; } catch { return null; }
}

/** دمج بيانات جديدة (القيم الفاضية مش بتمسح القديمة) */
export async function saveBio(pin: string, patch: BioRecord): Promise<void> {
  const cur = (await getBio(pin)) || {};
  const next: BioRecord = { ...cur, updatedAt: new Date().toISOString() };
  if (patch.card) next.card = patch.card;
  if (patch.password) next.password = patch.password;
  if (patch.fingers?.length) { next.fingers = patch.fingers; next.fpVersion = patch.fpVersion; }
  if (patch.from) next.from = patch.from;
  const value = JSON.stringify(next);
  await db.setting.upsert({ where: { key: key(pin) }, update: { value }, create: { key: key(pin), value } });
}

/** تعديل الكارت/كلمة السر يدويًا من صفحة الموظف (القيمة الفاضية تمسحها من البرنامج بس — مش من الجهاز) */
export async function setCredentials(pin: string, v: { card?: string; password?: string }): Promise<BioRecord> {
  const cur = (await getBio(pin)) || {};
  const next: BioRecord = { ...cur, updatedAt: new Date().toISOString() };
  if (v.card !== undefined) { if (v.card) next.card = v.card; else delete next.card; }
  if (v.password !== undefined) { if (v.password) next.password = v.password; else delete next.password; }
  const value = JSON.stringify(next);
  await db.setting.upsert({ where: { key: key(pin) }, update: { value }, create: { key: key(pin), value } });
  return next;
}
