'use client';

// اختيار موظف أو أكثر بمربعات + بحث + «كل الموظفين» — مكون موحد لأي شاشة تحتاج تختار موظفين
import { useMemo, useState } from 'react';
import { Checkbox } from '@/components/ui/checkbox';
import { Input } from '@/components/ui/input';
import { Button } from '@/components/ui/button';
import { Search } from 'lucide-react';
import type { PickerEmployee } from '@/components/hrhub/employee-picker';

export function EmployeeMultiPicker({ employees, value, onChange, all, onAllChange, maxHeight = '14rem' }: {
  employees: PickerEmployee[];
  /** المختارين (لما «كل الموظفين» مش متعلم) */
  value: string[];
  onChange: (ids: string[]) => void;
  /** «كل الموظفين» — لو مش ممرر، الخيار مش بيظهر */
  all?: boolean;
  onAllChange?: (all: boolean) => void;
  maxHeight?: string;
}) {
  const [q, setQ] = useState('');
  const sel = useMemo(() => new Set(value), [value]);
  const shown = useMemo(() => {
    const t = q.trim().toLowerCase();
    return t ? employees.filter((e) => e.name.toLowerCase().includes(t) || e.code.toLowerCase().includes(t)) : employees;
  }, [employees, q]);
  const locked = !!all;

  return (
    <div className="space-y-2 rounded-md border p-2">
      {onAllChange && (
        <label className="flex cursor-pointer items-center gap-2 border-b pb-2 font-medium">
          <Checkbox checked={!!all} onCheckedChange={(v) => onAllChange(v === true)} /> كل الموظفين
        </label>
      )}
      <div className={locked ? 'pointer-events-none opacity-50' : ''}>
        <div className="flex items-center gap-2">
          <div className="relative flex-1">
            <Search className="absolute right-2 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground" />
            <Input value={q} onChange={(e) => setQ(e.target.value)} placeholder="بحث بالاسم أو الرقم..." className="h-8 pr-8" />
          </div>
          <Button type="button" variant="ghost" size="sm" className="h-8" onClick={() => onChange([...new Set([...value, ...shown.map((e) => e.id)])])}>تحديد الظاهر</Button>
          <Button type="button" variant="ghost" size="sm" className="h-8" onClick={() => onChange([])}>إلغاء</Button>
        </div>
        <div className="mt-2 space-y-0.5 overflow-y-auto" style={{ maxHeight }}>
          {shown.map((e) => (
            <label key={e.id} className={`flex cursor-pointer items-center gap-2 rounded px-1.5 py-1 hover:bg-muted/50 ${sel.has(e.id) ? 'bg-primary/5' : ''}`}>
              <Checkbox checked={sel.has(e.id)} onCheckedChange={(v) => onChange(v === true ? [...value, e.id] : value.filter((x) => x !== e.id))} />
              <span className="flex-1 truncate">{e.name}</span>
              <span className="tabular text-xs text-muted-foreground">{e.code}</span>
            </label>
          ))}
          {!shown.length && <p className="py-3 text-center text-xs text-muted-foreground">لا يوجد موظفون</p>}
        </div>
        <p className="mt-1 text-xs text-muted-foreground">تم اختيار {value.length} من {employees.length}</p>
      </div>
    </div>
  );
}
