// البوابة الأمامية على منفذ البرنامج (3000): تستقبل HTTP العادي و HTTPS المشفّر على نفس المنفذ
// (أجهزة ZKTeco الحديثة مثل SpeedFace ترسل مشفّرًا) وتمرر الطلبات للسيرفر الداخلي مع عنوان IP الحقيقي.
// الشهادة ذاتية التوقيع تُنشأ مرة واحدة لكل جهاز بلا أي مكتبات خارجية.
'use strict';
const net = require('net');
const tls = require('tls');
const http = require('http');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

// ===== ترميز DER بسيط لإنشاء شهادة X.509 =====
function derLen(n) {
  if (n < 0x80) return Buffer.from([n]);
  const bytes = [];
  while (n > 0) { bytes.unshift(n & 0xff); n >>= 8; }
  return Buffer.from([0x80 | bytes.length, ...bytes]);
}
function der(tag, ...parts) {
  const body = Buffer.concat(parts);
  return Buffer.concat([Buffer.from([tag]), derLen(body.length), body]);
}
const seq = (...p) => der(0x30, ...p);
function derInt(buf) {
  let b = Buffer.from(buf);
  while (b.length > 1 && b[0] === 0 && !(b[1] & 0x80)) b = b.subarray(1);
  if (b[0] & 0x80) b = Buffer.concat([Buffer.from([0]), b]);
  return der(0x02, b);
}
const OID_SHA256_RSA = Buffer.from('06092a864886f70d01010b', 'hex');
const OID_CN = Buffer.from('0603550403', 'hex');
const NULL = Buffer.from('0500', 'hex');
function utcTime(d) {
  const p = (n) => String(n).padStart(2, '0');
  const s = `${p(d.getUTCFullYear() % 100)}${p(d.getUTCMonth() + 1)}${p(d.getUTCDate())}${p(d.getUTCHours())}${p(d.getUTCMinutes())}${p(d.getUTCSeconds())}Z`;
  return der(0x17, Buffer.from(s, 'ascii'));
}
const name = (cn) => seq(der(0x31, seq(OID_CN, der(0x0c, Buffer.from(cn, 'utf8')))));

/** شهادة ذاتية التوقيع (RSA-2048 / SHA-256) صالحة حتى 2049 */
function selfSignedCert(cn = 'ADAMAS') {
  const { privateKey, publicKey } = crypto.generateKeyPairSync('rsa', { modulusLength: 2048 });
  const spki = publicKey.export({ type: 'spki', format: 'der' });
  const alg = seq(OID_SHA256_RSA, NULL);
  const tbs = seq(
    der(0xa0, derInt(Buffer.from([2]))), // v3
    derInt(crypto.randomBytes(12)),
    alg,
    name(cn),
    seq(utcTime(new Date(Date.now() - 86400_000)), utcTime(new Date(Date.UTC(2049, 11, 31, 23, 59, 59)))),
    name(cn),
    spki,
  );
  const sig = crypto.sign('sha256', tbs, privateKey);
  const certDer = seq(tbs, alg, der(0x03, Buffer.from([0]), sig));
  const b64 = certDer.toString('base64').match(/.{1,64}/g).join('\n');
  return {
    key: privateKey.export({ type: 'pkcs8', format: 'pem' }),
    cert: `-----BEGIN CERTIFICATE-----\n${b64}\n-----END CERTIFICATE-----\n`,
  };
}

/** تحميل الشهادة من مجلد البيانات أو إنشاؤها أول مرة */
function loadOrCreateCert(dir) {
  const keyFile = path.join(dir, 'device-tls.key');
  const certFile = path.join(dir, 'device-tls.crt');
  try {
    return { key: fs.readFileSync(keyFile), cert: fs.readFileSync(certFile) };
  } catch {
    const c = selfSignedCert();
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(keyFile, c.key);
    fs.writeFileSync(certFile, c.cert);
    return c;
  }
}

/** منفذ داخلي متاح على 127.0.0.1 */
function freePort() {
  return new Promise((resolve, reject) => {
    const s = net.createServer();
    s.unref();
    s.on('error', reject);
    s.listen(0, '127.0.0.1', () => { const { port } = s.address(); s.close(() => resolve(port)); });
  });
}

const HOP = new Set(['connection', 'keep-alive', 'proxy-connection', 'transfer-encoding', 'upgrade', 'te', 'trailer']);

/**
 * يبدأ البوابة على host:port ويحوّل كل الطلبات إلى 127.0.0.1:targetPort.
 * أول بايت 0x16 = بداية اتصال TLS → فك التشفير ثم نفس المعالجة.
 */
function startFront({ port, host = '0.0.0.0', targetPort, certDir, log = () => {} }) {
  const secureContext = tls.createSecureContext({ ...loadOrCreateCert(certDir), minVersion: 'TLSv1' });

  const proxy = http.createServer((req, res) => {
    const headers = {};
    for (const [k, v] of Object.entries(req.headers)) if (!HOP.has(k)) headers[k] = v;
    // عنوان المرسل الحقيقي — نستبدل أي قيمة واردة من العميل
    headers['x-forwarded-for'] = String(req.socket.remoteAddress || '').replace(/^::ffff:/, '');
    headers['x-forwarded-proto'] = req.socket.encrypted ? 'https' : 'http';
    const up = http.request({ host: '127.0.0.1', port: targetPort, method: req.method, path: req.url, headers }, (r) => {
      const raw = [];
      for (let i = 0; i < r.rawHeaders.length; i += 2) {
        if (!HOP.has(r.rawHeaders[i].toLowerCase())) raw.push(r.rawHeaders[i], r.rawHeaders[i + 1]);
      }
      res.writeHead(r.statusCode || 502, r.statusMessage, raw);
      r.pipe(res);
    });
    up.on('error', () => {
      if (!res.headersSent) res.writeHead(503, { 'Content-Type': 'text/plain; charset=utf-8' });
      res.end('Service starting');
    });
    req.pipe(up);
  });
  proxy.keepAliveTimeout = 65_000;

  const front = net.createServer((sock) => {
    sock.on('error', () => {});
    sock.once('data', (chunk) => {
      sock.pause();
      if (chunk[0] === 0x16) {
        // TLSSocket يقرأ البيانات المؤجلة من المقبس بنفسه ثم يتولى القراءة — لا نستأنف المقبس الخام
        sock.unshift(chunk);
        const t = new tls.TLSSocket(sock, { isServer: true, secureContext });
        t.on('error', (e) => { log(`tls ${sock.remoteAddress}: ${e.message}`); t.destroy(); });
        proxy.emit('connection', t);
      } else {
        // HTTP عادي: نسلّم الاتصال لخادم HTTP ثم نمرر أول دفعة بيانات قرأناها
        proxy.emit('connection', sock);
        sock.emit('data', chunk);
        sock.resume();
      }
    });
  });

  return new Promise((resolve, reject) => {
    front.once('error', reject);
    front.listen(port, host, () => { front.removeListener('error', reject); resolve(front); });
  });
}

module.exports = { startFront, freePort, selfSignedCert, loadOrCreateCert };
