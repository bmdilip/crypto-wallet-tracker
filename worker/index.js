/**
 * Cloudflare Worker API Proxy for VaultPulse
 * - Keeps ETHERSCAN_API_KEY and COINGECKO_API_KEY off the browser
 * - Caches responses at the edge for 45 seconds
 * - Enables CORS for your GitHub Pages / Netlify / Cloudflare Pages origin
 */

export default {
  async fetch(request, env, ctx) {
    const url = new URL(request.url);
    const corsHeaders = {
      'Access-Control-Allow-Origin': env.ALLOWED_ORIGIN || '*',
      'Access-Control-Allow-Methods': 'GET, OPTIONS',
      'Access-Control-Allow-Headers': 'Content-Type'
    };

    if (request.method === 'OPTIONS') {
      return new Response(null, { status: 204, headers: corsHeaders });
    }

    const cache = caches.default;
    const cacheKey = new Request(url.toString(), request);
    const cached = await cache.match(cacheKey);
    if (cached) {
      return cached;
    }

    let upstreamUrl = '';
    const headers = { Accept: 'application/json' };

    if (url.pathname.startsWith('/etherscan')) {
      const qs = new URLSearchParams(url.search);
      qs.set('chainid', '1');
      if (env.ETHERSCAN_API_KEY) qs.set('apikey', env.ETHERSCAN_API_KEY);
      upstreamUrl = `https://api.etherscan.io/v2/api?${qs.toString()}`;
    } else if (url.pathname.startsWith('/coingecko')) {
      const path = url.pathname.replace(/^\/coingecko/, '');
      upstreamUrl = `https://api.coingecko.com/api/v3${path}${url.search}`;
      if (env.COINGECKO_API_KEY) {
        headers['x-cg-demo-api-key'] = env.COINGECKO_API_KEY;
      }
    } else {
      return new Response(JSON.stringify({ ok: true, service: 'vaultpulse-proxy' }), {
        headers: { ...corsHeaders, 'Content-Type': 'application/json' }
      });
    }

    const upstreamRes = await fetch(upstreamUrl, { headers });
    const body = await upstreamRes.text();
    const res = new Response(body, {
      status: upstreamRes.status,
      headers: {
        ...corsHeaders,
        'Content-Type': 'application/json',
        'Cache-Control': 'public, max-age=45'
      }
    });

    if (upstreamRes.ok) {
      ctx.waitUntil(cache.put(cacheKey, res.clone()));
    }
    return res;
  }
};
