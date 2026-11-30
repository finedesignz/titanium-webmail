/**
 * Titanium Webmail (MP-05-24): stands for the layouts under app/(main)/admin
 * and app/(main)/setup, see lib/titanium/denied-page.tsx. No provider, no
 * shell, just the children (which are the denied page).
 */
import type { ReactNode } from 'react';

export default function DeniedLayout({ children }: { children: ReactNode }): ReactNode {
  return children;
}
