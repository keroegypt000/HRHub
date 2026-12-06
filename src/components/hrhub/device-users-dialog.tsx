'use client';

// نافذة «المستخدمين على الجهاز»: كل اللي متسجلين على جهاز البصمة نفسه + المسح منه.
// المسح هنا من الجهاز بس (البرنامج وحركات الموظف القديمة مش بتتمسح) — في منطقة حمرا منفصلة وبتأكيد.
import { useCallback, useEffect, useState } from 'react';
import { api, fmtDateTime } from '@/lib/client';
import { Button } from '@/components/ui/button';
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogFooter } from '@/components/ui/dialog';
import { DataTable } from '@/components/hrhub/data-table';
import { DangerZone, Notice, useConfirm } from '@/components/hrhub/kit';
import { toast } from 'sonner';
import { RefreshCcw, ShieldAlert, Trash2 } from 'lucide-react';
import type { DeviceUser, DeviceUsersResult, DeleteDeviceUsersResult } from '@/lib/zk/device-users';

type Row = DeviceUser & { id: string };

/** نص التأكيد الموحد للمسح من الجهاز — بيستخدمه أي مكان فيه مسح من البصمة */
export function deviceDeleteWarning(names: string[], deviceNames: string[], admins = 0) {
  return (
    <>
      <p>{`الجهاز: ${deviceNames.join('، ')}`}</p>
      <p className="font-medium text-foreground">{names.slice(0, 8).join('، ')}{names.length > 8 ? ` (+${names.length - 8})` : ''}</p>
      <p className="font-semibold text-red-700">بصماتهم ووشهم وكارتهم وكلمة السر هيتمسحوا من الجهاز ومش هيرجعوا — لازم يتسجلوا تاني على الجهاز.</p>
      <p>الموظف في البرنامج وحركاته القديمة مش هيتمسحوا.</p>
      {admins > 0 && <p className="font-semibold text-red-700">تنبيه: منهم {admins} مدير للجهاز.</p>}
    </>
  );
}

export function DeviceUsersDialog({ deviceId, deviceName, open, onOpenChange, canWrite }: {
  deviceId: string; deviceName: string; open: boolean; onOpenChange: (o: boolean) => void; canWrite: boolean;
}) {
  const [data, setData] = useState<DeviceUsersResult | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');
  const [selected, setSelected] = useState<string[]>([]);
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState<DeleteDeviceUsersResult | null>(null);
  const { confirm, dialog } = useConfirm();

  const load = useCallback(async (refresh = false) => {
    setLoading(true); setError('');
    try { setData(await api<DeviceUsersResult>(`/api/devices/${deviceId}/users${refresh ? '?refresh=1' : ''}`)); }
    catch (e) { setError(e instanceof Error ? e.message : 'تعذر قراءة الجهاز'); }
    finally { setLoading(false); }
  }, [deviceId]);
  useEffect(() => { if (open) { setSelected([]); setResult(null); load(); } }, [open, load]);

  const refreshPush = async () => {
    await load(true);
    toast.info('اتطلبت القائمة من الجهاز — بتوصل خلال ثواني لو متصل');
    setTimeout(() => load(), 8000);
  };

  const rows: Row[] = (data?.users || []).map((u) => ({ ...u, id: u.pin }));
  const picked = rows.filter((r) => selected.includes(r.id));

  const remove = async () => {
    if (!picked.length) return;
    const ok = await confirm({
      title: `مسح ${picked.length} من جهاز البصمة؟`,
      description: deviceDeleteWarning(picked.map((r) => `${r.name || r.employee?.name || 'بدون اسم'} (${r.pin})`), [deviceName], picked.filter((r) => r.admin).length),
      confirmText: 'مسح من الجهاز نهائيًا', danger: true,
    });
    if (!ok) return;
    setBusy(true);
    try {
      const r = await api<DeleteDeviceUsersResult>(`/api/devices/${deviceId}/users`, { method: 'DELETE', body: JSON.stringify({ pins: picked.map((p) => p.pin), confirm: true }) });
      setResult(r); setSelected([]);
      toast.success(r.message);
      await load();
    } catch (e) { toast.error(e instanceof Error ? e.message : 'تعذر المسح'); }
    finally { setBusy(false); }
  };

  return (
    <Dialog open={open} onOpenChange={(o) => !busy && onOpenChange(o)}>
      <DialogContent dir="rtl" className="max-w-4xl">
        <DialogHeader><DialogTitle>المستخدمين على الجهاز — {deviceName}</DialogTitle></DialogHeader>
        <div className="space-y-3 text-sm">
          {data?.device.kind === 'push' && (
            <Notice tone="info" icon={<RefreshCcw />}>
              <div className="flex flex-wrap items-center gap-2">
                <span className="flex-1 text-xs">الجهاز ده بيبعت قايمته للبرنامج. {data.listedAt ? `آخر قائمة وصلت: ${fmtDateTime(data.listedAt)}` : 'لسه موصلتش قائمة من الجهاز.'}</span>
                <Button size="sm" variant="outline" className="h-7" disabled={loading} onClick={refreshPush}><RefreshCcw className={`h-3.5 w-3.5 ${loading ? 'animate-spin' : ''}`} /> تحديث القائمة من الجهاز</Button>
              </div>
            </Notice>
          )}
          {error && <Notice tone="error">{error}</Notice>}
          <DataTable<Row>
            rows={rows} loading={loading} details={false} maxBodyHeight="45vh"
            emptyText={loading ? 'جارٍ قراءة الجهاز...' : 'مفيش مستخدمين على الجهاز'}
            selection={canWrite ? { selected, onChange: setSelected } : undefined}
            filters={{ date: false, employee: false, department: false }}
            columns={[
              { key: 'pin', header: 'الرقم على الجهاز', render: (r) => <span className="tabular font-medium">{r.pin}</span> },
              { key: 'name', header: 'الاسم على الجهاز', render: (r) => r.name || <span className="text-muted-foreground">—</span> },
              { key: 'employee', header: 'في البرنامج', render: (r) => r.employee ? <span>{r.employee.name} <span className="tabular text-xs text-muted-foreground">({r.employee.code})</span></span> : <span className="text-xs text-amber-700">مش في البرنامج</span> },
              { key: 'card', header: 'الكارت', render: (r) => <span className="tabular">{r.card || '—'}</span>, hideOnMobile: true },
              { key: 'pwd', header: 'كلمة سر', render: (r) => (r.hasPassword ? 'موجودة' : '—'), hideOnMobile: true },
              { key: 'fingers', header: 'البصمات', render: (r) => (r.fingers === null ? '—' : <span className="tabular">{r.fingers}</span>) },
              { key: 'admin', header: 'الصلاحية', render: (r) => (r.admin ? <span className="inline-flex items-center gap-1 text-red-700"><ShieldAlert className="h-3.5 w-3.5" /> مدير الجهاز</span> : 'مستخدم') },
            ]}
          />
          {result && (
            <Notice tone={result.failed.length ? 'warning' : 'success'}>
              <p className="font-medium">{result.message}</p>
              {!!result.notOnDevice.length && <p className="text-xs">مش موجودين على الجهاز: {result.notOnDevice.join('، ')}</p>}
            </Notice>
          )}
          {canWrite && (
            <DangerZone title="مسح من جهاز البصمة نفسه"
              description="اختار من الجدول اللي فوق بالمربعات. ده بيمسح الموظف وبصماته وكارته من الجهاز بس — مش من البرنامج. لمسح موظف من البرنامج استخدم زرار الحذف في صفحة الموظفين.">
              <Button className="bg-red-600 text-white hover:bg-red-700" disabled={busy || !picked.length} onClick={remove}>
                <Trash2 className="h-4 w-4" /> {busy ? 'جارٍ المسح...' : `مسح المختارين من الجهاز (${picked.length})`}
              </Button>
            </DangerZone>
          )}
        </div>
        <DialogFooter><Button variant="ghost" disabled={busy} onClick={() => onOpenChange(false)}>إغلاق</Button></DialogFooter>
        {dialog}
      </DialogContent>
    </Dialog>
  );
}
