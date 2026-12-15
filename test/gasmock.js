// Minimal Google Apps Script runtime mock to run Code.gs in Node for testing.
const fs = require('fs'), vm = require('vm'), crypto = require('crypto');

function makeEnv(opts = {}) {
  const sheets = {};
  const props = {};
  const cache = {};
  const mails = [];
  const files = {};
  const sq = { links: {}, orders: {}, payments: {}, calls: [] };

  function Sheet(name) {
    this.name = name; this.data = [];
  }
  Sheet.prototype.getLastRow = function () { return this.data.length; };
  Sheet.prototype.getLastColumn = function () { return this.data.reduce((m, r) => Math.max(m, r.length), 0); };
  Sheet.prototype._ensure = function (r, c) { while (this.data.length < r) this.data.push([]); this.data.forEach(row => { while (row.length < c) row.push(''); }); };
  Sheet.prototype.getDataRange = function () { const nr = this.getLastRow(), nc = this.getLastColumn(); return this.getRange(1, 1, Math.max(nr, 1), Math.max(nc, 1)); };
  Sheet.prototype.getRange = function (r, c, nr, nc) {
    const sh = this;
    if (typeof r === 'string') return { setNumberFormat() { return this; } };
    nr = nr || 1; nc = nc || 1;
    if (c - 1 + nc > sh.getMaxColumns()) throw new Error('範囲の座標がシートの範囲外です');
    return {
      getValues() {
        const out = [];
        for (let i = 0; i < nr; i++) { const row = []; for (let j = 0; j < nc; j++) { const v = (sh.data[r - 1 + i] || [])[c - 1 + j]; row.push(v === undefined ? '' : v); } out.push(row); }
        if (sh.data.length === 0) return [];
        return out;
      },
      setValues(v) { sh._ensure(r - 1 + nr, c - 1 + nc); for (let i = 0; i < nr; i++) for (let j = 0; j < nc; j++) sh.data[r - 1 + i][c - 1 + j] = String(v[i][j]); return this; },
      getDisplayValues() { return this.getValues().map(r => r.map(x => String(x))); },
      clearContent() { for (let i = 0; i < nr; i++) for (let j = 0; j < nc; j++) if (sh.data[r - 1 + i]) sh.data[r - 1 + i][c - 1 + j] = ''; return this; },
      setNumberFormat() { return this; }
    };
  };
  Sheet.prototype.appendRow = function (row) { this.data.push(row.map(String)); };
  Sheet.prototype.setFrozenRows = function () { };
  Sheet.prototype.insertRowsAfter = function () { };
  Sheet.prototype.getMaxRows = function () { return Math.max(1000, this.data.length); };
  Sheet.prototype.getMaxColumns = function () { return this.maxCols || 26; };
  Sheet.prototype.insertColumnsAfter = function (c, n) { this.maxCols = (this.maxCols || 26) + n; };
  Sheet.prototype.deleteRow = function (r) { this.data.splice(r - 1, 1); };

  const ss = {
    getSheetByName: n => sheets[n] || null,
    insertSheet: n => (sheets[n] = new Sheet(n)),
  };
  // 宿泊者名簿用の別スプレッドシート
  const books = {};
  function makeBook(id, name) {
    const sh = { 'シート1': new Sheet('シート1') };
    return books[id] = { id, name, sheets: sh, getId: () => id, getUrl: () => 'https://docs.google.com/spreadsheets/d/' + id + '/edit',
      getSheetByName: n => sh[n] || null, insertSheet: n => (sh[n] = new Sheet(n)), getSheets: () => Object.values(sh), deleteSheet: s => { delete sh[s.name]; } };
  }
  const triggers = [];
  const toBytes = s => Array.from(Buffer.from(typeof s === 'string' ? s : Buffer.from(s)));
  const fmt = (d, tz, f) => {
    const p = new Intl.DateTimeFormat('en-CA', { timeZone: tz, year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit', hour12: false }).formatToParts(d);
    const g = t => p.find(x => x.type === t).value.replace('24', '00');
    return f.replace('yyyy', g('year')).replace('MM', g('month')).replace('dd', g('day')).replace('HH', g('hour')).replace('mm', g('minute')).replace('ss', g('second'));
  };
  const blob = (bytes, mime, name) => ({ bytes: Buffer.from(bytes), mime, name, getDataAsString() { return Buffer.from(bytes).toString('utf8'); } });

  function squareFetch(url, o) {
    const u = new URL(url); const method = (o.method || 'get').toLowerCase();
    sq.calls.push({ method, path: u.pathname + u.search, auth: (o.headers || {}).Authorization });
    const res = (code, body) => ({ getResponseCode: () => code, getContentText: () => JSON.stringify(body) });
    if ((o.headers || {}).Authorization !== 'Bearer TEST_TOKEN' && !u.pathname.startsWith('/oauth2')) return res(401, { errors: [{ code: 'UNAUTHORIZED' }] });
    if (method === 'post' && u.pathname === '/v2/online-checkout/payment-links') {
      const b = JSON.parse(o.payload);
      const total = b.order.line_items.reduce((s, l) => s + l.base_price_money.amount * Number(l.quantity), 0);
      const id = 'PL' + crypto.randomBytes(4).toString('hex'), oid = 'SO' + crypto.randomBytes(4).toString('hex');
      sq.links[id] = { id, order_id: oid, url: 'https://sandbox.square.link/u/' + id, deleted: false };
      sq.orders[oid] = { id: oid, state: 'OPEN', location_id: b.order.location_id, total_money: { amount: total, currency: 'JPY' }, tenders: [] };
      return res(200, { payment_link: sq.links[id], related_resources: { orders: [sq.orders[oid]] } });
    }
    let m;
    if (method === 'get' && (m = u.pathname.match(/^\/v2\/orders\/(.+)$/))) return res(200, { order: sq.orders[m[1]] });
    if (method === 'get' && (m = u.pathname.match(/^\/v2\/payments\/(.+)$/))) return res(200, { payment: sq.payments[m[1]] });
    if (method === 'get' && u.pathname === '/v2/payments') return res(200, { payments: Object.values(sq.payments) });
    if (method === 'delete' && (m = u.pathname.match(/payment-links\/(.+)$/))) { if (sq.links[m[1]]) sq.links[m[1]].deleted = true; return res(200, {}); }
    return res(404, { errors: [{ code: 'NOT_FOUND', detail: u.pathname }] });
  }
  sq.pay = (orderId, amount) => {
    const pid = 'PAY' + crypto.randomBytes(3).toString('hex');
    const o = sq.orders[orderId];
    sq.payments[pid] = { id: pid, status: 'COMPLETED', order_id: orderId, location_id: o.location_id, amount_money: { amount: amount == null ? o.total_money.amount : amount, currency: 'JPY' }, updated_at: new Date().toISOString() };
    o.tenders.push({ id: 'T' + pid, payment_id: pid });
    return pid;
  };

  const g = {
    console,
    SpreadsheetApp: { getActive: () => ss, getUi: () => { throw new Error('no ui'); }, create: n => makeBook('SS' + crypto.randomBytes(3).toString('hex'), n), openById: id => { if (!books[id]) throw new Error('nf'); return books[id]; } },
    PropertiesService: { getScriptProperties: () => ({ getProperty: k => (k in props ? props[k] : null), setProperty: (k, v) => { props[k] = String(v); }, deleteProperty: k => { delete props[k]; } }) },
    CacheService: { getScriptCache: () => ({ get: k => (k in cache ? cache[k] : null), put: (k, v) => { cache[k] = String(v); }, remove: k => { delete cache[k]; } }) },
    LockService: { getScriptLock: () => ({ waitLock() { }, tryLock() { return true; }, releaseLock() { } }) },
    Utilities: {
      formatDate: fmt,
      getUuid: () => crypto.randomUUID(),
      computeHmacSha256Signature: (v, k) => Array.from(crypto.createHmac('sha256', k).update(v).digest()),
      base64Encode: b => Buffer.from(typeof b === 'string' ? Buffer.from(b) : b).toString('base64'),
      base64EncodeWebSafe: b => Buffer.from(typeof b === 'string' ? Buffer.from(b) : b).toString('base64').replace(/\+/g, '-').replace(/\//g, '_'),
      base64DecodeWebSafe: s => Array.from(Buffer.from(s.replace(/-/g, '+').replace(/_/g, '/'), 'base64')),
      base64Decode: s => Array.from(Buffer.from(s, 'base64')),
      newBlob: blob,
      DigestAlgorithm: {}, Charset: {}
    },
    MailApp: { sendEmail: m => mails.push(m) },
    Session: { getEffectiveUser: () => ({ getEmail: () => 'owner@example.com' }) },
    DriveApp: {
      Access: { ANYONE_WITH_LINK: 'A' }, Permission: { VIEW: 'V' },
      createFolder: n => ({ getId: () => n === 'FOLDER1' || /Wine/.test(n) ? 'FOLDER1' : n === 'REGF' || /名簿/.test(n) ? 'REGF' : 'FOLDER1', getUrl: () => 'https://drive.google.com/drive/folders/x', createFile: b => { const id = 'F' + crypto.randomBytes(4).toString('hex'); files[id] = { blob: b, trashed: false, sharing: null, folder: n }; return { getId: () => id, setSharing: (a, p) => { files[id].sharing = a + p; } }; } }),
      getFolderById: id => g.DriveApp.createFolder(id),
      getFileById: id => ({ setTrashed: t => { if (files[id]) files[id].trashed = t; }, moveTo() { } })
    },
    ContentService: { MimeType: { JSON: 'json' }, createTextOutput: s => ({ content: s, setMimeType() { return this; } }) },
    HtmlService: { createHtmlOutput: s => ({ content: s, html: true }) },
    UrlFetchApp: { fetch: (u, o) => (/\.ics/.test(u) ? { getContentText: () => g.__ical || '' } : squareFetch(u, o || {})) },
    ScriptApp: { getProjectTriggers: () => [], deleteTrigger() { }, newTrigger: h => ({ timeBased: () => ({ everyMinutes: () => ({ create() { triggers.push(h); } }), everyDays: () => ({ atHour: () => ({ create() { triggers.push(h); } }) }) }) }) },
  };
  vm.createContext(g);
  vm.runInContext(fs.readFileSync(__dirname + '/../google-apps-script/Code.gs', 'utf8') + '\n;this.__exp={doGet,doPost,setup,cron,setPw_,writeRow_,readAll_,setSetting_,setProp_,setupRegistration,regCleanup,regDigest};', g);
  return { g, api: g.__exp, sheets, props, cache, mails, files, sq, books, triggers };
}
module.exports = { makeEnv };
