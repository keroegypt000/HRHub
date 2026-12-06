// نص خلية الجدول للتصدير: من النص/الرقم مباشرة أو من أبناء عناصر React
import { isValidElement, type ReactNode } from 'react';

export function nodeText(n: ReactNode): string {
  if (n === null || n === undefined || typeof n === 'boolean') return '';
  if (typeof n === 'string' || typeof n === 'number') return String(n);
  if (Array.isArray(n)) return n.map(nodeText).filter(Boolean).join(' ').replace(/\s+/g, ' ').trim();
  if (isValidElement(n)) return nodeText((n.props as { children?: ReactNode }).children);
  return '';
}
