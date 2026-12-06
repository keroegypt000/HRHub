'use client';

// مكونات موحدة لكل شاشات البرنامج — استخدمها بدل ما تبني شكل جديد:
//   useConfirm  → تأكيد قبل أي إجراء (بدل window.confirm)
//   StatTiles   → مربعات أرقام (نتيجة سحب، رفع، استيراد...)
//   MiniTable   → جدول صغير داخل نافذة (قائمة نتائج)
//   CheckList   → قائمة اختيار بمربعات (أجهزة، موظفين، أي عناصر)
//   ToggleList  → قائمة مفاتيح تشغيل/إيقاف (البيانات اللي تتنقل، إعدادات)
//   ResultDialog→ نافذة نتيجة عملية (عنوان + محتوى + زر «تم»)
//   Notice      → مربع رسالة ملون (نجاح / تنبيه / خطأ / معلومة)
//   Section     → قسم بعنوان وأيقونة وشرح
//   LockedBadge → شارة «مقفول» للبيانات اللي مينفعش تتعدل
//   DangerZone  → منطقة حمرا منفصلة لعمليات المسح اللي مينفعش ترجع
import { useCallback, useRef, useState } from 'react';
import { Checkbox } from '@/components/ui/checkbox';
import { Switch } from '@/components/ui/switch';
import {
  AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent,
  AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle,
} from '@/components/ui/alert-dialog';
import { Button } from '@/components/ui/button';
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogFooter } from '@/components/ui/dialog';
import { Lock, TriangleAlert } from 'lucide-react';
import { cn } from '@/lib/utils';

// ===== تأكيد =====
export interface ConfirmOptions { title: string; description?: React.ReactNode; confirmText?: string; danger?: boolean }

/** const { confirm, dialog } = useConfirm(); ... if (await confirm({...})) ...; وحط {dialog} في الشاشة */
export function useConfirm() {
  const [opts, setOpts] = useState<ConfirmOptions | null>(null);
  const resolver = useRef<((v: boolean) => void) | null>(null);
  const confirm = useCallback((o: ConfirmOptions) => new Promise<boolean>((resolve) => { resolver.current = resolve; setOpts(o); }), []);
  const close = (v: boolean) => { resolver.current?.(v); resolver.current = null; setOpts(null); };
  const dialog = (
    <AlertDialog open={!!opts} onOpenChange={(o) => !o && close(false)}>
      <AlertDialogContent dir="rtl">
        <AlertDialogHeader>
          <AlertDialogTitle>{opts?.title}</AlertDialogTitle>
          {opts?.description && <AlertDialogDescription asChild><div className="space-y-1 text-sm text-muted-foreground">{opts.description}</div></AlertDialogDescription>}
        </AlertDialogHeader>
        <AlertDialogFooter>
          <AlertDialogCancel onClick={() => close(false)}>إلغاء</AlertDialogCancel>
          <AlertDialogAction className={opts?.danger ? 'bg-red-600 hover:bg-red-700' : ''} onClick={() => close(true)}>{opts?.confirmText || 'تأكيد'}</AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
  return { confirm, dialog };
}

// ===== مربعات أرقام =====
export function StatTiles({ items, className }: { items: { label: string; value: number | string | undefined | null }[]; className?: string }) {
  return (
    <div className={cn('grid gap-2 text-center', items.length >= 4 ? 'grid-cols-2 sm:grid-cols-4' : items.length === 3 ? 'grid-cols-3' : items.length === 2 ? 'grid-cols-2' : 'grid-cols-1', className)}>
      {items.map((i) => (
        <div key={i.label} className="rounded-lg border p-2.5">
          <p className="text-xs text-muted-foreground">{i.label}</p>
          <p className={cn('font-bold tabular', typeof i.value === 'string' && 'break-all text-sm')}>{typeof i.value === 'number' ? i.value.toLocaleString('en') : (i.value ?? 0)}</p>
        </div>
      ))}
    </div>
  );
}

// ===== جدول صغير =====
export interface MiniColumn<R> { header: React.ReactNode; cell: (r: R) => React.ReactNode; className?: string; headClassName?: string }
export function MiniTable<R>({ columns, rows, rowKey, tone = 'default', title, maxHeight = '12rem', size = 'xs', empty, rowClassName, footer }: {
  columns: MiniColumn<R>[];
  rows: R[]; rowKey: (r: R, i: number) => string;
  tone?: 'default' | 'warning'; title?: string;
  /** أقصى ارتفاع قبل ما يظهر سكرول — 'none' = بدون حد */
  maxHeight?: string;
  /** xs داخل النوافذ الصغيرة، sm للجداول العادية في الصفحات */
  size?: 'xs' | 'sm';
  /** رسالة لما الجدول فاضي — لو مش ممررة الجدول الفاضي مش بيظهر */
  empty?: React.ReactNode;
  rowClassName?: (r: R) => string | false | undefined;
  /** صف إجمالي تحت الجدول (عناصر <tr>) */
  footer?: React.ReactNode;
}) {
  if (!rows.length && !empty) return null;
  const pad = size === 'sm' ? 'p-2' : 'p-1.5';
  const head = tone === 'warning' ? 'bg-amber-50' : 'bg-muted/60';
  return (
    <div className={cn('overflow-auto rounded-lg border', tone === 'warning' && 'border-amber-200')} style={maxHeight === 'none' ? undefined : { maxHeight }}>
      {title && <p className={cn('p-1.5 text-xs font-medium', head)}>{title}</p>}
      <table className={cn('w-full', size === 'sm' ? 'text-sm' : 'text-xs')}>
        <thead className={cn('sticky top-0 z-10', head)}>
          <tr>{columns.map((c, i) => <th key={i} className={cn(pad, 'text-right font-semibold', c.headClassName)}>{c.header}</th>)}</tr>
        </thead>
        <tbody>
          {rows.map((r, i) => (
            <tr key={rowKey(r, i)} className={cn('border-t', rowClassName?.(r))}>
              {columns.map((c, j) => <td key={j} className={cn(pad, c.className)}>{c.cell(r)}</td>)}
            </tr>
          ))}
          {!rows.length && <tr><td colSpan={columns.length} className="p-6 text-center text-sm text-muted-foreground">{empty}</td></tr>}
        </tbody>
        {footer && <tfoot>{footer}</tfoot>}
      </table>
    </div>
  );
}

// ===== قائمة اختيار بمربعات =====
export interface CheckItem { id: string; label: React.ReactNode; hint?: React.ReactNode; end?: React.ReactNode; disabled?: boolean }
export function CheckList({ items, value, onChange, columns = 1, maxHeight }: {
  items: CheckItem[]; value: string[]; onChange: (ids: string[]) => void; columns?: 1 | 2; maxHeight?: string;
}) {
  const sel = new Set(value);
  return (
    <div className={cn('grid gap-1.5', columns === 2 && 'sm:grid-cols-2', maxHeight && 'overflow-y-auto')} style={maxHeight ? { maxHeight } : undefined}>
      {items.map((it) => (
        <label key={it.id} className={cn('flex cursor-pointer items-center gap-2 rounded-md border p-2', sel.has(it.id) && 'border-primary/40 bg-primary/5', it.disabled && 'cursor-not-allowed opacity-60')}>
          <Checkbox checked={sel.has(it.id)} disabled={it.disabled} onCheckedChange={(v) => onChange(v === true ? [...value, it.id] : value.filter((x) => x !== it.id))} />
          <span className="flex-1">{it.label}{it.hint && <span className="block text-[11px] text-muted-foreground">{it.hint}</span>}</span>
          {it.end}
        </label>
      ))}
    </div>
  );
}

// ===== مفاتيح تشغيل/إيقاف =====
export interface ToggleItem { key: string; label: React.ReactNode; hint?: React.ReactNode; checked: boolean; locked?: boolean }
export function ToggleList({ items, onChange, disabled, columns = 2 }: {
  items: ToggleItem[]; onChange: (key: string, v: boolean) => void; disabled?: boolean; columns?: 1 | 2;
}) {
  return (
    <div className={cn('grid gap-1.5', columns === 2 && 'sm:grid-cols-2')}>
      {items.map((t) => (
        <label key={t.key} className={cn('flex items-center gap-2 rounded-md border p-2', t.locked && !t.checked && 'opacity-60')}>
          <Switch checked={t.checked} disabled={t.locked || disabled} onCheckedChange={(v) => onChange(t.key, v)} />
          <span className="flex-1">{t.label}{t.hint && <span className="block text-[11px] text-muted-foreground">{t.hint}</span>}</span>
        </label>
      ))}
    </div>
  );
}

// ===== نافذة نتيجة =====
export function ResultDialog({ open, onClose, title, children, size = 'lg', closeText = 'تم' }: {
  open: boolean; onClose: () => void; title: React.ReactNode; children: React.ReactNode;
  size?: 'md' | 'lg' | 'xl'; closeText?: string;
}) {
  return (
    <Dialog open={open} onOpenChange={(o) => !o && onClose()}>
      <DialogContent dir="rtl" className={size === 'xl' ? 'max-w-xl' : size === 'md' ? 'max-w-md' : 'max-w-lg'}>
        <DialogHeader><DialogTitle>{title}</DialogTitle></DialogHeader>
        <div className="space-y-3 text-sm">{children}</div>
        <DialogFooter><Button onClick={onClose}>{closeText}</Button></DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

// ===== مربع رسالة =====
const NOTICE = {
  success: 'border-emerald-200 bg-emerald-50 text-emerald-900',
  warning: 'border-amber-200 bg-amber-50 text-amber-900',
  error: 'border-red-200 bg-red-50 text-red-800',
  info: 'bg-muted/40',
} as const;
export function Notice({ tone = 'info', icon, children, className }: {
  tone?: keyof typeof NOTICE; icon?: React.ReactNode; children: React.ReactNode; className?: string;
}) {
  return (
    <div className={cn('flex items-start gap-2 rounded-lg border p-2.5', NOTICE[tone], className)}>
      {icon && <span className="mt-0.5 shrink-0 [&>svg]:h-4 [&>svg]:w-4">{icon}</span>}
      <div className="flex-1">{children}</div>
    </div>
  );
}

// ===== قسم بعنوان =====
export function Section({ title, icon, hint, end, children, className }: {
  title: React.ReactNode; icon?: React.ReactNode; hint?: React.ReactNode; end?: React.ReactNode; children: React.ReactNode; className?: string;
}) {
  return (
    <div className={cn('space-y-1.5', className)}>
      <div className="flex items-center gap-2">
        <p className="flex flex-1 items-center gap-1.5 font-medium [&>svg]:h-4 [&>svg]:w-4 [&>svg]:text-muted-foreground">{icon}{title}</p>
        {end}
      </div>
      {hint && <p className="text-xs text-muted-foreground">{hint}</p>}
      {children}
    </div>
  );
}

// ===== شارة «مقفول» للبيانات اللي مينفعش تتعدل =====
export function LockedBadge({ text = 'مقفول — مينفعش يتعدل' }: { text?: string }) {
  return (
    <span className="inline-flex items-center gap-1 rounded-full border bg-muted/50 px-2 py-0.5 text-[11px] text-muted-foreground">
      <Lock className="h-3 w-3" />
      {text}
    </span>
  );
}

// ===== منطقة خطر (مسح نهائي) — دايمًا منفصلة عن باقي الأزرار ولونها أحمر =====
export function DangerZone({ title, description, children }: { title: React.ReactNode; description?: React.ReactNode; children: React.ReactNode }) {
  return (
    <div className="space-y-2 rounded-lg border-2 border-red-300 bg-red-50/60 p-3">
      <p className="flex items-center gap-1.5 font-bold text-red-800"><TriangleAlert className="h-4 w-4" />{title}</p>
      {description && <div className="text-xs leading-relaxed text-red-900/80">{description}</div>}
      {children}
    </div>
  );
}
