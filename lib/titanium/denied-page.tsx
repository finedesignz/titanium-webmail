/**
 * Titanium Webmail (MP-05-24): what the build puts in place of the pages under
 * app/(main)/admin and app/(main)/setup.
 *
 * Both areas answer a neutral 404 on every host (lib/titanium/gate.ts), so
 * their pages never render. next.config.ts swaps each of those page.tsx files
 * for this module while webpack resolves them, and each of their layout.tsx
 * files for lib/titanium/denied-layout.tsx. The upstream files stay untouched,
 * and the admin client code (with the upstream product's name in its text) is
 * not reachable from any route, so it is not built into .next/static, where
 * any visitor could download it.
 */
import { notFound } from 'next/navigation';

export default function DeniedPage(): never {
  notFound();
}
