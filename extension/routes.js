// Match landing pages only. Posts, profiles and site navigation are not join requests.
function landing(input) {
  const u = new URL(input);
  if (!['https://www.skool.com', 'https://skool.com'].includes(u.origin)) return null;
  const m = /^\/([a-z0-9][a-z0-9-]*)(?:\/(about|plans))?\/?$/i.exec(u.pathname);
  if (!m || /^(?:discovery|login|signup|settings|pricing|account|admin|affiliate|affiliates|calendar|careers|chat|checkout|community-settings|create|downloads|forgot-password|games|help|invite|legal|logout|map|members|notifications|onboarding|password-reset|privacy|profile|search|settings|signup|support|terms)$/i.test(m[1])) return null;
  return { slug: m[1].toLowerCase(), page: m[2] || 'root' };
}
