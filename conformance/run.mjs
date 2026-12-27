// Sends every case in cases.mjs with axios and with axo to the same local server, and compares the
// bytes each one put on the wire and what each one handed back.
//
//   node run.mjs [--only text] [--verbose]
import { spawn } from 'node:child_process';
import { readFileSync } from 'node:fs';
import http from 'node:http';
import { fileURLToPath } from 'node:url';
import axios from 'axios';
import cases from './cases.mjs';

const binary = process.env.AXO_CONFORMANCE ?? fileURLToPath(new URL('./axo-conformance', import.meta.url));
const args = process.argv.slice(2);
const only = args.includes('--only') ? args[args.indexOf('--only') + 1] : '';
const verbose = args.includes('--verbose');

/** A server with its own case: it answers with the case's replies in order and records the requests. */
async function serve(test) {
  const replies = test.compressed
    ? [{ headers: { 'Content-Encoding': test.compressed.type }, body: Buffer.from(test.compressed.body, 'base64') }]
    : [test.reply ?? {}].flat();
  const seen = [];
  const server = http.createServer((req, res) => {
    const chunks = [];
    req.on('data', (c) => chunks.push(c));
    req.on('error', () => {});
    req.on('end', () => {
      const reply = replies[Math.min(seen.length, replies.length - 1)];
      seen.push({ method: req.method, target: req.url, headers: req.rawHeaders, body: Buffer.concat(chunks) });
      if (reply.drop) return req.socket.destroy();
      setTimeout(() => {
        const body = reply.body ?? '';
        res.sendDate = false;
        const headers = JSON.parse(JSON.stringify(reply.headers ?? {}).replaceAll('@base', base).replaceAll('@other', other).replaceAll('@host', base.slice(7)));
        if (reply.reason) res.statusMessage = reply.reason;
        res.writeHead(reply.status ?? 200, headers);
        if (reply.stall) res.write(body);
        else if (reply.cut) { res.write(body); setTimeout(() => res.destroy(), 20); } else res.end(body);
      }, reply.delay ?? 0);
    });
  });
  await new Promise((ready) => server.listen(0, '127.0.0.1', ready));
  const { port } = server.address();
  const base = `http://127.0.0.1:${port}`;
  // The same server under another name, for redirects to another host.
  const other = `http://localhost:${port}`;
  return { base, seen, close: () => { server.closeAllConnections(); server.close(); } };
}

const statuses = { any: () => true, below500: (s) => s < 500, only404: (s) => s === 404 };

function fromJson(config = {}) {
  const c = { ...config };
  const d = c.data;
  if (d?.['@search']) c.data = new URLSearchParams(d['@search']);
  if (d?.['@bytes'] !== undefined) c.data = Buffer.from(d['@bytes']);
  if (d?.['@form']) {
    c.data = new FormData();
    for (const [name, value, filename, type] of d['@form']) {
      if (filename) c.data.append(name, new Blob([value], { type }), filename);
      else c.data.append(name, value);
    }
  }
  if (c.validateStatus) c.validateStatus = statuses[c.validateStatus];
  if (c.transformRequest) c.transformRequest = [(data, h) => { h.set('X-Transformed', 'yes'); return typeof data === 'string' ? data.toUpperCase() : data; }];
  if (c.transformResponse) c.transformResponse = [(data, h, status) => `[${status} ${h.get('x-kind') ?? '-'}] ${data}`];
  return c;
}

const stop = (message) => { throw new axios.AxiosError(message, 'ERR_CANCELED'); };
const mark = (name) => (c) => { c.headers.set('X-Order', (c.headers.get('X-Order') ?? '') + name); return c; };
const requestSteps = {
  a: [mark('a')], b: [mark('b')], fail: [() => stop('stopped by request')],
  url: [(c) => { c.url = '/changed'; return c; }],
  'a-on-get': [mark('a'), null, { runWhen: (c) => c.method === 'get' }],
};
const suffix = (name) => (r) => { r.statusText += name; return r; };
const responseSteps = {
  a: [suffix('a')], b: [suffix('b')], fail: [() => stop('stopped by response')],
  pass: [null, (e) => { e.message += '!'; throw e; }],
  recover: [null, (e) => { if (e.response) return e.response; throw e; }],
};

async function withAxios(test) {
  const api = axios.create(fromJson(test.create));
  for (const name of test.interceptors?.request ?? []) {
    if (name === 'ejected') api.interceptors.request.eject(api.interceptors.request.use(mark('a')));
    else api.interceptors.request.use(...requestSteps[name]);
  }
  for (const name of test.interceptors?.response ?? []) api.interceptors.response.use(...responseSteps[name]);
  const show = (r) => ({
    status: r.status,
    statusText: r.statusText,
    headers: { ...r.headers.toJSON() },
    data: Buffer.isBuffer(r.data) ? { '@hex': r.data.toString('hex') } : (r.data ?? null),
    // Not part of axios's API, so it is compared without the credentials, and only where Node has it.
    url: r.request?.res?.responseUrl?.replace(/\/\/[^/@]*@/, '//') ?? null,
  });
  const c = fromJson(test.config);
  const url = c.url ?? '';
  const call = test.call ?? 'request';
  try {
    if (call === 'getUri') return { uri: api.getUri(c) };
    const { data } = c;
    const r = ['post', 'put', 'patch', 'query', 'postForm', 'putForm', 'patchForm'].includes(call)
      ? await api[call](url, data, c)
      : call === 'request' ? await api.request(c) : await api[call](url, c);
    return { response: show(r) };
  } catch (e) {
    return { error: { code: e.code ?? null, message: e.message, ...(e.response && { response: show(e.response) }) } };
  }
}

function withAxo(test) {
  return new Promise((done) => {
    const child = spawn(binary, { stdio: ['pipe', 'pipe', 'pipe'] });
    let out = '';
    let err = '';
    const timer = setTimeout(() => child.kill('SIGKILL'), 15000);
    child.stdout.on('data', (d) => { out += d; });
    child.stderr.on('data', (d) => { err += d; });
    child.on('close', () => {
      clearTimeout(timer);
      try { done(JSON.parse(out)); } catch { done({ crash: err || out || 'no output' }); }
    });
    child.stdin.end(JSON.stringify(test));
  });
}

/** What was sent, without what is allowed to differ: see "What is not compared" in the README. */
function wire(request) {
  const headers = {};
  for (let i = 0; i < request.headers.length; i += 2) {
    const name = request.headers[i].toLowerCase();
    if (name === 'connection') continue;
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
    const filled = JSON.parse(JSON.stringify(test).replaceAll('@base', server.base).replaceAll('@host', server.base.slice(7)).replaceAll('@port', server.base.split(':')[2]));
    const result = await client(filled);
    const seen = { sent: server.seen.map(wire), ...result };
    if (test.anyMessage && seen.error) delete seen.error.message;
    return JSON.parse(JSON.stringify(seen).replaceAll(server.base, '@base').replaceAll(server.base.slice(7), '@host')
      .replaceAll(`localhost:${server.base.split(':')[2]}`, '@other'));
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

const results = new Array(chosen.length);
let next = 0;
await Promise.all(Array.from({ length: 4 }, async () => {
  while (next < chosen.length) {
    const i = next++;
    const [theirs, ours] = [await observe(chosen[i], withAxios), await observe(chosen[i], withAxo)];
    results[i] = { theirs, found: differences(theirs, ours) };
  }
}));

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
