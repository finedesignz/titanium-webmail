// The name the UI uses when it speaks about the app itself ("Open links in
// <name>"). Titanium: the brand's name from /api/config (resolver), or the
// neutral "Webmail" until it has loaded. Never an upstream product name.
export function productName(appName: string | undefined | null): string {
  return appName?.trim() || 'Webmail';
}
