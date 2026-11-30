/** Formatting helpers shared by server and client skill views (kept out of the 'use client' module). */
export const shortHash = (h: string | null | undefined) => (h ? h.slice(0, 8) : '');

export function formatDate(value: string | Date) {
  return new Date(value).toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric' });
}
