import type { MetadataRoute } from "next";
import { headers } from "next/headers";
import { getTranslations } from "next-intl/server";
import { localeFromAcceptLanguage } from "@/i18n/locale-matcher";
import { routing } from "@/i18n/routing";
import type { DomainBrandingEntry } from "@/lib/admin/domain-branding";
import { requestBranding } from "@/lib/titanium/branding";

export const dynamic = "force-dynamic";

type WebAppProtocolHandler = {
  protocol: string;
  url: string;
};

type WebAppFileHandler = {
  action: string;
  accept: Record<string, string[]>;
};

type WebAppShareTarget = {
  action: string;
  method: "POST";
  enctype: "multipart/form-data";
  params: {
    title: string;
    text: string;
    url: string;
    files: Array<{ name: string; accept: string[] }>;
  };
};

type ExtendedManifest = Omit<MetadataRoute.Manifest, "display_override"> & {
  display_override?: Array<"window-controls-overlay" | "standalone" | "minimal-ui" | "browser" | "fullscreen">;
  protocol_handlers?: WebAppProtocolHandler[];
  file_handlers?: WebAppFileHandler[];
  share_target?: WebAppShareTarget;
  launch_handler?: {
    client_mode?: "navigate-existing" | "auto" | "focus-existing" | "navigate-new"
      | Array<"navigate-existing" | "auto" | "focus-existing" | "navigate-new">;
  };
};

// Manifest paths must include the deployment subpath - browsers resolve them
// against the document origin, not the manifest's location, and Next.js does
// not auto-prefix string literals inside MetadataRoute payloads.
const BASE_PATH = (process.env.NEXT_PUBLIC_BASE_PATH ?? "").replace(/\/+$/, "");
const withBase = (p: string) => `${BASE_PATH}${p}`;

export default async function manifest(): Promise<ExtendedManifest> {
  const requestHeaders = await headers();
  // Titanium: the brand comes from the control plane's resolver only
  // (lib/titanium/branding.ts). No admin or env branding, no built-in brand.
  const entry: Partial<DomainBrandingEntry> = (await requestBranding(requestHeaders)) ?? {};

  const appName = entry.appName || "Webmail";
  const shortName = entry.appShortName || appName;
  const description = entry.appDescription || appName;
  const themeColor = entry.pwaThemeColor || "#ffffff";
  const backgroundColor = entry.pwaBackgroundColor || "#ffffff";

  // Icons are the brand's logo, resized by /api/pwa-icon/[size]. A brand
  // without a logo has no icons: the upstream artwork is never offered.
  const hasIcon = !!(entry.pwaIconUrl || entry.faviconUrl);

  const icons: MetadataRoute.Manifest["icons"] = hasIcon
    ? [
        { src: withBase("/api/pwa-icon/192"), sizes: "192x192", type: "image/png", purpose: "any" },
        { src: withBase("/api/pwa-icon/512"), sizes: "512x512", type: "image/png", purpose: "any" },
        { src: withBase("/api/pwa-icon/192"), sizes: "192x192", type: "image/png", purpose: "maskable" },
        { src: withBase("/api/pwa-icon/512"), sizes: "512x512", type: "image/png", purpose: "maskable" },
      ]
    : [];

  // Shortcut names show in the OS menu, in the language the browser asks in.
  const t = await getTranslations({
    locale: localeFromAcceptLanguage(requestHeaders.get("accept-language"), routing.locales) ?? routing.defaultLocale,
    namespace: "pwaLaunch",
  });
  const shortcutIcons = hasIcon
    ? [{ src: withBase("/api/pwa-icon/192"), sizes: "192x192", type: "image/png" }]
    : undefined;

  return {
    name: appName,
    short_name: shortName,
    description,
    start_url: withBase("/"),
    scope: withBase("/"),
    display: "standalone",
    // The page draws up to the top of the window, next to the native controls
    // (components/layout/window-controls-host.tsx). `display` is the fallback.
    display_override: ["window-controls-overlay", "standalone"],
    orientation: "portrait-primary",
    theme_color: themeColor,
    background_color: backgroundColor,
    icons,
    categories: ["productivity"],
    // No screenshots: the upstream ones show the upstream product.
    protocol_handlers: [
      { protocol: "mailto", url: withBase("/protocol/mailto?url=%s") },
      { protocol: "webcal", url: withBase("/protocol/webcal?url=%s") },
    ],
    shortcuts: [
      { name: t("shortcut_new_message"), url: withBase("/?compose=1"), icons: shortcutIcons },
      { name: t("shortcut_calendar"), url: withBase("/calendar"), icons: shortcutIcons },
      { name: t("shortcut_contacts"), url: withBase("/contacts"), icons: shortcutIcons },
    ],
    // Where a file goes is decided by its type, in lib/launch-handoff.ts. The
    // actions are the pages a new window should start on.
    file_handlers: [
      { action: withBase("/mail"), accept: { "message/rfc822": [".eml"] } },
      { action: withBase("/calendar"), accept: { "text/calendar": [".ics", ".ical"] } },
      { action: withBase("/contacts"), accept: { "text/vcard": [".vcf", ".vcard"], "text/x-vcard": [".vcf", ".vcard"] } },
    ],
    // Not under /api/: proxy.ts refuses a POST from outside there. The service
    // worker takes it (public/sw.js); without one, app/(main)/protocol/share.
    share_target: {
      action: withBase("/protocol/share"),
      method: "POST",
      enctype: "multipart/form-data",
      params: {
        title: "title",
        text: "text",
        url: "url",
        files: [{ name: "files", accept: ["*/*"] }],
      },
    },
    launch_handler: {
      client_mode: ["focus-existing", "navigate-new"],
    },
  };
}
