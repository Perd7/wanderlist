// Wanderlist "menu finder".
// Given a restaurant's website, it finds a working link to the menu:
//   1. it looks on the home page for a link called "Menu" (or with "menu" in its address), and
//   2. it tries the usual addresses such as website.com/menu.
// It only returns a link that really opens: no "page not found" pages, and no
// look-alike pages from websites that answer "OK" to any address.

const CORS = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
  'Access-Control-Allow-Methods': 'POST, OPTIONS',
};
const UA = 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Mobile/15E148 Safari/604.1';
const PATHS = ['/menu', '/menus', '/our-menu', '/food-menu', '/the-menu', '/a-la-carte', '/menu.pdf', '/food', '/eat'];
const SKIP_HOSTS = /facebook|instagram|twitter|x\.com|tiktok|youtube|ubereats|mrdfood|orderin|google\.|wa\.me/i;
const NOT_FOUND = /page not found|404 error|error 404|nothing (was )?found|page (you|you're|you are) looking for/i;

type Probe = { url: string; path: string; len: number; pdf: boolean };

function json(body: unknown) {
  return new Response(JSON.stringify(body), { headers: { ...CORS, 'Content-Type': 'application/json' } });
}

function isPublicHost(host: string) {
  if (!host || host === 'localhost' || host.endsWith('.local') || host.endsWith('.internal') || host.includes(':')) return false;
  if (/^\d+\.\d+\.\d+\.\d+$/.test(host)) {
    const [a, b] = host.split('.').map(Number);
    if (a === 10 || a === 127 || a === 0 || (a === 169 && b === 254) || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168)) return false;
  }
  return true;
}

const trim = (p: string) => p.replace(/\/+$/, '') || '/';

async function get(url: string, ms = 5000) {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), ms);
  try {
    return await fetch(url, {
      redirect: 'follow',
      signal: ctrl.signal,
      headers: { 'User-Agent': UA, Accept: 'text/html,application/pdf;q=0.9,*/*;q=0.8' },
    });
  } finally {
    clearTimeout(timer);
  }
}

// Opens a page. Returns null if it fails, is a "not found" page, or bounces back to the home page.
async function probe(url: string, home: URL): Promise<Probe | null> {
  try {
    const res = await get(url);
    if (!res.ok) { await res.body?.cancel(); return null; }
    const final = new URL(res.url);
    if (!isPublicHost(final.hostname)) { await res.body?.cancel(); return null; }
    const type = res.headers.get('content-type') || '';
    if (type.includes('pdf')) { await res.body?.cancel(); return { url: res.url, path: final.pathname, len: 0, pdf: true }; }
    if (trim(final.pathname) === '/' || trim(final.pathname) === trim(home.pathname)) { await res.body?.cancel(); return null; }
    const text = (await res.text()).slice(0, 300000);
    if (NOT_FOUND.test(text)) return null;
    return { url: res.url, path: final.pathname, len: text.length, pdf: false };
  } catch {
    return null;
  }
}

function menuLinks(html: string, base: URL) {
  const found: { url: string; score: number }[] = [];
  const re = /<a\b[^>]*href\s*=\s*["']([^"'#]+)["'][^>]*>([\s\S]*?)<\/a>/gi;
  let m: RegExpExecArray | null;
  let n = 0;
  while ((m = re.exec(html)) && n++ < 500) {
    const href = m[1].trim();
    if (/^(mailto|tel|callto|javascript|whatsapp):/i.test(href)) continue;
    let url: URL;
    try { url = new URL(href, base); } catch { continue; }
    if (!/^https?:$/.test(url.protocol) || SKIP_HOSTS.test(url.hostname)) continue;
    const text = m[2].replace(/<[^>]+>/g, ' ').replace(/&amp;/g, '&').replace(/\s+/g, ' ').trim().toLowerCase();
    let path = url.pathname;
    try { path = decodeURIComponent(path); } catch { /* keep as is */ }
    const hay = `${path} ${text}`.toLowerCase();
    let score = 0;
    if (/menu/.test(hay)) score += 10;
    if (/a[-_ ]la[-_ ]carte|à la carte/.test(hay)) score += 9;
    if (/^(our |the |food |view (our |the )?)?menus?$/.test(text)) score += 4;
    if (/\.pdf$/i.test(url.pathname) && /menu|food|carte/.test(hay)) score += 3;
    if (/drink|wine|cocktail|kids|children|dessert|breakfast|function|event|christmas|valentine|takeaway|order/.test(hay)) score -= 4;
    if (url.hostname.replace(/^www\./, '') !== base.hostname.replace(/^www\./, '')) score -= 2;
    if (score >= 8 && !found.some(f => f.url === url.href)) found.push({ url: url.href, score });
  }
  return found.sort((a, b) => b.score - a.score);
}

// Only people signed in to Wanderlist may use the menu finder.
async function signedIn(req: Request) {
  const token = (req.headers.get('Authorization') || '').replace(/^Bearer\s+/i, '');
  if (!token || token.startsWith('sb_')) return false;
  const url = Deno.env.get('SUPABASE_URL');
  const key = req.headers.get('apikey') || Deno.env.get('SUPABASE_ANON_KEY') || '';
  if (!url) return false;
  try {
    const res = await fetch(`${url}/auth/v1/user`, { headers: { apikey: key, Authorization: `Bearer ${token}` } });
    await res.body?.cancel();
    return res.ok;
  } catch {
    return false;
  }
}

Deno.serve(async (req) => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: CORS });
  if (!(await signedIn(req))) {
    return new Response(JSON.stringify({ menu_url: null, error: 'Sign in to Wanderlist first' }), {
      status: 401,
      headers: { ...CORS, 'Content-Type': 'application/json' },
    });
  }
  try {
    const { website } = await req.json();
    const home = new URL(String(website));
    if (!/^https?:$/.test(home.protocol) || !isPublicHost(home.hostname)) return json({ menu_url: null });

    // 1. The home page: look for links to the menu.
    let fromHome: string[] = [];
    let base = home;
    try {
      const res = await get(home.href);
      if (res.ok) {
        base = new URL(res.url);
        const html = (await res.text()).slice(0, 600000);
        fromHome = menuLinks(html, base).slice(0, 3).map(c => c.url);
      }
    } catch { /* fall back to the usual addresses */ }

    // 2. The usual addresses, e.g. website.com/menu.
    const usual = PATHS.map(p => new URL(p, base.origin).href).filter(u => !fromHome.includes(u));
    const candidates = [...fromHome, ...usual];

    // A made-up address tells us whether this website answers "OK" to pages that don't exist.
    const madeUp = new URL(`/wanderlist-check-${crypto.randomUUID().slice(0, 8)}`, base.origin).href;

    const [control, ...results] = await Promise.all([probe(madeUp, base), ...candidates.map(u => probe(u, base))]);

    const genuine = (p: Probe | null, requested: string) => {
      if (!p) return false;
      if (p.pdf || !control) return true;
      // The website answers "OK" to anything: only trust pages that redirected somewhere
      // else or are clearly different from the made-up page.
      const redirected = trim(p.path) !== trim(new URL(requested).pathname);
      const different = Math.abs(p.len - control.len) > control.len * 0.1;
      return redirected || different;
    };

    const i = results.findIndex((p, k) => genuine(p, candidates[k]));
    return json({ menu_url: i >= 0 ? results[i]!.url : null });
  } catch {
    return json({ menu_url: null });
  }
});
