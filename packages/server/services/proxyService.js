const http = require('http');
const https = require('https');
const { URL } = require('url');

// Pool de conexões Keep-Alive para acelerar o download sequencial de segmentos HLS (.ts) sem reconectar TCP/TLS a cada bloco
const httpAgent = new http.Agent({ keepAlive: true, maxSockets: 32, keepAliveMsecs: 15000 });
const httpsAgent = new https.Agent({ keepAlive: true, maxSockets: 32, keepAliveMsecs: 15000 });

// Cache de redirects 302 para manifestos HLS (.m3u8): evita re-autenticação lenta (1.5s-3s) e 502 a cada refresh da playlist
const m3u8RedirectCache = new Map();
const M3U8_REDIRECT_TTL_MS = 3 * 60 * 1000;

function getCachedRedirect(urlStr) {
  const entry = m3u8RedirectCache.get(urlStr);
  if (!entry) return null;
  if (Date.now() > entry.expiresAt) {
    m3u8RedirectCache.delete(urlStr);
    return null;
  }
  return entry.finalUrl;
}

function setCachedRedirect(originalUrlStr, finalUrlStr) {
  if (!originalUrlStr || !finalUrlStr || originalUrlStr === finalUrlStr) return;
  if (m3u8RedirectCache.size > 200) {
    const oldestKey = m3u8RedirectCache.keys().next().value;
    if (oldestKey) m3u8RedirectCache.delete(oldestKey);
  }
  m3u8RedirectCache.set(originalUrlStr, {
    finalUrl: finalUrlStr,
    expiresAt: Date.now() + M3U8_REDIRECT_TTL_MS
  });
}

/**
 * Proxy de Stream com suporte a:
 * 1. Reescrita de manifestos HLS (.m3u8), cache de redirect 302 e segmentos (&segment=1)
 * 2. Modo Contínuo Auto-Reconexão (&continuous=1) para streams .ts ao vivo
 */
function proxyRequest(originalUrlStr, req, res, options = {}) {
  const { isContinuousTs = false, isSegment = false } = options;

  let clientClosed = false;
  let activeUpstreamReq = null;
  let headersSentToClient = false;
  let reconnectAttempts = 0;

  req.on('close', () => {
    clientClosed = true;
    if (activeUpstreamReq) {
      activeUpstreamReq.destroy();
    }
  });

  function connectUpstream(targetUrlStr, redirectCount = 0, usedCachedRedirect = false) {
    if (clientClosed) return;

    if (redirectCount > 6) {
      if (!headersSentToClient) {
        res.writeHead(502, { 'Content-Type': 'application/json', 'Access-Control-Allow-Origin': '*' });
        res.end(JSON.stringify({ error: 'Muitos redirecionamentos no stream.' }));
      } else {
        res.end();
      }
      return;
    }

    let parsedUrl;
    try {
      parsedUrl = new URL(targetUrlStr);
    } catch {
      if (!headersSentToClient) {
        res.writeHead(400, { 'Content-Type': 'application/json', 'Access-Control-Allow-Origin': '*' });
        res.end(JSON.stringify({ error: 'URL de stream inválida.' }));
      } else {
        res.end();
      }
      return;
    }

    const isHttps = parsedUrl.protocol === 'https:';
    const client = isHttps ? https : http;
    const headers = {
      'User-Agent': 'VLC/3.0.20 LibVLC/3.0.20',
      'Accept': '*/*',
      'Connection': 'keep-alive'
    };

    if (!isContinuousTs && req.headers.range) {
      headers['Range'] = req.headers.range;
    }

    const proxyReq = client.request(
      parsedUrl,
      {
        method: 'GET',
        headers,
        agent: isContinuousTs ? false : (isHttps ? httpsAgent : httpAgent),
        timeout: isSegment ? 35000 : 25000
      },
      (proxyRes) => {
        proxyReq.setTimeout(0);

        if ([301, 302, 303, 307, 308].includes(proxyRes.statusCode) && proxyRes.headers.location) {
          const nextUrl = new URL(proxyRes.headers.location, parsedUrl).toString();
          proxyRes.resume();
          return connectUpstream(nextUrl, redirectCount + 1, usedCachedRedirect);
        }

        const contentType = (proxyRes.headers['content-type'] || '').toLowerCase();
        const isM3u8 =
          !isSegment &&
          !isContinuousTs &&
          (parsedUrl.pathname.toLowerCase().endsWith('.m3u8') ||
            contentType.includes('mpegurl') ||
            contentType.includes('x-mpegurl'));

        // Se o redirect em cache expirou (4xx/5xx), invalida o cache e reautentica na URL original
        if (usedCachedRedirect && proxyRes.statusCode && proxyRes.statusCode >= 400) {
          m3u8RedirectCache.delete(originalUrlStr);
          proxyRes.resume();
          return connectUpstream(originalUrlStr, 0, false);
        }

        if (isM3u8 && proxyRes.statusCode === 200) {
          if (targetUrlStr !== originalUrlStr) {
            setCachedRedirect(originalUrlStr, targetUrlStr);
          }
          let body = '';
          proxyRes.setEncoding('utf8');
          proxyRes.on('data', (chunk) => {
            body += chunk;
          });
          proxyRes.on('end', () => {
            if (clientClosed) return;
            const rewritten = body
              .split(/\r?\n/)
              .map((line) => {
                const trimmed = line.trim();
                if (!trimmed || trimmed.startsWith('#')) return line;
                try {
                  const absUrl = new URL(trimmed, parsedUrl).toString();
                  const isSubM3u8 = absUrl.toLowerCase().split('?')[0].endsWith('.m3u8');
                  return `/api/proxy?url=${encodeURIComponent(absUrl)}${isSubM3u8 ? '' : '&segment=1'}`;
                } catch {
                  return line;
                }
              })
              .join('\n');

            res.writeHead(200, {
              'Content-Type': 'application/vnd.apple.mpegurl',
              'Access-Control-Allow-Origin': '*',
              'Cache-Control': 'no-cache, no-store, must-revalidate'
            });
            res.end(rewritten);
          });
          return;
        }

        if (proxyRes.statusCode && proxyRes.statusCode >= 400) {
          if (!headersSentToClient) {
            res.writeHead(proxyRes.statusCode, {
              'Content-Type': 'application/json',
              'Access-Control-Allow-Origin': '*'
            });
            res.end(JSON.stringify({ error: `HTTP ${proxyRes.statusCode}` }));
          } else if (isContinuousTs && !clientClosed && reconnectAttempts < 50) {
            reconnectAttempts++;
            proxyRes.resume();
            setTimeout(() => connectUpstream(originalUrlStr, 0, false), 300);
          } else {
            res.end();
          }
          return;
        }

        if (!headersSentToClient) {
          headersSentToClient = true;
          const responseHeaders = {
            'Access-Control-Allow-Origin': '*',
            'Access-Control-Allow-Headers': 'Range',
            'Access-Control-Expose-Headers': 'Content-Length, Content-Range',
            'Cache-Control': 'no-cache, no-store'
          };

          if (isContinuousTs) {
            responseHeaders['Content-Type'] = 'video/mp2t';
            responseHeaders['Connection'] = 'keep-alive';
          } else {
            if (proxyRes.headers['content-type']) {
              responseHeaders['Content-Type'] = proxyRes.headers['content-type'];
            } else if (parsedUrl.pathname.endsWith('.mp4')) {
              responseHeaders['Content-Type'] = 'video/mp4';
            } else {
              responseHeaders['Content-Type'] = 'video/mp2t';
            }

            if (proxyRes.headers['content-length']) {
              responseHeaders['Content-Length'] = proxyRes.headers['content-length'];
            }
            if (proxyRes.headers['content-range']) {
              responseHeaders['Content-Range'] = proxyRes.headers['content-range'];
            }
            if (proxyRes.headers['accept-ranges']) {
              responseHeaders['Accept-Ranges'] = proxyRes.headers['accept-ranges'];
            }
          }

          res.writeHead(proxyRes.statusCode || 200, responseHeaders);
        }

        if (isContinuousTs) {
          let chunkBytes = 0;
          proxyRes.on('data', (chunk) => {
            if (!clientClosed) {
              chunkBytes += chunk.length;
              res.write(chunk);
            }
          });

          proxyRes.on('end', () => {
            if (clientClosed) return;
            if (chunkBytes > 0) reconnectAttempts = 0;
            else reconnectAttempts++;

            if (reconnectAttempts < 80) {
              setTimeout(() => connectUpstream(originalUrlStr, 0, false), 80);
            } else {
              res.end();
            }
          });

          proxyRes.on('error', () => {
            if (clientClosed) return;
            reconnectAttempts++;
            if (reconnectAttempts < 80) {
              setTimeout(() => connectUpstream(originalUrlStr, 0, false), 250);
            } else {
              res.end();
            }
          });
        } else {
          proxyRes.pipe(res);
        }
      }
    );

    activeUpstreamReq = proxyReq;

    proxyReq.on('timeout', () => {
      proxyReq.destroy(new Error('Timeout ao conectar ao servidor de stream'));
    });

    proxyReq.on('error', (err) => {
      if (clientClosed) return;
      if (usedCachedRedirect && !headersSentToClient) {
        m3u8RedirectCache.delete(originalUrlStr);
        connectUpstream(originalUrlStr, 0, false);
        return;
      }
      if (isContinuousTs && headersSentToClient && reconnectAttempts < 50) {
        reconnectAttempts++;
        setTimeout(() => connectUpstream(originalUrlStr, 0, false), 300);
        return;
      }
      if (!headersSentToClient && !res.headersSent) {
        res.writeHead(502, {
          'Content-Type': 'application/json',
          'Access-Control-Allow-Origin': '*'
        });
        res.end(JSON.stringify({ error: `Falha ao conectar no stream: ${err.message}` }));
      } else {
        res.end();
      }
    });

    proxyReq.end();
  }

  const cachedFinal = !isSegment && !isContinuousTs ? getCachedRedirect(originalUrlStr) : null;
  if (cachedFinal) {
    connectUpstream(cachedFinal, 0, true);
  } else {
    connectUpstream(originalUrlStr, 0, false);
  }
}

module.exports = {
  proxyRequest
};
