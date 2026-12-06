'use client';

// مزامنة الموظفين مع أجهزة البصمة من صفحة الموظفين: سحب من البصمة / رفع للبصمة / مزامنة (الاتنين)
// لكل الموظفين أو لموظف أو أكثر (مربعات اختيار). البصمة والوجه والكارت على الجهاز لا تُمسح أبدًا:
// الرفع يضيف الجديد ويعدّل الاسم فقط، والسحب يقرأ من الجهاز بدون ما يغيّر فيه حاجة.
import { useEffect, useState } from 'react';
import { api } from '@/lib/client';
import { Button } from '@/components/ui/button';
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogFooter } from '@/components/ui/dialog';
import type { PickerEmployee } from '@/components/hrhub/employee-picker';
import { EmployeeMultiPicker } from '@/components/hrhub/employee-multi-picker';
import { CheckList, ToggleList, useConfirm } from '@/components/hrhub/kit';
import { Download, Upload, RefreshCcw, ShieldCheck } from 'lucide-react';

type Fields = { name: boolean; card: boolean; password: boolean; finger: boolean };

interface DeviceRow { id: string; name: string; vendor?: string; mode?: string; enabled?: boolean; status?: string; kind?: string }
interface Line { device: string; ok: boolean; text: string }
type Op = 'pull' | 'upload' | 'sync';

export function DeviceSyncDialog({ open, onOpenChange, employeeIds }: {
  open: boolean; onOpenChange: (o: boolean) => void;
  /** الموظفين المختارين من الجدول (فاضي = كل الموظفين) — يقدر يعدّل الاختيار جوه الشاشة */
  employeeIds?: string[];
}) {
  const [devices, setDevices] = useState<DeviceRow[]>([]);
  const [chosen, setChosen] = useState<string[]>([]);
  const [employees, setEmployees] = useState<PickerEmployee[]>([]);
  const [all, setAll] = useState(true);
  const [picked1, setPicked1] = useState<string[]>([]);
  const [busy, setBusy] = useState<Op | null>(null);
  const [lines, setLines] = useState<Line[]>([]);
  const [fields, setFields] = useState<Fields>({ name: true, card: true, password: true, finger: true });
  const { confirm, dialog } = useConfirm();

  useEffect(() => {
    if (!open) return;
    setLines([]);
    setAll(!employeeIds?.length);
    setPicked1(employeeIds || []);
    api<{ rows: DeviceRow[] }>('/api/devices').then((r) => {
      const list = (r.rows || []).filter((d) => d.enabled !== false && (d.vendor === 'zkteco' || d.vendor === 'actatek'));
      setDevices(list);
      setChosen(list.map((d) => d.id));
    }).catch(() => setDevices([]));
    api<{ rows: PickerEmployee[] }>('/api/employees').then((r) => setEmployees((r.rows || []).map((e) => ({ id: e.id, name: e.name, code: e.code })))).catch(() => {});
  }, [open, employeeIds]);

  const ids = all ? undefined : picked1;
  const target = all ? 'كل الموظفين' : picked1.length === 1
    ? (() => { const e = employees.find((x) => x.id === picked1[0]); return e ? `${e.name} (${e.code})` : 'موظف واحد'; })()
    : `${picked1.length} موظف`;
  // البصمة بتتنقل بين أجهزة الشبكة (ZKTeco 4370) بس — اتجربت على cave1
  const picked = devices.filter((d) => chosen.includes(d.id));
  const fingerOk = picked.length > 0 && picked.every((d) => d.vendor === 'zkteco' && d.mode === 'local');
  const sent: Fields = { ...fields, finger: fields.finger && fingerOk };
  const post = <T,>(path: string) => api<T>(path, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ ...(ids ? { employeeIds: ids } : {}), fields: sent }) });

  const pullOne = async (d: DeviceRow): Promise<Line> => {
    try {
      const imp = await post<{ message: string }>(`/api/devices/${d.id}/import-users`);
      let punches = '';
      try { punches = (await api<{ message: string }>(`/api/devices/${d.id}/pull`, { method: 'POST' })).message; }
      catch (e) { punches = `البصمات: ${e instanceof Error ? e.message : 'تعذر'}`; }
      return { device: d.name, ok: true, text: `${imp.message}${punches ? ` — ${punches}` : ''}` };
    } catch (e) { return { device: d.name, ok: false, text: e instanceof Error ? e.message : 'تعذر السحب' }; }
  };
  const uploadOne = async (d: DeviceRow): Promise<Line> => {
    if (d.vendor === 'actatek') return { device: d.name, ok: false, text: 'الرفع غير متاح لأجهزة ACTAtek' };
    try { return { device: d.name, ok: true, text: (await post<{ message: string }>(`/api/devices/${d.id}/upload-users`)).message }; }
    catch (e) { return { device: d.name, ok: false, text: e instanceof Error ? e.message : 'تعذر الرفع' }; }
  };

  const run = async (op: Op) => {
    if (!chosen.length || (!all && !picked1.length)) return;
    if (op !== 'pull' && !(await confirm({
      title: `${op === 'sync' ? 'مزامنة' : 'رفع'} ${target} على ${chosen.length} جهاز؟`,
      description: 'البصمة والوجه والكارت على الجهاز مش هيتمسحوا — بيتضاف الموظف الجديد ويتعدل الاسم بس.',
      confirmText: op === 'sync' ? 'مزامنة' : 'رفع',
    }))) return;
    setBusy(op); setLines([]);
    const out: Line[] = [];
    for (const d of devices.filter((x) => chosen.includes(x.id))) {
      // المزامنة: نسحب الأول (أسماء الجهاز تنزل) وبعدين نرفع (الجديد يطلع على الجهاز)
      if (op === 'pull' || op === 'sync') { const l = await pullOne(d); out.push({ ...l, text: `سحب: ${l.text}` }); }
      if (op === 'upload' || op === 'sync') { const l = await uploadOne(d); out.push({ ...l, text: `رفع: ${l.text}` }); }
      setLines([...out]);
    }
    setBusy(null);
    window.dispatchEvent(new Event('hrhub:refresh'));
  };

  return (
    <Dialog open={open} onOpenChange={(o) => !busy && onOpenChange(o)}>
      <DialogContent dir="rtl" className="max-w-xl">
        <DialogHeader><DialogTitle>مزامنة مع أجهزة البصمة</DialogTitle></DialogHeader>
        <div className="space-y-4 text-sm">
          <div className="space-y-1.5">
            <p className="font-medium">الموظفين</p>
            <EmployeeMultiPicker employees={employees} value={picked1} onChange={setPicked1} all={all} onAllChange={setAll} maxHeight="10rem" />
          </div>
          <div className="space-y-1.5">
            <p className="font-medium">الأجهزة</p>
            {!devices.length && <p className="text-xs text-muted-foreground">لا توجد أجهزة بصمة مفعلة — أضف الجهاز من صفحة «أجهزة البصمة».</p>}
            <CheckList columns={2} value={chosen} onChange={setChosen} items={devices.map((d) => ({
              id: d.id, label: d.name,
              end: <span className={`h-2 w-2 rounded-full ${d.status === 'online' ? 'bg-emerald-500' : 'bg-gray-300'}`} />,
            }))} />
          </div>
          <div className="space-y-1.5">
            <p className="font-medium">البيانات اللي تتنقل</p>
            <ToggleList disabled={!!busy} onChange={(k, v) => setFields({ ...fields, [k]: v })} items={[
              { key: 'id', label: 'رقم الموظف (ID)', checked: true, locked: true, hint: 'دايمًا — بيه بنعرف الموظف' },
              { key: 'name', label: 'الاسم', checked: fields.name },
              { key: 'card', label: 'الكارت', checked: fields.card },
              { key: 'password', label: 'كلمة السر', checked: fields.password },
              { key: 'finger', label: 'بصمة الصباع', checked: fields.finger && fingerOk, locked: !fingerOk, hint: fingerOk ? '' : 'متاحة بين أجهزة الشبكة (4370) بس' },
              { key: 'face', label: 'الوجه', checked: false, locked: true, hint: 'لازم يتسجل على كل جهاز — كل موديل بيحفظه بطريقة مختلفة' },
            ]} />
          </div>
          <div className="grid gap-2 sm:grid-cols-3">
            <Button variant="outline" disabled={!!busy || !chosen.length || (!all && !picked1.length)} onClick={() => run('pull')} className="text-emerald-700">
              <Download className={`h-4 w-4 ${busy === 'pull' ? 'animate-pulse' : ''}`} /> سحب من البصمة
            </Button>
            <Button variant="outline" disabled={!!busy || !chosen.length || (!all && !picked1.length)} onClick={() => run('upload')} className="text-indigo-700">
              <Upload className={`h-4 w-4 ${busy === 'upload' ? 'animate-pulse' : ''}`} /> رفع للبصمة
            </Button>
            <Button disabled={!!busy || !chosen.length || (!all && !picked1.length)} onClick={() => run('sync')} className="bg-emerald-600 hover:bg-emerald-700">
              <RefreshCcw className={`h-4 w-4 ${busy === 'sync' ? 'animate-spin' : ''}`} /> مزامنة (الاتنين)
            </Button>
          </div>
          <ul className="space-y-1 text-xs text-muted-foreground">
            <li>• <b>سحب من البصمة:</b> يربط الموظف برقمه على الجهاز (5 = 005)، يجيب حركاته، ويحفظ في البرنامج البيانات اللي مختارها.</li>
            <li>• <b>رفع للبصمة:</b> يضيف الموظف لو مش على الجهاز، ويكتب البيانات المحفوظة اللي مختارها.</li>
            <li className="flex items-start gap-1 text-emerald-800"><ShieldCheck className="mt-0.5 h-3.5 w-3.5 shrink-0" /> إضافة بس: البصمة أو الكارت أو كلمة السر الموجودين على الجهاز عمرهم ما بيتمسحوا أو يتغيروا — البصمة بتتكتب لو الصباع ده مش متسجل، والكارت وكلمة السر لو فاضيين.</li>
          </ul>
          {!!lines.length && (
            <div className="space-y-1.5 rounded-lg border p-2">
              {lines.map((l, i) => (
                <p key={i} className={l.ok ? 'text-emerald-900' : 'text-red-700'}><b>{l.device}:</b> {l.text}</p>
              ))}
            </div>
          )}
        </div>
        <DialogFooter><Button variant="ghost" disabled={!!busy} onClick={() => onOpenChange(false)}>إغلاق</Button></DialogFooter>
        {dialog}
      </DialogContent>
    </Dialog>
  );
}
