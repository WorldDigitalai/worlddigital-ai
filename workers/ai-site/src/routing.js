// Which addresses this site owns vs. the existing app.
export const INDEXNOW_KEY = '5d1c3f0b8e9a4c7d92b6e1f04a3c8d27';
export const PROD_HOSTS = new Set(['worlddigital.ai', 'www.worlddigital.ai']);
// Paths handled by the existing app when this worker is in front of worlddigital.ai.
export const APP_PREFIXES = ['/login', '/signup', '/dashboard', '/api/', '/auth', '/admin', '/subscribe', '/forgot-password', '/reset-password',
  '/generate', '/hp91', '/_next/', '/opengraph-image', '/twitter-image', '/logo', '/sw.js', '/manifest', '/workbox-', '/onboarding', '/checkout',
  '/billing', '/account', '/settings', '/webhook', '/stripe'];

export const isAppPath = (lower) => APP_PREFIXES.some((p) => lower.startsWith(p)) && !lower.startsWith('/api/site/');

// Edge cache (index.js): the media addresses, the editor's sign-in cookie, and the cache key.
export const MEDIA_PATH = /^\/media\/([a-f0-9]{20})(?:\.(?:mp4|jpg|png|webp))?$/;
export const EDITOR_COOKIE = /(?:^|;\s*)__Host-wd_editor=/;
// The page plus the one query parameter a page uses (/blog?topic=...). Ad click ids, utm tags and any other
// parameters share the page's cached copy, so a made-up query string cannot force a database read.
export function cacheKey(url) {
  const topic = url.pathname === '/blog' ? (url.searchParams.get('topic') || '').toLowerCase().replace(/[^a-z0-9-]/g, '') : '';
  return `${url.origin}${url.pathname}${topic ? `?topic=${topic}` : ''}`;
}
