'use client';

// تبويب «البصمة والكارت» في صفحة الموظف — مبني من المكونات الموحدة (kit)
// الكارت وكلمة السر: تتعدل هنا وتترفع للجهاز مع «رفع للبصمة» (لو خانتها على الجهاز فاضية).
// البصمات والوجه: للعرض بس ومقفولة — بتتسجل على الجهاز نفسه.
import { useCallback, useEffect, useState } from 'react';
import { api } from '@/lib/client';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { toast } from 'sonner';
import { CreditCard, Eye, EyeOff, Fingerprint, KeyRound, ScanFace, Save, Server, Trash2 } from 'lucide-react';
import { CheckList, DangerZone, LockedBadge, MiniTable, Notice, Section, useConfirm } from '@/components/hrhub/kit';
import { deviceDeleteWarning } from '@/components/hrhub/device-users-dialog';
import type { DeleteDeviceUsersResult } from '@/lib/zk/device-users';
import type { EmployeeDeviceData } from '@/lib/zk/employee-device-data';

export function EmployeeDevicePanel({ employeeId, employeeName, canWrite }: { employeeId: string; employeeName: string; canWrite: boolean }) {
  const [devices, setDevices] = useState<{ id: string; name: string; status?: string }[]>([]);
  const [delOn, setDelOn] = useState<string[]>([]);
  const [deleting, setDeleting] = useState(false);
  const [delResult, setDelResult] = useState<string[]>([]);
  const { confirm, dialog } = useConfirm();
  const [data, setData] = useState<EmployeeDeviceData | null>(null);
  const [card, setCard] = useState('');
  const [password, setPassword] = useState('');
  const [show, setShow] = useState(false);
  const [saving, setSaving] = useState(false);

  const apply = (d: EmployeeDeviceData) => { setData(d); setCard(d.card); setPassword(d.password || ''); };
  const load = useCallback(() => {
    api<EmployeeDeviceData>(`/api/employees/${employeeId}/device-data`).then(apply).catch((e) => toast.error(e instanceof Error ? e.message : 'تعذر التحميل'));
  }, [employeeId]);
  useEffect(() => { load(); }, [load]);
  useEffect(() => {
    if (!canWrite) return;
    api<{ rows: { id: string; name: string; vendor?: string; enabled?: boolean; status?: string }[] }>('/api/devices')
      .then((r) => setDevices((r.rows || []).filter((d) => d.enabled !== false && d.vendor === 'zkteco')))
      .catch(() => setDevices([]));
  }, [canWrite]);

  const removeFromDevices = async () => {
    if (!data?.pin || !delOn.length) return;
    const chosen = devices.filter((d) => delOn.includes(d.id));
    const ok = await confirm({
      title: `مسح «${employeeName}» من ${chosen.length} جهاز بصمة؟`,
      description: deviceDeleteWarning([`${employeeName} (${data.pin})`], chosen.map((d) => d.name)),
      confirmText: 'مسح من الجهاز نهائيًا', danger: true,
    });
    if (!ok) return;
    setDeleting(true);
    const lines: string[] = [];
    for (const d of chosen) {
      try {
        const r = await api<DeleteDeviceUsersResult>(`/api/devices/${d.id}/users`, { method: 'DELETE', body: JSON.stringify({ pins: [data.pin], confirm: true }) });
        lines.push(r.deleted.length ? r.message : `«${d.name}»: الموظف مش موجود على الجهاز`);
      } catch (e) { lines.push(`«${d.name}»: ${e instanceof Error ? e.message : 'تعذر المسح'}`); }
    }
    setDelResult(lines); setDelOn([]); setDeleting(false);
    load();
  };

  const save = async () => {
    setSaving(true);
    try {
      apply(await api<EmployeeDeviceData>(`/api/employees/${employeeId}/device-data`, { method: 'PUT', body: JSON.stringify({ card, password }) }));
      toast.success('اتحفظ — هيترفع للجهاز مع «رفع للبصمة»');
    } catch (e) { toast.error(e instanceof Error ? e.message : 'تعذر الحفظ'); }
    finally { setSaving(false); }
  };

  if (!data) return <p className="py-6 text-center text-sm text-muted-foreground">جارٍ التحميل...</p>;
  const dirty = card !== data.card || (data.password !== null && password !== (data.password || ''));

  return (
    <div className="space-y-5 text-sm">
      <p className="text-xs text-muted-foreground">رقم الموظف على الجهاز: <b className="tabular text-foreground">{data.pin || '—'}</b></p>

      <Section title="الكارت وكلمة السر" icon={<KeyRound />}
        hint="بيتحفظوا في البرنامج وبيترفعوا للجهاز مع «رفع للبصمة». لو الجهاز عليه كارت أو كلمة سر للموظف ده، مش بيتغيروا (حماية لبيانات الجهاز).">
        <div className="grid gap-3 sm:grid-cols-2">
          <div className="space-y-1">
            <Label className="flex items-center gap-1.5"><CreditCard className="h-3.5 w-3.5" /> رقم الكارت</Label>
            <Input value={card} onChange={(e) => setCard(e.target.value.replace(/\D/g, ''))} inputMode="numeric" maxLength={20} disabled={!canWrite} placeholder="مفيش كارت" dir="ltr" className="tabular" />
          </div>
          <div className="space-y-1">
            <Label className="flex items-center gap-1.5"><KeyRound className="h-3.5 w-3.5" /> كلمة السر على الجهاز</Label>
            {data.password === null ? (
              <p className="flex h-9 items-center rounded-md border bg-muted/40 px-3 text-muted-foreground">{data.hasPassword ? '••••••' : 'مفيش'}</p>
            ) : (
              <div className="relative">
                <Input value={password} onChange={(e) => setPassword(e.target.value.replace(/\D/g, ''))} type={show ? 'text' : 'password'} inputMode="numeric" maxLength={8} disabled={!canWrite} placeholder="مفيش كلمة سر" dir="ltr" className="tabular pl-9" />
                <button type="button" onClick={() => setShow(!show)} className="absolute left-2 top-1/2 -translate-y-1/2 text-muted-foreground" title={show ? 'إخفاء' : 'إظهار'}>
                  {show ? <EyeOff className="h-4 w-4" /> : <Eye className="h-4 w-4" />}
                </button>
              </div>
            )}
          </div>
        </div>
        {canWrite && (
          <div className="flex justify-end">
            <Button size="sm" onClick={save} disabled={saving || !dirty}><Save className="h-4 w-4" /> {saving ? 'جارٍ الحفظ...' : 'حفظ'}</Button>
          </div>
        )}
      </Section>

      <Section title={`البصمات (${data.fingers.length})`} icon={<Fingerprint />} end={data.fingers.length ? <LockedBadge /> : undefined}>
        {data.fingers.length ? (
          <MiniTable size="sm" maxHeight="none" rows={data.fingers} rowKey={(f) => String(f.fid)} columns={[
            { header: 'الصباع', cell: (f) => f.name, className: 'font-medium' },
            { header: 'رقم', cell: (f) => f.fid, className: 'tabular text-muted-foreground' },
            { header: 'حجم القالب', cell: (f) => `${f.size} بايت`, className: 'tabular text-xs text-muted-foreground' },
            { header: 'اتسحبت من', cell: (f) => f.from || '—', className: 'text-xs' },
          ]} />
        ) : (
          <p className="text-xs text-muted-foreground">مفيش بصمات محفوظة في البرنامج للموظف ده. البصمة بتتسجل على الجهاز، وبعدها «سحب من البصمة» (أجهزة الشبكة 4370) بيحفظها هنا.</p>
        )}
      </Section>

      <Section title="الوجه" icon={<ScanFace />} end={data.face.registered ? <LockedBadge /> : undefined}>
        {data.face.registered ? (
          <MiniTable size="sm" maxHeight="none" rows={[data.face]} rowKey={() => 'face'} columns={[
            { header: 'الصورة', cell: (f) => f.photoId ? <img src={`/api/files/${f.photoId}`} alt="" className="h-12 w-12 rounded object-cover" /> : '—' },
            { header: 'الحالة', cell: () => 'مسجل على جهاز الوجه', className: 'font-medium' },
          ]} />
        ) : (
          <p className="text-xs text-muted-foreground">مفيش وجه مسجل. الوجه بيتسجل على الجهاز نفسه (كل موديل بيحفظه بطريقة مختلفة، فمش بيتنقل بين الأجهزة).</p>
        )}
      </Section>

      {!!data.onDevices.length && (
        <Section title="على أجهزة البصمة" icon={<Server />} end={<LockedBadge text="من الجهاز" />}>
          <MiniTable size="sm" maxHeight="none" rows={data.onDevices} rowKey={(d) => d.device} columns={[
            { header: 'الجهاز', cell: (d) => d.device, className: 'font-medium' },
            { header: 'الكارت', cell: (d) => d.card || '—', className: 'tabular' },
            { header: 'كلمة سر', cell: (d) => (d.hasPassword ? 'موجودة' : '—') },
            { header: 'الصلاحية', cell: (d) => (d.admin ? 'مدير الجهاز' : 'مستخدم') },
          ]} />
          {data.card && data.onDevices.some((d) => d.card && d.card !== data.card) && (
            <Notice tone="warning" className="text-xs">الكارت في البرنامج مختلف عن الكارت على الجهاز — الجهاز بيفضل على كارته، علشان «رفع للبصمة» مش بيغيّر بيانات موجودة على الجهاز.</Notice>
          )}
        </Section>
      )}

      {canWrite && !!devices.length && (
        <DangerZone title="مسح الموظف ده من أجهزة البصمة"
          description="ده بيمسحه من الجهاز نفسه بس (بصماته ووشه وكارته) — الموظف في البرنامج وحركاته مش بيتمسحوا. لحذف الموظف من البرنامج استخدم زرار الحذف في قايمة الموظفين.">
          <CheckList columns={2} value={delOn} onChange={setDelOn} items={devices.map((d) => ({
            id: d.id, label: d.name,
            end: <span className={`h-2 w-2 rounded-full ${d.status === 'online' ? 'bg-emerald-500' : 'bg-gray-300'}`} />,
          }))} />
          <Button className="bg-red-600 text-white hover:bg-red-700" disabled={deleting || !delOn.length || !data.pin} onClick={removeFromDevices}>
            <Trash2 className="h-4 w-4" /> {deleting ? 'جارٍ المسح...' : `مسح من الأجهزة المختارة (${delOn.length})`}
          </Button>
          {!!delResult.length && <Notice tone="info" className="text-xs">{delResult.map((l, i) => <p key={i}>{l}</p>)}</Notice>}
        </DangerZone>
      )}
      {dialog}
    </div>
  );
}
