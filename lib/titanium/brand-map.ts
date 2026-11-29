import type { DomainBrandingEntry } from '@/lib/admin/domain-branding';

/** The brand fields of the control plane's /api/brand/resolve answer. */
export interface ResolvedBrand {
  productName: string;
  supportEmail: string;
  legalFooter: string;
  accentDark: string;
  accentLight: string;
  logoUrl: string;
}

const EMAIL_RE = /^[^\s@<>"]+@[^\s@<>"]+\.[^\s@<>"]+$/;

/**
 * The resolver's brand in the shape of an upstream per-domain branding entry,
 * so the existing consumers of that shape keep working. Only the product
 * name, one logo, the support address and the two accent colours exist; the
 * accents are the primary colour of each mode (the palette parser keeps hex
 * colours only).
 */
export function brandToBranding(host: string, brand: ResolvedBrand): DomainBrandingEntry {
  const entry: DomainBrandingEntry = {
    host,
    appName: brand.productName,
    appShortName: brand.productName,
    loginCompanyName: brand.productName,
  };
  if (brand.logoUrl) {
    entry.faviconUrl = brand.logoUrl;
    entry.pwaIconUrl = brand.logoUrl;
    entry.appLogoLightUrl = brand.logoUrl;
    entry.appLogoDarkUrl = brand.logoUrl;
    entry.loginLogoLightUrl = brand.logoUrl;
    entry.loginLogoDarkUrl = brand.logoUrl;
  }
  if (EMAIL_RE.test(brand.supportEmail)) entry.accessibilityFeedbackUrl = `mailto:${brand.supportEmail}`;
  if (brand.accentLight) entry.pwaThemeColor = brand.accentLight;
  const palette: NonNullable<DomainBrandingEntry['palette']> = {};
  if (brand.accentLight) palette.light = { primary: brand.accentLight };
  if (brand.accentDark) palette.dark = { primary: brand.accentDark };
  if (palette.light || palette.dark) entry.palette = palette;
  return entry;
}
