// تصدير التقارير لملف Excel حقيقي (.xlsx): صور البصمة تتحط جوه الخلية نفسها بدل كلمة «صورة»
// (ملف CSV القديم ما يقدرش يشيل صور). يشتغل في المتصفح وفي الاختبارات.
import type ExcelJS from 'exceljs';

export type XCell = string | number;

export interface ReportXlsxInput {
  title: string;
  filters?: string;
  headers: string[];
  rows: XCell[][];
  totals?: XCell[] | null;
  kpis?: { label: string; value: XCell }[];
  /** أرقام صفوف (من rows) تتلون كإجمالي فرعي — مثل «إجمالي الموظف» */
  subtotalRows?: number[];
  /** يجيب بايتات الصورة لرقم الملف (null لو مش موجودة) */
  fetchImage: (id: string) => Promise<Uint8Array | null>;
}

const PHOTO_PX = 64;

/** نوع الصورة من أول بايتات الملف */
export function imageKind(b: Uint8Array): 'jpeg' | 'png' | 'gif' | null {
  if (b.length > 3 && b[0] === 0xff && b[1] === 0xd8) return 'jpeg';
  if (b.length > 8 && b[0] === 0x89 && b[1] === 0x50 && b[2] === 0x4e && b[3] === 0x47) return 'png';
  if (b.length > 4 && b[0] === 0x47 && b[1] === 0x49 && b[2] === 0x46) return 'gif';
  return null;
}

export async function buildReportXlsx(input: ReportXlsxInput): Promise<ArrayBuffer> {
  const mod = await import('exceljs');
  const Excel = ((mod as unknown as { default?: typeof ExcelJS }).default ?? mod) as typeof ExcelJS;
  const wb = new Excel.Workbook();
  wb.creator = 'ADAMAS';
  const ws = wb.addWorksheet('Report', { views: [{ rightToLeft: true, state: 'frozen', ySplit: 4 }] });

  const cols = input.headers.length;
  ws.addRow([input.title]).font = { bold: true, size: 14 };
  ws.addRow([input.filters || '']).font = { color: { argb: 'FF666666' } };
  ws.addRow([]);
  const head = ws.addRow(input.headers);
  head.font = { bold: true, color: { argb: 'FFFFFFFF' } };
  head.eachCell((c) => {
    c.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FF1F4E79' } };
    c.alignment = { horizontal: 'center', vertical: 'middle', wrapText: true };
  });

  // عرض الأعمدة حسب أطول قيمة
  const photoCols = new Set<number>();
  for (const r of input.rows) r.forEach((v, i) => { if (String(v).startsWith('photo:')) photoCols.add(i); });
  for (let i = 0; i < cols; i++) {
    const longest = Math.max(String(input.headers[i] ?? '').length, ...input.rows.slice(0, 500).map((r) => (photoCols.has(i) ? 0 : String(r[i] ?? '').length)));
    ws.getColumn(i + 1).width = photoCols.has(i) ? 11 : Math.min(Math.max(longest + 2, 8), 45);
  }

  // تحميل الصور (6 في نفس الوقت)
  const ids = [...new Set(input.rows.flatMap((r) => r.filter((v) => String(v).startsWith('photo:')).map((v) => String(v).slice(6))))];
  const images = new Map<string, number>();
  let next = 0;
  await Promise.all(Array.from({ length: Math.min(6, ids.length) }, async () => {
    while (next < ids.length) {
      const id = ids[next++];
      try {
        const bytes = await input.fetchImage(id);
        const kind = bytes && imageKind(bytes);
        if (bytes && kind) images.set(id, wb.addImage({ buffer: bytes as unknown as ExcelJS.Buffer, extension: kind }));
      } catch { /* صورة ناقصة لا توقف التصدير */ }
    }
  }));

  const subtotal = new Set(input.subtotalRows || []);
  input.rows.forEach((r, ri) => {
    const row = ws.addRow(r.map((v) => (String(v).startsWith('photo:') ? '' : v)));
    row.alignment = { vertical: 'middle', wrapText: true };
    let hasPhoto = false;
    r.forEach((v, i) => {
      const s = String(v);
      if (!s.startsWith('photo:')) return;
      const img = images.get(s.slice(6));
      if (img === undefined) { row.getCell(i + 1).value = '—'; return; }
      hasPhoto = true;
      ws.addImage(img, { tl: { col: i + 0.1, row: row.number - 1 + 0.08 }, ext: { width: PHOTO_PX, height: PHOTO_PX }, editAs: 'oneCell' });
    });
    if (hasPhoto) row.height = PHOTO_PX * 0.75 + 8; // النقاط = بكسل × 0.75
    if (subtotal.has(ri)) {
      row.font = { bold: true, color: { argb: 'FF065F46' } };
      row.eachCell({ includeEmpty: true }, (c) => { c.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FFECFDF5' } }; });
    }
  });

  if (input.totals?.length) ws.addRow(input.totals).font = { bold: true };
  if (input.kpis?.length) {
    ws.addRow([]);
    ws.addRow(['الملخص']).font = { bold: true };
    for (const k of input.kpis) ws.addRow([k.label, k.value]);
  }
  return wb.xlsx.writeBuffer() as Promise<ArrayBuffer>;
}

/** المتصفح: يبني الملف بالصور وينزّله — كل شاشة تصدّر Excel تستخدم دي */
export async function downloadReportXlsx(input: Omit<ReportXlsxInput, 'fetchImage'>, fileName: string): Promise<void> {
  const token = typeof window !== 'undefined' ? localStorage.getItem('sid') : null;
  const buf = await buildReportXlsx({
    ...input,
    fetchImage: async (id) => {
      const r = await fetch(`/api/files/${id}`, { credentials: 'same-origin', headers: token ? { Authorization: `Bearer ${token}` } : {} });
      return r.ok ? new Uint8Array(await r.arrayBuffer()) : null;
    },
  });
  const a = document.createElement('a');
  a.href = URL.createObjectURL(new Blob([buf], { type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' }));
  a.download = fileName.endsWith('.xlsx') ? fileName : `${fileName}.xlsx`;
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 60_000);
}
