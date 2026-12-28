// Sends every case in cases.mjs with axios and with axo to the same local server, and compares the
// bytes each one put on the wire and what each one handed back.
//
//   node run.mjs [--only text] [--verbose]
import { execFileSync, spawn } from 'node:child_process';
import { mkdtempSync, openAsBlob, readFileSync, rmSync, writeFileSync } from 'node:fs';
import http from 'node:http';
import http2 from 'node:http2';
import https from 'node:https';
import net from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Readable } from 'node:stream';
import { fileURLToPath } from 'node:url';
import axios from 'axios';
import cases from './cases.mjs';

const binary = process.env.AXO_CONFORMANCE ?? fileURLToPath(new URL('./axo-conformance', import.meta.url));
const args = process.argv.slice(2);
const only = args.includes('--only') ? args[args.indexOf('--only') + 1] : '';
const verbose = args.includes('--verbose');

const scratch = mkdtempSync(join(tmpdir(), 'axo-'));
process.on('exit', () => rmSync(scratch, { recursive: true, force: true }));

/** Certificates made for this run: an authority, and servers it signed. */
function certificates() {
  const openssl = (...a) => execFileSync('openssl', a, { cwd: scratch, stdio: ['ignore', 'pipe', 'ignore'] });
  openssl('req', '-x509', '-newkey', 'ec', '-pkeyopt', 'ec_paramgen_curve:P-256', '-nodes', '-keyout', 'ca.key', '-out', 'ca.pem',
    '-days', '2', '-subj', '/CN=axo test authority', '-addext', 'basicConstraints=critical,CA:TRUE', '-addext', 'keyUsage=critical,keyCertSign,cRLSign');
  const signed = (name, names) => {
    writeFileSync(join(scratch, `${name}.ext`), `subjectAltName=${names}\nbasicConstraints=CA:FALSE\nkeyUsage=digitalSignature\nextendedKeyUsage=serverAuth\n`);
    openssl('req', '-newkey', 'ec', '-pkeyopt', 'ec_paramgen_curve:P-256', '-nodes', '-keyout', `${name}.key`, '-out', `${name}.csr`, '-subj', `/CN=${name}`);
    openssl('x509', '-req', '-in', `${name}.csr`, '-CA', 'ca.pem', '-CAkey', 'ca.key', '-CAcreateserial', '-out', `${name}.pem`, '-days', '2', '-extfile', `${name}.ext`);
    return { key: readFileSync(join(scratch, `${name}.key`)), cert: readFileSync(join(scratch, `${name}.pem`)) };
  };
  return { ca: readFileSync(join(scratch, 'ca.pem'), 'utf8'), good: signed('good', 'DNS:localhost,IP:127.0.0.1'), other: signed('other', 'DNS:elsewhere.test') };
}
const certs = certificates();

/** A proxy that writes down what it is asked for. `refuse` is the status it answers everything with. */
async function serveProxy({ refuse, secure } = {}, seen = []) {
  const handler = (req, res) => {
    // Programs that look for open ports ask for a bare path, which no client of a proxy does.
    if (!URL.canParse(req.url)) return res.writeHead(400).end();
    seen.push({ proxy: req.url, method: req.method, headers: { host: req.headers.host, authorization: req.headers['proxy-authorization'] ?? null } });
    if (refuse) { res.sendDate = false; return res.writeHead(refuse, { 'X-Proxy': 'no' }).end('refused'); }
    const to = new URL(req.url);
    const { 'proxy-authorization': _, ...headers } = req.headers;
    const onward = http.request({ host: to.hostname === 'far.test' ? '127.0.0.1' : to.hostname, port: to.port, method: req.method, path: to.pathname + to.search, headers }, (r) => {
      res.sendDate = false;
      res.writeHead(r.statusCode, r.statusMessage, r.headers);
      r.pipe(res);
    });
    onward.on('error', () => res.destroy());
    req.pipe(onward);
  };
  const server = secure ? https.createServer(certs.good, handler) : http.createServer(handler);
  const sockets = new Set();
  server.on('connect', (req, socket) => {
    sockets.add(socket);
    socket.on('error', () => {});
    seen.push({ proxy: req.url, method: 'CONNECT', headers: { host: req.headers.host, authorization: req.headers['proxy-authorization'] ?? null } });
    if (refuse) return socket.end(`HTTP/1.1 ${refuse} No Way\r\nX-Proxy: no\r\nContent-Length: 7\r\n\r\nrefused`);
    const [host, port] = req.url.split(':');
    const onward = net.connect(port, host === 'far.test' ? '127.0.0.1' : host, () => {
      socket.write('HTTP/1.1 200 Connection established\r\n\r\n');
      onward.pipe(socket);
      socket.pipe(onward);
    });
    sockets.add(onward);
    onward.on('error', () => socket.destroy());
  });
  await new Promise((ready) => server.listen(0, '127.0.0.1', ready));
  return { port: server.address().port, close: () => { for (const s of sockets) s.destroy(); server.closeAllConnections(); server.close(); } };
}

/** A server with its own case: it answers with the case's replies in order and records the requests. */
let sockets = 0;
async function serve(test) {
  const replies = test.compressed
    ? [{ headers: { 'Content-Encoding': test.compressed.type }, body: Buffer.from(test.compressed.body, 'base64') }]
    : [test.reply ?? {}].flat();
  const seen = [];
  const handler = (req, res) => {
    const chunks = [];
    const answer = () => {
      const reply = replies[Math.min(seen.length, replies.length - 1)];
      seen.push({ method: req.method, target: req.url, headers: req.rawHeaders, body: Buffer.concat(chunks) });
      if (reply.drop) return version2 ? req.stream.session.destroy() : req.socket.destroy();
      if (reply.reset !== undefined) return req.stream.close(reply.reset);
      if (reply.raw) return req.socket.end(Buffer.from(reply.raw, 'latin1'));
      setTimeout(async () => {
        const body = reply.body ?? '';
        res.sendDate = false;
        const headers = JSON.parse(JSON.stringify(reply.headers ?? {}).replaceAll('@base', base).replaceAll('@other', other).replaceAll('@host', base.split('//')[1]));
        if (reply.reason) res.statusMessage = reply.reason;
        if (reply.leave) req.stream.session.goaway();
        for (let i = 0; i < (reply.early ?? 0); i++) { if (version2) res.writeEarlyHints({ link: '</a.css>; rel=preload' }); else res.writeProcessing(); }
        res.writeHead(reply.status ?? 200, headers);
        if (reply.pieces) {
          for (const piece of reply.pieces) { res.write(piece); await new Promise((r) => setTimeout(r, reply.gap ?? 5)); }
          return res.end();
        }
        if (reply.breaks) { res.write(body); setTimeout(() => req.stream.close(reply.breaks), 30); }
        else if (reply.stall) res.write(body);
        else if (reply.cut) { res.write(body); setTimeout(() => res.destroy(), 20); } else res.end(body);
      }, reply.delay ?? 0);
    };
    if (replies[0].deaf) return answer();
    req.on('data', (c) => chunks.push(c));
    req.on('error', () => {});
    req.on('end', answer);
  };
  const secure = ['https', 'https-other', 'http2s'].includes(test.server);
  const version2 = test.server === 'http2' || test.server === 'http2s';
  const server = version2 ? (secure ? http2.createSecureServer(certs.good, handler) : http2.createServer(handler))
    : secure ? https.createServer(test.server === 'https' ? certs.good : certs.other, handler) : http.createServer(handler);
  let connections = 0;
  server.on(secure ? 'secureConnection' : 'connection', () => { connections++; });
  const sessions = new Set();
  if (version2) {
    server.on('session', (s) => { sessions.add(s); s.on('error', () => {}); s.on('close', () => sessions.delete(s)); });
    server.on('stream', (s) => s.on('error', () => {}));
    server.on('sessionError', () => {});
  }
  const socket = join(scratch, `${++sockets}.sock`);
  await new Promise((ready) => (test.server === 'unix' ? server.listen(socket, ready) : server.listen(0, '127.0.0.1', ready)));
  const port = test.server === 'unix' ? 65000 : server.address().port;
  const base = `${secure ? 'https' : 'http'}://127.0.0.1:${port}`;
  // The same server under another name, for redirects to another host.
  const other = `${secure ? 'https' : 'http'}://localhost:${port}`;
  const proxied = [];
  const proxy = test.proxy ? await serveProxy(test.proxy === true ? {} : test.proxy, proxied) : null;
  return {
    base, port, socket, seen, proxied, proxy: proxy?.port,
    connections: () => connections,
    close: () => { proxy?.close(); for (const s of sessions) s.destroy(); server.closeAllConnections?.(); server.close(); },
  };
}

const statuses = { any: () => true, below500: (s) => s < 500, only404: (s) => s === 404 };

async function fromJson(config = {}, events = {}) {
  const c = { ...config };
  const d = c.data;
  if (d?.['@file']) c.data = await openAsBlob(d['@file']);
  if (d?.['@source']) c.data = Readable.from(d['@source'].split(' ').map((w) => Buffer.from(w)), { objectMode: false });
  if (c.ca && c.httpVersion === 2) { c.http2Options = { ...c.http2Options, ca: c.ca }; delete c.ca; }
  if (c.ca) { c.httpsAgent = new https.Agent({ ca: c.ca, keepAlive: true, ...(c.servername && { servername: c.servername }) }); delete c.ca; delete c.servername; }
  if (c.lookup) c.lookup = (host, options, done) => (options.all ? done(null, [{ address: '127.0.0.1', family: 4 }]) : done(null, '127.0.0.1', 4));
  if (c.beforeRedirect === 'stop') c.beforeRedirect = () => stop('redirect refused');
  else if (c.beforeRedirect) c.beforeRedirect = (options, response, request) => { options.headers['X-Redirect'] = `${response.statusCode} ${options.method} ${request.url} ${response.headers['x-kind'] ?? '-'}`; };
  if (events.wanted) {
    c.onUploadProgress = (e) => { events.upload = e; };
    c.onDownloadProgress = (e) => { events.download = e; };
  }
  if (d?.['@search']) c.data = new URLSearchParams(d['@search']);
  if (d?.['@bytes'] !== undefined) c.data = Buffer.from(d['@bytes']);
  if (d?.['@form']) {
    c.data = new FormData();
    for (const [name, value, filename, type, path] of d['@form']) {
      if (path) c.data.append(name, await openAsBlob(path, { type }), filename);
      else if (filename) c.data.append(name, new Blob([value], { type }), filename);
      else c.data.append(name, value);
    }
  }
  if (c.verb) { c.method = c.verb; delete c.verb; }
  if (c.methodHeaders) { c.headers = { ...c.headers, ...c.methodHeaders }; delete c.methodHeaders; }
  if (c.parseReviver) c.parseReviver = (key, value) => (key === 'drop' ? undefined : key === 'n' ? value + 1 : value);
  for (const name of ['paramsSerializer', 'formSerializer']) {
    if (c[name]?.encode) c[name] = { ...c[name], encode: (s) => String(s).toUpperCase().replaceAll(' ', '~') };
    if (c[name]?.visitor) c[name] = { ...c[name], visitor: visit };
  }
  if (c.validateStatus) c.validateStatus = statuses[c.validateStatus];
  if (c.transformRequest) c.transformRequest = [(data, h) => { h.set('X-Transformed', 'yes'); return typeof data === 'string' ? data.toUpperCase() : data; }];
  if (c.transformResponse) c.transformResponse = [(data, h, status) => `[${status} ${h.get('x-kind') ?? '-'}] ${data}`];
  return c;
}

function visit(value, key, path, helpers) {
  if (key === 'skip') return false;
  if (key === 'list') { this.append('list', JSON.stringify(value)); return false; }
  if (key === 'deep' && path) return true;
  return helpers.defaultVisitor.call(this, value, key, path);
}

const stop = (message) => { throw new axios.AxiosError(message, 'ERR_CANCELED'); };
const mark = (name) => (c) => { c.headers.set('X-Order', (c.headers.get('X-Order') ?? '') + name); return c; };
const requestSteps = {
  a: [mark('a')], b: [mark('b')], fail: [() => stop('stopped by request')],
  url: [(c) => { c.url = '/changed'; return c; }],
  'sync-a': [mark('a'), null, { synchronous: true }], 'sync-fail': [() => stop('stopped by request'), null, { synchronous: true }],
  'sync-recover': [() => stop('stopped by request'), () => ({}), { synchronous: true }],
  recover: [() => stop('stopped by request'), (e) => { e.message += '!'; throw e; }, { synchronous: true }],
  'a-on-get': [mark('a'), null, { runWhen: (c) => c.method === 'get' }],
};
const suffix = (name) => (r) => { r.statusText += name; return r; };
const responseSteps = {
  a: [suffix('a')], b: [suffix('b')], fail: [() => stop('stopped by response')],
  pass: [null, (e) => { e.message += '!'; throw e; }],
  recover: [null, (e) => { if (e.response) return e.response; throw e; }],
};

async function withAxios(test) {
  const events = { wanted: test.progress };
  const api = axios.create(await fromJson(test.create));
  for (const name of test.interceptors?.request ?? []) {
    if (name === 'ejected') api.interceptors.request.eject(api.interceptors.request.use(mark('a')));
    else api.interceptors.request.use(...requestSteps[name]);
  }
  for (const name of test.interceptors?.response ?? []) api.interceptors.response.use(...responseSteps[name]);
  const drain = async (stream) => {
    const chunks = [];
    try { for await (const chunk of stream) chunks.push(Buffer.from(chunk)); } catch (e) { return { '@stream': Buffer.concat(chunks).toString(), error: e.code }; }
    return { '@stream': Buffer.concat(chunks).toString() };
  };
  const show = async (r) => ({
    status: r.status,
    // HTTP/2 has no reason phrase, and a `str` is never undefined.
    statusText: r.statusText ?? '',
    headers: { ...r.headers.toJSON?.() ?? r.headers },
    data: Buffer.isBuffer(r.data) ? { '@hex': r.data.toString('hex') } : r.data instanceof Readable ? await drain(r.data) : (r.data ?? null),
    // Not part of axios's API, so it is compared without the credentials, and only where Node has it.
    url: r.request?.res?.responseUrl?.replace(/\/\/[^/@]*@/, '//') ?? null,
  });
  const c = await fromJson(test.config, events);
  if (test.abort !== undefined) {
    const stopper = new AbortController();
    c.signal = stopper.signal;
    if (test.abort === 0) stopper.abort(); else setTimeout(() => stopper.abort(), test.abort);
  }
  const url = c.url ?? '';
  const call = test.call ?? 'request';
  if (call === 'pipe') {
    try {
      const from = await api.get(url, { ...c, responseType: 'stream' });
      return { response: await show(await api.post(`${url}/copy`, from.data, c)) };
    } catch (e) { return { error: { code: e.code, message: e.message } }; }
  }
  const send = () => (['post', 'put', 'patch', 'query', 'postForm', 'putForm', 'patchForm'].includes(call)
    ? api[call](url, c.data, c)
    : call === 'request' ? api.request(c) : api[call](url, c));
  const last = (e) => (e ? { loaded: e.loaded, total: e.total ?? null, progress: e.progress ?? null } : null);
  const told = () => (test.progress ? { progress: { upload: last(events.upload), download: last(events.download) } } : {});
  try {
    if (call === 'getUri') return { uri: api.getUri(c) };
    // Node takes a connection back a moment after the response is complete.
    for (let i = 1; i < (test.times ?? 1); i++) { await send(); await new Promise((r) => setTimeout(r, 20)); }
    const response = await show(await send());
    await new Promise(setImmediate);
    return { response, ...told() };
  } catch (e) {
    return { error: { code: e.code ?? null, message: e.message, ...(e.response && { response: await show(e.response) }) }, ...(test.json && { json: JSON.parse(JSON.stringify(e)) }), ...told() };
  }
}

function withAxo(test) {
  return new Promise((done) => {
    const child = spawn(binary, { stdio: ['pipe', 'pipe', 'pipe'], env: { ...process.env, ...test.env } });
    let out = '';
    let err = '';
    const timer = setTimeout(() => child.kill('SIGKILL'), 5000);
    child.stdout.on('data', (d) => { out += d; });
    child.stderr.on('data', (d) => { err += d; });
    child.on('close', () => {
      clearTimeout(timer);
      try {
        const result = JSON.parse(out);
        if (test.progress) {
          const events = { upload: null, download: null };
          for (const line of err.trim().split('\n').filter(Boolean)) {
            const { event, ...rest } = JSON.parse(line);
            events[event] = rest;
          }
          result.progress = events;
        }
        done(result);
      } catch { done({ crash: err || out || 'no output' }); }
    });
    child.stdin.end(JSON.stringify(test));
  });
}

/** What was sent, without what is allowed to differ: see "What is not compared" in the README. */
function wire(request) {
  const headers = {};
  for (let i = 0; i < request.headers.length; i += 2) {
    const name = request.headers[i].toLowerCase();
    (headers[name] ??= []).push(request.headers[i + 1]);
  }
  if (headers['user-agent']) headers['user-agent'] = headers['user-agent'].map((v) => v.replace(/^(axios|axo)\/[\d.]+$/, '<client>'));
  let body = request.body.toString('latin1');
  const boundary = /boundary=(.+)$/.exec(headers['content-type']?.[0] ?? '')?.[1];
  if (boundary) {
    // The boundary is chosen by the client, and the length follows from it.
    const shorter = (body.split(boundary).length - 1) * boundary.length;
    body = body.replaceAll(boundary, '<boundary>');
    headers['content-type'] = [headers['content-type'][0].replace(boundary, '<boundary>')];
    if (headers['content-length']) headers['content-length'] = [String(headers['content-length'][0] - shorter)];
  }
  return { method: request.method, target: request.target, headers: Object.fromEntries(Object.entries(headers).sort()), body };
}

async function observe(test, client) {
  const server = await serve(test);
  try {
    const host = server.base.split('//')[1];
    const file = join(scratch, `${++sockets}.txt`);
    if (test.file !== undefined) writeFileSync(file, test.file);
    const filled = JSON.parse(JSON.stringify(test).replaceAll('@base', server.base).replaceAll('@host', host).replaceAll('@port', server.port)
      .replaceAll('"@proxyport"', server.proxy).replaceAll('@proxy', `127.0.0.1:${server.proxy}`).replaceAll('@socket', server.socket)
      .replaceAll('@upload', file).replaceAll('@authority', JSON.stringify(certs.ca).slice(1, -1)));
    const before = { ...process.env };
    if (client === withAxios) Object.assign(process.env, filled.env);
    const start = Date.now();
    // Some failures of HTTP/2 never reach the caller of axios.
    let bell;
    const result = await Promise.race([client(filled), new Promise((r) => { bell = setTimeout(r, 6000, { hangs: true }); })]);
    clearTimeout(bell);
    const took = Date.now() - start;
    if (client === withAxios) for (const name of Object.keys(filled.env ?? {})) { if (name in before) process.env[name] = before[name]; else delete process.env[name]; }
    const seen = { sent: server.seen.map(wire), connections: server.connections(), ...result };
    if (test.proxy) seen.proxied = server.proxied;
    if (test.atLeast) seen.slowEnough = took >= test.atLeast;
    if (seen.json) {
      // A config holds many more things, most of them axios's own.
      const { message, name, code, status, response, config: c = {} } = seen.json;
      const { url, method, baseURL, params, data, auth, timeout, redact, headers = {} } = c;
      for (const h of ['User-Agent', 'Accept-Encoding', 'Content-Length']) delete headers[h];
      seen.json = { message, name, code, status, response, config: { url, method, baseURL, params, data, auth, timeout, redact, headers } };
    }
    // Advice about Node's own flags.
    if (seen.error?.message) seen.error.message = seen.error.message.replace(/; if the root CA is installed locally, .*$/, '');
    if (test.anyMessage && seen.error) delete seen.error.message;
    if (test.anyConnections) delete seen.connections;
    if (test.anySent) delete seen.sent;
    return JSON.parse(JSON.stringify(seen).replaceAll(server.base, '@base').replaceAll(host, '@host').replaceAll(`localhost:${server.port}`, '@other')
      .replaceAll(`127.0.0.1:${server.proxy}`, '@proxy').replaceAll(`:${server.port}`, ':@port').replaceAll(server.socket, '@socket'));
  } finally { server.close(); }
}

const sorted = (v) => (v && typeof v === 'object' && !Array.isArray(v)
  ? Object.fromEntries(Object.keys(v).sort().map((k) => [k, sorted(v[k])]))
  : Array.isArray(v) ? v.map(sorted) : v);

/** The paths at which two results differ. */
function differences(a, b, path = '') {
  if (path.endsWith('response.url') && a === null) return [];
  if (JSON.stringify(sorted(a)) === JSON.stringify(sorted(b))) return [];
  if (a && b && typeof a === 'object' && typeof b === 'object') {
    return [...new Set([...Object.keys(a), ...Object.keys(b)])].flatMap((k) => differences(a[k], b[k], `${path}.${k}`));
  }
  return [`${path.slice(1)}\n      axios ${JSON.stringify(a)}\n      axo   ${JSON.stringify(b)}`];
}

const names = new Set();
for (const test of cases) {
  if (names.has(test.name)) throw new Error(`two cases are named "${test.name}"`);
  names.add(test.name);
}
const chosen = cases.filter((test) => test.name.includes(only));
if (!chosen.length) throw new Error(`no case matches "${only}"`);

// axios reads the environment of this process, so the cases that change it have it to themselves.
const results = new Array(chosen.length);
const alone = chosen.map((test, i) => i).filter((i) => chosen[i].env);
const together = chosen.map((test, i) => i).filter((i) => !chosen[i].env);
const work = async (queue) => {
  while (queue.length) {
    const i = queue.shift();
    const [theirs, ours] = [await observe(chosen[i], withAxios), await observe(chosen[i], withAxo)];
    results[i] = { theirs, found: differences(theirs, ours) };
  }
};
await Promise.all(Array.from({ length: 8 }, () => work(together)));
await work(alone);

const count = { same: 0, known: 0, wrong: 0 };
results.forEach(({ theirs, found }, i) => {
  const { name, known } = chosen[i];
  if (!found.length && !known) {
    count.same++;
    if (verbose) console.log(`✓ ${name}\n    ${JSON.stringify(theirs)}`);
  } else if (found.length && known) {
    count.known++;
    console.log(`~ ${name}: ${known}`);
  } else {
    count.wrong++;
    console.log(`✗ ${name}\n    ${found.join('\n    ') || 'marked as a known difference, but there is none'}`);
  }
});
console.log(`${count.same} of ${chosen.length} cases behave like axios ${axios.VERSION}, ${count.known} differ for a known reason, ${count.wrong} are wrong`);
process.exitCode = count.wrong ? 1 : 0;

if (!only) {
  const claim = `**${count.same} of ${chosen.length} cases** give the same result as axios ${axios.VERSION}`;
  if (!readFileSync(new URL('../README.md', import.meta.url), 'utf8').includes(claim)) {
    console.log(`The README must say: ${claim}`);
    process.exitCode = 1;
  }
}
