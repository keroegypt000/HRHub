// تصدير التقرير لـ Excel: صورة البصمة تتحط جوه الملف (مش كلمة «صورة»)
import { describe, it, expect } from 'vitest';
import ExcelJS from 'exceljs';
import { buildReportXlsx, imageKind } from '@/lib/report-xlsx';

// صورة PNG 1×1
const PNG = Uint8Array.from(Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==', 'base64'));

describe('report Excel export', () => {
  it('detects image type', () => {
    expect(imageKind(PNG)).toBe('png');
    expect(imageKind(Uint8Array.from([0xff, 0xd8, 0xff, 0xe0]))).toBe('jpeg');
    expect(imageKind(Uint8Array.from([1, 2, 3, 4]))).toBeNull();
  });

  it('embeds punch photos in their cells and keeps the other values', async () => {
    const buf = await buildReportXlsx({
      title: 'حركات البصمة', filters: 'من 2026-12-01', headers: ['م', 'الاسم', 'الصورة'],
      rows: [[1, 'أحمد', 'photo:a'], [2, 'محمد', 'photo:missing'], [3, 'علي', '—']],
      fetchImage: async (id) => (id === 'a' ? PNG : null),
    });
    const wb = new ExcelJS.Workbook();
    await wb.xlsx.load(buf);
    const ws = wb.worksheets[0];
    expect(ws.getRow(4).getCell(3).value).toBe('الصورة');
    expect(ws.getRow(5).getCell(2).value).toBe('أحمد');
    expect(ws.getRow(5).getCell(3).value ?? '').toBe('');   // مكانها الصورة
    expect(ws.getRow(6).getCell(3).value).toBe('—');        // صورة غير موجودة
    const imgs = ws.getImages();
    expect(imgs.length).toBe(1);
    expect(imgs[0].range.tl.nativeRow).toBe(4);              // الصف الخامس (يبدأ من صفر)
    expect(imgs[0].range.tl.nativeCol).toBe(2);              // عمود الصورة
  });

  it('colours subtotal rows (employee totals in punch movements)', async () => {
    const buf = await buildReportXlsx({
      title: 't', headers: ['الاسم', 'الساعات'], rows: [['أحمد', '8:00'], ['إجمالي أحمد', '8:00']], subtotalRows: [1],
      totals: ['الإجمالي', '8:00'], fetchImage: async () => null,
    });
    const wb = new ExcelJS.Workbook();
    await wb.xlsx.load(buf);
    const ws = wb.worksheets[0];
    expect(ws.getRow(5).font?.bold).toBeFalsy();
    expect(ws.getRow(6).font?.bold).toBe(true);
    expect(ws.getRow(7).getCell(1).value).toBe('الإجمالي');
  });
});
