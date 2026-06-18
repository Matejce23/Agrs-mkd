// Single outbound-HTTP wrapper. Two jobs:
//  1) COUNT live outbound requests (inFlight/total/peak) so socket leaks are visible on the dashboard.
//  2) Give every request a hard abort timeout when the caller didn't supply one — a hung connection is
//     then DESTROYED at the timeout instead of being abandoned (abandoned sockets are what leak and
//     eventually exhaust the connection pool, making ALL outbound calls time out until a restart).

const stats = { inFlight: 0, total: 0, peak: 0, timedOut: 0, errors: 0, lastAt: 0 };

export function outboundStats() {
  return { inFlight: stats.inFlight, total: stats.total, peak: stats.peak, timedOut: stats.timedOut, errors: stats.errors, lastAt: stats.lastAt };
}

const isAbort = (e) => e && (e.name === 'AbortError' || /abort|timeout/i.test(e.message || ''));

// Wrap fetch. If the caller already passes opts.signal (e.g. its own AbortController), we respect it
// and DON'T add a second timeout. If no signal is given, we attach one so the socket can't hang forever.
export async function trackedFetch(url, opts = {}, timeoutMs = 30000) {
  let signal = opts.signal;
  let timer = null;
  if (!signal && timeoutMs > 0) {
    const ctrl = new AbortController();
    timer = setTimeout(() => ctrl.abort(), timeoutMs);
    signal = ctrl.signal;
  }
  stats.inFlight += 1; stats.total += 1; stats.lastAt = Date.now();
  if (stats.inFlight > stats.peak) stats.peak = stats.inFlight;
  try {
    return await fetch(url, { ...opts, signal });
  } catch (e) {
    if (isAbort(e)) stats.timedOut += 1; else stats.errors += 1;
    throw e;
  } finally {
    if (timer) clearTimeout(timer);
    stats.inFlight -= 1;
  }
}

// Best-effort: pin a bounded global undici dispatcher with connect/headers/body timeouts + a capped
// connection pool, so even a hung connection is reaped and the pool can't grow without limit. undici
// may not be importable in every runtime — if so we silently rely on the per-request aborts above.
export async function installBoundedDispatcher() {
  try {
    const undici = await import('undici');
    const agent = new undici.Agent({
      connect: { timeout: Number(process.env.OUTBOUND_CONNECT_TIMEOUT_MS) || 10000 },
      headersTimeout: Number(process.env.OUTBOUND_HEADERS_TIMEOUT_MS) || 60000,
      bodyTimeout: Number(process.env.OUTBOUND_BODY_TIMEOUT_MS) || 120000,
      connections: Number(process.env.OUTBOUND_MAX_CONNECTIONS) || 128,   // per-origin cap
    });
    undici.setGlobalDispatcher(agent);
    console.log('[httpClient] bounded undici dispatcher installed (max %s conns/origin)', agent[Symbol.for('connections')] ?? (process.env.OUTBOUND_MAX_CONNECTIONS || 128));
    return true;
  } catch (e) {
    console.warn('[httpClient] undici dispatcher not installed — relying on per-request abort timeouts:', e.message);
    return false;
  }
}

// Periodically log outbound socket usage so leaks are visible in Render logs without the dashboard.
let _logTimer = null;
export function startOutboundLogger() {
  if (_logTimer) return;
  _logTimer = setInterval(() => {
    const s = outboundStats();
    if (s.inFlight > 0 || s.timedOut > 0) console.log('[outbound] inFlight=%d peak=%d total=%d timedOut=%d errors=%d', s.inFlight, s.peak, s.total, s.timedOut, s.errors);
  }, Number(process.env.OUTBOUND_LOG_MS) || 30000);
  _logTimer.unref?.();
}
