const headers = {
  'Cache-Control': 'no-store',
  'Referrer-Policy': 'no-referrer',
  'X-Content-Type-Options': 'nosniff',
  'X-Robots-Tag': 'noindex, nofollow'
};
const respond = (body, status = 200) => Response.json(body, {status, headers});

export async function handleOjekBooking(request, env, fetchImpl = globalThis.fetch) {
  try {
    const url = new URL(request.url);
    const match = /^\/api\/ojek-booking\/(context|book|status|reassign|present|display)$/.exec(url.pathname);
    if (!match || url.search) return respond({error: 'Alamat tidak ditemukan.'}, 404);
    if (request.method !== 'POST') return respond({error: 'Metode tidak diizinkan.'}, 405);
    const origins = [env.PORTAL_ORIGIN, env.PORTAL_LEGACY_ORIGIN].filter(Boolean);
    if (!origins.includes(url.origin) || url.protocol !== 'https:' || request.headers.get('Origin') !== url.origin ||
        request.headers.get('Sec-Fetch-Site') === 'cross-site') return respond({error: 'Buka halaman pemesanan dari situs Besakih.'}, 403);

    const ip = request.headers.get('CF-Connecting-IP');
    if (!ip || !/^[a-f0-9:.]{1,45}$/i.test(ip)) return respond({error: 'Alamat pengiriman tidak valid.'}, 400);
    const media = request.headers.get('Content-Type')?.split(';')[0]?.trim().toLowerCase();
    if (media !== 'application/json' || !request.body) return respond({error: 'Gunakan JSON.'}, 415);
    const reader = request.body.getReader();
    const input = new Uint8Array(2048);
    let size = 0;
    try {
      for (;;) {
        const {value, done} = await reader.read();
        if (done) break;
        if (size + value.length > input.length) {
          await reader.cancel();
          return respond({error: 'Permintaan terlalu besar.'}, 413);
        }
        input.set(value, size);
        size += value.length;
      }
    } finally {
      reader.releaseLock();
    }
    let body;
    try { body = JSON.parse(new TextDecoder('utf-8', {fatal: true}).decode(input.subarray(0, size))); }
    catch { return respond({error: 'Permintaan tidak valid.'}, 400); }
    if (!body || typeof body !== 'object' || Array.isArray(body)) return respond({error: 'Permintaan tidak valid.'}, 400);

    const base = new URL(env.SUPABASE_URL);
    if (base.protocol !== 'https:' || !base.hostname.endsWith('.supabase.co') || base.username || base.password ||
        !env.SUPABASE_SECRET_KEY) throw new Error('Invalid configuration');
    const upstream = await fetchImpl(base.origin + '/functions/v1/portal-api', {
      method: 'POST', redirect: 'manual', signal: AbortSignal.timeout(20000),
      headers: {'Content-Type': 'application/json', apikey: env.SUPABASE_SECRET_KEY, 'x-region': 'ap-southeast-1'},
      body: JSON.stringify({action: 'ojek-booking', operation: match[1], client_ip: ip, body})
    });
    const data = await upstream.json();
    if ([400,403,404,409,415,422,429].includes(upstream.status) && typeof data.error === 'string') {
      return respond({error: data.error}, upstream.status);
    }
    if (!upstream.ok || data.ok !== true || !data.result || typeof data.result !== 'object') throw new Error('Booking unavailable');
    return respond(data.result);
  } catch {
    return respond({error: 'Layanan sementara tidak tersedia. Periksa koneksi dan coba lagi.'}, 503);
  }
}
