// SQL Server: تنفيذ «الحذف المتتالي» و «SetNull» داخل البرنامج.
// SQL Server يرفض مسارات الحذف المتعددة والعلاقات الذاتية، فقيود الجداول هناك NoAction
// والسلوك الأصلي مكتوب في الـ schema كتعليق «/// hrhub:onDelete=Cascade|SetNull» (scripts/mssql-schema.mjs).
// قبل أي delete / deleteMany: نحذف الأبناء (Cascade) أو نفرّغ المفتاح (SetNull) — نفس نتيجة SQLite/PostgreSQL.
import { Prisma, type PrismaClient } from '@prisma/client';

export type RelationRule = { child: string; fks: string[]; refs: string[]; action: 'Cascade' | 'SetNull' };

type Field = { name: string; type: string; documentation?: string; relationFromFields?: readonly string[]; relationToFields?: readonly string[] };
type Model = { name: string; fields: readonly Field[] };

/** قواعد الحذف لكل جدول أب، مستخرجة من تعليقات الـ schema */
export function relationRules(models: readonly Model[]): Map<string, RelationRule[]> {
  const map = new Map<string, RelationRule[]>();
  for (const m of models) {
    for (const f of m.fields) {
      const action = /hrhub:onDelete=(Cascade|SetNull)/.exec(f.documentation || '')?.[1] as RelationRule['action'] | undefined;
      if (!action || !f.relationFromFields?.length) continue;
      const list = map.get(f.type) || [];
      list.push({ child: m.name, fks: [...f.relationFromFields], refs: [...(f.relationToFields || [])], action });
      map.set(f.type, list);
    }
  }
  return map;
}

const delegate = (model: string) => model.charAt(0).toLowerCase() + model.slice(1);
const CHUNK = 500; // حد SQL Server: 2100 معامل في الاستعلام الواحد

type Row = Record<string, unknown>;
type AnyDelegate = {
  findMany(a: unknown): Promise<Row[]>;
  findUnique(a: unknown): Promise<Row | null>;
  deleteMany(a: unknown): Promise<unknown>;
  updateMany(a: unknown): Promise<unknown>;
};

export function withRelationEmulation(base: PrismaClient): PrismaClient {
  const rules = relationRules(Prisma.dmmf.datamodel.models as unknown as Model[]);
  const d = (model: string) => (base as unknown as Record<string, AnyDelegate>)[delegate(model)];

  /** تطبيق القواعد على صفوف أب محددة (قبل حذفها) */
  async function apply(model: string, parents: Row[], depth: number): Promise<void> {
    const list = rules.get(model);
    if (!list || !parents.length) return;
    if (depth > 12) throw new Error(`relation cascade too deep at ${model}`);
    for (const r of list) {
      for (let i = 0; i < parents.length; i += CHUNK) {
        const part = parents.slice(i, i + CHUNK);
        const where = r.fks.length === 1
          ? { [r.fks[0]]: { in: [...new Set(part.map((p) => p[r.refs[0]]).filter((v) => v != null))] } }
          : { OR: part.map((p) => Object.fromEntries(r.fks.map((fk, k) => [fk, p[r.refs[k]]]))) };
        if (r.action === 'SetNull') {
          await d(r.child).updateMany({ where, data: Object.fromEntries(r.fks.map((fk) => [fk, null])) });
        } else {
          await removeWhere(r.child, where, depth + 1);
        }
      }
    }
  }

  /** حذف كل صفوف جدول تطابق شرطًا مع أبنائها */
  async function removeWhere(model: string, where: unknown, depth: number): Promise<void> {
    if (rules.has(model)) {
      const rows = await d(model).findMany({ where, select: selectFor(model) });
      await apply(model, rows, depth);
    }
    await d(model).deleteMany({ where });
  }

  function selectFor(model: string): Record<string, true> {
    const sel: Record<string, true> = {};
    for (const r of rules.get(model) || []) for (const f of r.refs) sel[f] = true;
    return sel;
  }

  return base.$extends({
    query: {
      $allModels: {
        async delete({ model, args, query }) {
          if (rules.has(model)) {
            const row = await d(model).findUnique({ where: (args as { where: unknown }).where, select: selectFor(model) });
            if (row) await apply(model, [row], 0);
          }
          return query(args);
        },
        async deleteMany({ model, args, query }) {
          if (rules.has(model)) {
            const rows = await d(model).findMany({ where: (args as { where?: unknown } | undefined)?.where ?? {}, select: selectFor(model) });
            await apply(model, rows, 0);
          }
          return query(args);
        },
      },
    },
  }) as unknown as PrismaClient;
}
