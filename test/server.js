const http = require('http'), fs = require('fs'), path = require('path');
const { makeEnv } = require('./gasmock');
function start(port, prep) {
  const E = makeEnv();
  E.api.setup();
  if (prep) prep(E);
  const root = path.join(__dirname, '..', 'site');
  const srv = http.createServer((req, res) => {
    const u = new URL(req.url, 'http://x');
    const cors = { 'Access-Control-Allow-Origin': '*' };
    if (u.pathname === '/api') {
      if (req.method === 'GET') { const p = Object.fromEntries(u.searchParams); res.writeHead(200, Object.assign({ 'Content-Type': 'application/json' }, cors)); return res.end(E.api.doGet({ parameter: p }).content); }
      let b = ''; req.on('data', c => b += c); req.on('end', () => { res.writeHead(200, Object.assign({ 'Content-Type': 'application/json' }, cors)); res.end(E.api.doPost({ postData: { contents: b } }).content); });
      return;
    }
    if (u.pathname === '/config.js') { res.writeHead(200, { 'Content-Type': 'text/javascript' }); return res.end(`window.BR_CONFIG={api:"http://localhost:${port}/api"};`); }
    let f = path.join(root, decodeURIComponent(u.pathname));
    if (f.endsWith('/')) f += 'index.html';
    if (!f.startsWith(root) || !fs.existsSync(f)) { res.writeHead(404); return res.end('nf'); }
    const ext = path.extname(f);
    res.writeHead(200, { 'Content-Type': { '.html': 'text/html; charset=utf-8', '.png': 'image/png', '.js': 'text/javascript' }[ext] || 'application/octet-stream' });
    fs.createReadStream(f).pipe(res);
  }).listen(port);
  return { E, srv };
}
module.exports = { start };
