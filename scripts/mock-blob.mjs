// Minimal stand-in for the Vercel Blob API, for testing the cloud version locally.
// Usage: node scripts/mock-blob.mjs 9400   (then VERCEL_BLOB_API_URL=http://localhost:9400)
//   MOCK_ACCESS=private  behave like a Private store (public uploads are refused)
// Accepts a read-write token, an OIDC token (+ x-vercel-blob-store-id header) or a presigned URL.
import http from 'node:http';
const port = Number(process.argv[2] || 9400);
const store = new Map(); // pathname -> { body, type, at }
const mpu = new Map(); // uploadId -> { pathname, parts: Map<number, Buffer>, type }
const base = `http://localhost:${port}`;
const meta = (p, o) => ({
  url: `${base}/b/${p}`,
  downloadUrl: `${base}/b/${p}?download=1`,
  pathname: p,
  contentType: o.type,
  contentDisposition: `inline; filename="${p.split('/').pop()}"`,
  size: o.body.length,
  uploadedAt: o.at,
  cacheControl: 'public, max-age=60',
});
const cors = { 'access-control-allow-origin': '*', 'access-control-allow-headers': '*', 'access-control-allow-methods': 'GET,PUT,POST,DELETE,OPTIONS', 'access-control-expose-headers': '*' };
const json = (res, code, obj) => (res.writeHead(code, { 'content-type': 'application/json', ...cors }), res.end(JSON.stringify(obj)));
const read = (req) =>
  new Promise((r) => {
    const c = [];
    req.on('data', (d) => c.push(d));
    req.on('end', () => r(Buffer.concat(c)));
  });
const STORE_ACCESS = process.env.MOCK_ACCESS === 'private' ? 'private' : 'public';
const b64u = (o) => Buffer.from(JSON.stringify(o)).toString('base64url');
const authKind = (req, u) =>
  u.searchParams.get('vercel-blob-delegation')
    ? 'presigned'
    : !/^Bearer .+/.test(req.headers.authorization ?? '')
      ? null
      : req.headers.authorization.startsWith('Bearer vercel_blob_rw_')
        ? 'read-write'
        : 'oidc';
const wrongAccess = (req) => {
  const a = req.headers['x-vercel-blob-access'];
  return a && a !== STORE_ACCESS ? `Cannot use ${a} access on a ${STORE_ACCESS} store.` : null;
};
export const log = [];
http
  .createServer(async (req, res) => {
    const u = new URL(req.url, base);
    if (req.method === 'OPTIONS') return (res.writeHead(204, cors), res.end());
    if (u.pathname.startsWith('/b/')) {
      const o = store.get(decodeURIComponent(u.pathname.slice(3)));
      if (!o) return (res.writeHead(404, cors), res.end('not found'));
      res.writeHead(200, { 'content-type': o.type, ...cors });
      return res.end(o.body);
    }
    const kind = authKind(req, u);
    if (!kind) return json(res, 403, { error: { code: 'forbidden', message: 'no token' } });
    if (kind === 'oidc' && !req.headers['x-vercel-blob-store-id']) return json(res, 403, { error: { code: 'forbidden', message: 'OIDC without store id' } });
    const body = await read(req);
    console.log(`[${kind}]`, req.method, u.pathname + (u.searchParams.get('pathname') ? `?pathname=${u.searchParams.get('pathname')}` : ''), body.length, 'bytes');
    if (u.pathname === '/signed-token' && req.method === 'POST') {
      const b = JSON.parse(body.toString() || '{}');
      const validUntil = b.validUntil ?? Date.now() + 3600_000;
      return json(res, 200, {
        delegationToken: `${b64u({ storeId: 'teststore', pathname: b.pathname ?? '*', operations: b.operations ?? ['get'], validUntil, maximumSizeInBytes: b.maximumSizeInBytes })}.mocksig`,
        clientSigningToken: 'mock-signing-key',
        validUntil,
      });
    }
    const bad = (u.pathname === '/' && req.method === 'PUT') || (u.pathname === '/mpu' && req.headers['x-mpu-action'] === 'create') ? wrongAccess(req) : null;
    if (bad) return json(res, 400, { error: { code: 'bad_request', message: bad } });
    if (u.pathname === '/' && req.method === 'PUT') {
      const p = u.searchParams.get('pathname');
      const o = { body, type: req.headers['x-content-type'] || 'application/octet-stream', at: new Date().toISOString() };
      store.set(p, o);
      return json(res, 200, meta(p, o));
    }
    if (u.pathname === '/' && req.method === 'GET') {
      let p = u.searchParams.get('url');
      if (p.startsWith(base)) p = p.slice(base.length + 3);
      const o = store.get(p);
      return o ? json(res, 200, meta(p, o)) : json(res, 404, { error: { code: 'not_found', message: 'The requested blob does not exist' } });
    }
    if (u.pathname === '/delete') {
      for (let x of JSON.parse(body.toString()).urls) store.delete(x.startsWith(base) ? x.slice(base.length + 3) : x);
      return json(res, 200, {});
    }
    if (u.pathname === '/mpu') {
      const action = req.headers['x-mpu-action'];
      const p = u.searchParams.get('pathname');
      if (action === 'create') {
        const id = Math.random().toString(36).slice(2);
        mpu.set(id, { pathname: p, parts: new Map(), type: req.headers['x-content-type'] || 'application/octet-stream' });
        return json(res, 200, { key: p, uploadId: id });
      }
      const up = mpu.get(req.headers['x-mpu-upload-id']);
      if (!up) return json(res, 404, { error: { code: 'not_found', message: 'no upload' } });
      if (action === 'upload') {
        const n = Number(req.headers['x-mpu-part-number']);
        up.parts.set(n, body);
        return json(res, 200, { etag: `e${n}` });
      }
      if (action === 'complete') {
        const parts = JSON.parse(body.toString()).sort((a, b) => a.partNumber - b.partNumber);
        const o = { body: Buffer.concat(parts.map((x) => up.parts.get(x.partNumber))), type: up.type, at: new Date().toISOString() };
        store.set(up.pathname, o);
        return json(res, 200, meta(up.pathname, o));
      }
    }
    if (u.pathname === '/list') return json(res, 200, { blobs: [...store].map(([p, o]) => meta(p, o)), hasMore: false });
    json(res, 400, { error: { code: 'unknown_error', message: `mock: unsupported ${req.method} ${u.pathname}` } });
  })
  .listen(port, '127.0.0.1', () => console.log(`mock blob on ${base}`));
