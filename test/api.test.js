// End-to-end API tests against Code.gs running on the mock runtime.
const { makeEnv } = require('./gasmock');
const assert = require('assert');
const E = makeEnv();
const { api } = E;
const post = b => JSON.parse(api.doPost({ postData: { contents: JSON.stringify(b) } }).content);
const get = p => JSON.parse(api.doGet({ parameter: p }).content);
let pass = 0;
const ok = (c, m) => { assert.ok(c, m); pass++; };
const okr = (r, m) => { if (!r.ok) console.log('FAIL', m, r); assert.ok(r.ok, m); pass++; return r.data; };
const bad = (r, m, code) => { if (r.ok) console.log('UNEXPECTED OK', m); assert.ok(!r.ok, m); if (code) assert.strictEqual(r.code, code, m + ' code=' + r.code + ' ' + r.error); pass++; return r; };

api.setup();
// owner
const s = { name: 'IZUMI', role: 'owner', active: 'TRUE', created_at: 'x' };
api.setPw_(s, 'correct-horse-1'); api.writeRow_('Staff', s);
api.setSetting_('open_time', '00:00'); api.setSetting_('close_time', '23:59');

// menu hidden until public
let m = get({ action: 'menu' }).data;
ok(m.hours.public === false && m.wines.length === 0, 'menu hidden until public');
bad(post({ action: 'order', name: 'a', contact: 'a@b.co', age: true, items: [{ id: 'x', qty: 1 }] }), 'order blocked when not public', 'not_public');

// login
bad(post({ action: 'login', name: 'IZUMI', password: 'wrong' }), 'bad pw', 'auth');
const L = okr(post({ action: 'login', name: 'izumi', password: 'correct-horse-1' }), 'login');
const T = L.token;
bad(post({ action: 'dashboard', token: T + 'x' }), 'tampered token', 'auth');
bad(post({ action: 'dashboard' }), 'no token', 'auth');
const A = (action, d) => post(Object.assign({ action, token: T }, d || {}));

// settings
okr(A('settings_save', { settings: { service_public: 'TRUE' } }), 'make public');
bad(A('settings_save', { settings: { open_time: '8am' } }), 'bad time');

// wines
const w1 = okr(A('wine_save', { wine: { name: 'Ruinart Blanc de Blancs', category: 'champagne', price: 18000, volume: '750ml', producer: 'Ruinart', public: true, stock: 3 } }), 'add wine');
ok(w1.stock === 3 && w1.availability === 'available', 'initial stock');
const w2 = okr(A('wine_save', { wine: { name: 'Chablis', category: 'white', price: 9000, public: true, status: 'Subject to Availability' } }), 'add wine2');
bad(A('wine_save', { wine: { name: 'NoPrice', category: 'red', public: true } }), 'public without price');
const w3 = okr(A('wine_save', { wine: { name: 'Hidden red', category: 'red', price: 5000 } }), 'private wine');
m = get({ action: 'menu' }).data;
ok(m.wines.length === 2 && !('stock' in m.wines[0]), 'public menu hides stock & private');
ok(m.categories.map(c => c.id).join() === 'champagne,white', 'only categories with wines');

// photo
const img = Buffer.from('fakejpeg').toString('base64');
const wp = okr(A('wine_photo', { id: w1.id, data: img, mime: 'image/jpeg' }), 'photo');
ok(wp.photo_url.includes('googleusercontent'), 'photo url');
const fid = Object.keys(E.files)[0];
ok(E.files[fid].sharing === 'AV', 'photo shared view');
okr(A('wine_photo', { id: w1.id, data: img }), 'replace photo');
ok(E.files[fid].trashed, 'old photo trashed');

// stock ops
let r = okr(A('stock_adjust', { id: w1.id, delta: 2 }), 'stock +2'); ok(r.stock === 5, '5');
bad(A('stock_adjust', { id: w1.id, delta: -9 }), 'no negative');
r = okr(A('stock_adjust', { id: w1.id, set: 4 }), 'set 4'); ok(r.stock === 4, '4');
let logs = okr(A('stock_log', { id: w1.id }), 'log');
r = okr(A('stock_undo', { log_id: logs[0].log_id }), 'undo set'); ok(r.stock === 5, 'undo back to 5');
bad(A('stock_undo', { log_id: logs[0].log_id }), 'double undo');

// guest order
const ord = { action: 'order', request_id: 'rid-1', name: 'Anna', contact: '+44 7700 900123', contact_method: 'WhatsApp', age: true, delivery_time: 'ASAP', items: [{ id: w1.id, qty: 2 }, { id: w2.id, qty: 1 }] };
bad(post(Object.assign({}, ord, { age: false })), 'age required', 'age');
bad(post(Object.assign({}, ord, { items: [{ id: w1.id, qty: 9 }] })), 'more than stock', 'insufficient');
bad(post(Object.assign({}, ord, { items: [{ id: w3.id, qty: 1 }] })), 'private wine', 'unavailable');
const o1 = okr(post(ord), 'order');
const o1b = okr(post(ord), 'dup order'); ok(o1.order_no === o1b.order_no, 'dedupe');
ok(E.mails.some(x => x.subject.includes('新規注文')), 'admin notified');
let list = okr(A('orders', {}), 'orders'); ok(list.length === 1 && list[0].total === 45000, 'total server-side 2*18000+9000');

// hours closed
api.setSetting_('open_time', '00:00'); api.setSetting_('close_time', '00:01');
bad(post(Object.assign({}, ord, { request_id: 'rid-2' })), 'closed', 'closed');
api.setSetting_('close_time', '23:59');

// approve reserves stock once
const no = o1.order_no;
okr(A('order_status', { order_no: no, status: 'Confirmed' }), 'confirm');
let wl = okr(A('wines'), 'wines').wines; ok(wl.find(w => w.id === w1.id).stock === 3, 'reserved 2 of 5');
okr(A('order_status', { order_no: no, status: 'Checking Availability' }), 'back');
okr(A('order_status', { order_no: no, status: 'Confirmed' }), 'confirm again');
wl = okr(A('wines'), 'wines').wines; ok(wl.find(w => w.id === w1.id).stock === 3, 'no double reservation');

// square not connected
bad(A('order_create_link', { order_no: no }), 'no square', 'square_not_connected');
// manual link
bad(A('order_set_link', { order_no: no, url: 'https://evil.example.com/pay' }), 'non-square url');
let od = okr(A('order_set_link', { order_no: no, url: 'https://square.link/u/AbC123' }), 'manual link'); ok(od.status === 'Awaiting Payment', 'awaiting');
bad(A('order_check_payment', { order_no: no }), 'manual cannot auto check');
bad(A('order_status', { order_no: no, status: 'Delivered' }), 'cannot deliver unpaid');
bad(A('order_confirm_payment', { order_no: no, txn_id: '' }), 'txn required');
od = okr(A('order_confirm_payment', { order_no: no, txn_id: 'R-889911' }), 'manual paid'); ok(od.status === 'Paid', 'paid');
okr(A('order_status', { order_no: no, status: 'Out for Delivery' }), 'out');
od = okr(A('order_status', { order_no: no, status: 'Delivered' }), 'delivered'); ok(od.delivered_at, 'delivered at');
const dash = okr(A('dashboard'), 'dash'); ok(dash.today_sales === 45000, 'today sales');

// sandbox square: connect
api.setProp_('SQUARE_ACCESS_TOKEN', 'TEST_TOKEN'); api.setProp_('SQUARE_LOCATION_ID', 'LOC123');
const o2 = okr(post(Object.assign({}, ord, { request_id: 'rid-3', items: [{ id: w1.id, qty: 1 }] })), 'order2');
bad(A('order_create_link', { order_no: o2.order_no }), 'must approve first');
okr(A('order_status', { order_no: o2.order_no, status: 'Confirmed' }), 'confirm2');
od = okr(A('order_create_link', { order_no: o2.order_no }), 'create link');
ok(od.payment_url.startsWith('https://sandbox.square.link/') && od.payment_auto, 'link url');
const call = E.sq.calls.find(c => c.method === 'post');
ok(call && call.auth === 'Bearer TEST_TOKEN', 'server-side token used');
ok(!JSON.stringify(od).includes('TEST_TOKEN') && !JSON.stringify(okr(A('square_status'), 'sqs')).includes('TEST_TOKEN'), 'token never returned');
r = okr(A('order_check_payment', { order_no: o2.order_no }), 'check unpaid'); ok(r.paid === false, 'unpaid');
const sqo = Object.values(E.sq.orders)[0];
E.sq.pay(sqo.id, 1000); // wrong amount
r = okr(A('order_check_payment', { order_no: o2.order_no }), 'check partial'); ok(r.paid === false, 'wrong amount not accepted');
E.sq.pay(sqo.id);
r = okr(A('order_check_payment', { order_no: o2.order_no }), 'check paid'); ok(r.paid === true && r.order.status === 'Paid', 'paid via square');

// cancel with link: expiry via cron
const o3 = okr(post(Object.assign({}, ord, { request_id: 'rid-4', items: [{ id: w1.id, qty: 1 }] })), 'order3');
okr(A('order_status', { order_no: o3.order_no, status: 'Confirmed' }), 'confirm3');
od = okr(A('order_create_link', { order_no: o3.order_no }), 'link3');
let before = okr(A('wines')).wines.find(w => w.id === w1.id).stock;
// force deadline passed
const row = api.readAll_('Orders').find(x => x.order_no === o3.order_no); row.payment_deadline = '2000-01-01 00:00:00'; api.writeRow_('Orders', row);
api.cron();
list = okr(A('orders', {}));
const x3 = list.find(o => o.order_no === o3.order_no);
ok(x3.status === 'Expired' && !x3.payment_url, 'expired by cron');
ok(Object.values(E.sq.links).filter(l => l.deleted).length >= 1, 'link deleted at square');
ok(okr(A('wines')).wines.find(w => w.id === w1.id).stock === before + 1, 'stock returned on expiry');

// cancel paid-at-square before cancel => becomes paid
const o4 = okr(post(Object.assign({}, ord, { request_id: 'rid-5', items: [{ id: w2.id, qty: 1 }] })), 'order4');
okr(A('order_status', { order_no: o4.order_no, status: 'Confirmed' }));
od = okr(A('order_create_link', { order_no: o4.order_no }));
const so4 = Object.values(E.sq.orders).find(o => o.total_money.amount === 9000 && o.tenders.length === 0);
E.sq.pay(so4.id);
r = bad(A('order_status', { order_no: o4.order_no, status: 'Cancelled' }), 'cancel blocked when paid', 'paid');
ok(okr(A('orders', {})).find(o => o.order_no === o4.order_no).status === 'Paid', 'marked paid instead');

// edit items (substitute)
const o5 = okr(post(Object.assign({}, ord, { request_id: 'rid-6', items: [{ id: w1.id, qty: 1 }] })), 'order5');
okr(A('order_status', { order_no: o5.order_no, status: 'Confirmed' }));
const st5 = okr(A('wines')).wines.find(w => w.id === w1.id).stock;
od = okr(A('order_items', { order_no: o5.order_no, items: [{ id: w1.id, qty: 0 }, { id: w2.id, qty: 2 }] }), 'substitute');
ok(od.status === 'Awaiting Guest Confirmation' && od.total === 18000 && !od.reserved, 'changed & unreserved');
ok(okr(A('wines')).wines.find(w => w.id === w1.id).stock === st5 + 1, 'stock returned on change');

// archive vs delete
bad(A('wine_delete', { id: w1.id }), 'cannot delete with history');
okr(A('wine_archive', { id: w1.id, archived: true }), 'archive');
ok(!get({ action: 'menu' }).data.wines.some(w => w.id === w1.id), 'archived hidden');
okr(A('wine_delete', { id: w3.id }), 'delete unused');

// duplicate, reorder, bulk
const d = okr(A('wine_duplicate', { id: w2.id }), 'dup'); ok(d.public === false && d.stock === 0, 'dup private, 0 stock');
okr(A('wines_reorder', { ids: [d.id, w2.id, w1.id] }), 'reorder');
okr(A('wines_bulk', { ids: [d.id, w2.id], op: 'status', value: 'Unavailable' }), 'bulk status');
okr(A('stock_bulk', { changes: [{ id: d.id, delta: 4 }, { id: w2.id, set: 6 }] }), 'stock bulk');
bad(A('stock_bulk', { changes: [{ id: d.id, delta: -40 }] }), 'stock bulk negative');

// categories
bad(A('categories_save', { categories: [{ id: 'red', label: 'Red Wine' }] }), 'cannot delete used category');

// staff role restrictions
okr(A('staff_save', { name: 'Leo', role: 'staff', password: 'staffpassword1' }), 'add staff');
const T2 = okr(post({ action: 'login', name: 'Leo', password: 'staffpassword1' })).token;
const B = (action, d) => post(Object.assign({ action, token: T2 }, d || {}));
bad(B('settings_save', { settings: { open_time: '9:00' } }), 'staff cannot change settings', 'forbidden');
bad(B('square_auth_url'), 'staff cannot connect square', 'forbidden');
okr(B('ordering_toggle', { enabled: false }), 'staff can pause');
ok(get({ action: 'menu' }).data.hours.open_now === false, 'paused');
okr(B('ordering_toggle', { enabled: true }));
bad(A('staff_save', { name: 'IZUMI', role: 'staff' }), 'must keep an owner');

// lockout
for (let i = 0; i < 5; i++) post({ action: 'login', name: 'Leo', password: 'nope' });
bad(post({ action: 'login', name: 'Leo', password: 'staffpassword1' }), 'locked out', 'locked');

// ---- items ----
let it = get({ action: 'items' }).data;
ok(it.items.length === 7 && it.items.every(x => !('public' in x)), 'seeded public items only');
ok(it.items.find(x => x.id === 'wifi').how_to_ja.includes('blacknet'), 'wifi how-to');
const ni = okr(A('item_save', { item: { name_ja: 'ドライヤー（予備）', name_en: 'Spare hair dryer', category: 'バス・洗面', location_ja: '洗面台の下', how_to_ja: '電源を入れる\n風量を選ぶ', public: true } }), 'add item');
ok(get({ action: 'items' }).data.items.some(x => x.id === ni.id), 'new item visible');
okr(A('item_photo', { id: ni.id, which: 'location', data: img }), 'item location photo');
ok(okr(A('items_list')).items.find(x => x.id === ni.id).location_photo.includes('googleusercontent'), 'loc photo url');
okr(A('item_save', { item: { id: ni.id, public: false } }), 'hide item');
ok(!get({ action: 'items' }).data.items.some(x => x.id === ni.id), 'hidden item not public');
// drive link pasted in sheet is converted
const rr = E.api.readAll_('Items').find(x => x.id === 'oven'); rr.photo_url = 'https://drive.google.com/file/d/1AbCdEfGhIjKlMnOpQrStUvWxYz012345/view?usp=sharing'; E.api.writeRow_('Items', rr);
ok(get({ action: 'items' }).data.items.find(x => x.id === 'oven').photo === 'https://lh3.googleusercontent.com/d/1AbCdEfGhIjKlMnOpQrStUvWxYz012345=w1200', 'drive link converted');
okr(B('item_save', { item: { id: 'dryer', location_ja: '2階洗面所' } }), 'staff can edit items');
okr(A('item_delete', { id: ni.id }), 'delete item');
bad(post({ action: 'item_save', item: { name_ja: 'x' } }), 'item save needs login', 'auth');

// ---- feedback ----
bad(post({ action: 'feedback', text: '' }), 'empty feedback', 'invalid');
const nm = E.mails.length;
okr(post({ action: 'feedback', category: '備品が足りない', text: 'タオルをもう2枚ほしい', name: 'Anna', contact: 'anna@example.com', lang: 'ja' }), 'feedback');
ok(E.api.readAll_('Feedback').length === 1 && E.api.readAll_('Feedback')[0].status === '未対応', 'feedback stored');
ok(E.mails.length === nm + 1 && E.mails[nm].subject.includes('備品が足りない'), 'feedback emailed');

// ---- 宿泊者名簿・レンタカー ----
const IMG = 'data:image/jpeg;base64,' + Buffer.from('fakejpeg').toString('base64');
const g1 = { name: 'Anna Smith', address: '1 High St, Sydney, Australia', phone: '+61 400 000 000', email: 'anna@example.com', resident: false, nationality: 'Australia', passport: 'pa1234567', photo: IMG };
const g2 = { name: '山田 花子', address: '東京都港区1-1-1', resident: true };
const regReq = o => Object.assign({ action: 'register', code: 'hm-abc123', checkin: '2027-01-10', checkout: '2027-01-15', consent: true, car: true, guests: [g1, g2] }, o);
bad(post(regReq({ code: '' })), 'reg needs code', 'invalid');
bad(post(regReq({ checkout: '2027-01-01' })), 'reg bad dates', 'invalid');
bad(post(regReq({ consent: false })), 'reg needs consent', 'invalid');
bad(post(regReq({ guests: [Object.assign({}, g1, { photo: '' })] })), 'non-resident needs passport photo', 'invalid');
bad(post(regReq({ guests: [Object.assign({}, g1, { phone: '', email: '' })] })), 'lead needs contact', 'invalid');
const nm2 = E.mails.length;
const rg = okr(post(regReq()), 'register');
ok(rg.received && !('guests' in rg), 'register returns nothing personal');
const book = Object.values(E.books)[0];
ok(book && E.props.REG_SS_ID === book.id, 'separate register spreadsheet');
ok(!E.sheets['宿泊者名簿'], 'not in wine spreadsheet');
const gl = book.sheets['宿泊者名簿'].data;
ok(gl.length === 3 && gl[1][1] === 'HM-ABC123' && gl[1][11] === 'PA1234567' && gl[1][12].startsWith('https://drive.google.com/file/d/'), 'guest rows');
ok(gl[2][9] === 'あり' && gl[2][12] === '' && gl[1][15] === '2030-01-15', 'resident row, delete after 3y');
const regFiles = Object.values(E.files).filter(f => /passport/.test(f.blob.name));
ok(regFiles.length === 1 && regFiles[0].sharing === null, 'passport image private');
const stt = book.sheets['提出状況'].data;
ok(stt.length === 2 && stt[1][1] === 'Anna Smith' && stt[1][6] === '希望あり' && stt[1][7] === '', 'status row');
ok(E.mails.length === nm2 + 1 && !E.mails[nm2].body.includes('PA1234567') && !E.mails[nm2].body.includes('Sydney'), 'notify without passport/address');
okr(post(regReq({ car: false, guests: [Object.assign({ phone: '090' }, g2)] })), 'register again same code');
ok(book.sheets['提出状況'].data.length === 2 && book.sheets['提出状況'].data[1][5] !== '', 'status upserted');

const carReq = o => Object.assign({ action: 'car', code: 'HM-ABC123', name: 'Anna Smith', birth: '1990-05-01', address: '1 High St', phone: '+61', email: 'anna@example.com', kind: 'overseas',
  licence: 'X123', expiry: '2029-01-01', from: '2027-01-11', to: '2027-01-14', agree: true, consent: true, terms_version: 'v1',
  images: { front: IMG, back: IMG, idp: IMG, passport: IMG, signature: IMG } }, o);
bad(post(carReq({ images: { front: IMG, back: IMG, signature: IMG } })), 'overseas needs IDP & passport', 'invalid');
bad(post(carReq({ agree: false })), 'car needs agreement', 'invalid');
bad(post(carReq({ email: 'x' })), 'car needs email', 'invalid');
bad(post(carReq({ images: Object.assign({}, carReq().images, { front: 'data:image/jpeg;base64,' + 'A'.repeat(3.2 * 1024 * 1024) }) })), 'image too large');
okr(post(carReq({ passengers: 3 })), 'car apply');
const cr = book.sheets['レンタカー'].data;
ok(cr.length === 2 && cr[1][14].startsWith('https://') && cr[1][15].startsWith('https://') && cr[1][20] === '2028-01-14' && cr[1][21] === '3' && cr[0][21] === '乗車人数', 'car row, delete after 1y, passengers');
ok(book.sheets['提出状況'].data[1][7] !== '', 'car submitted in status');
okr(post(carReq({ code: '' })), 'car without code');
okr(post(carReq({ kind: 'japan', images: { front: IMG, back: IMG, signature: IMG } })), 'japanese licence');
ok(Object.values(E.files).filter(f => /_car_/.test(f.blob.name)).every(f => f.sharing === null), 'car images private');

// cleanup after retention
E.api.setupRegistration();
ok(E.triggers.includes('regCleanup'), 'daily cleanup trigger');
const liveBefore = Object.values(E.files).filter(f => !f.trashed).length;
book.sheets['レンタカー'].data[1][20] = '2000-01-01';
book.sheets['宿泊者名簿'].data[1][15] = '2000-01-01';
E.api.regCleanup();
const cr2 = book.sheets['レンタカー'].data;
ok(cr2.length === 4 && book.sheets['宿泊者名簿'].data.length === 3, 'guest row deleted, car rows kept');
ok(cr2[1][2] === 'Anna Smith' && cr2[1][8] === 'X123' && cr2[1][4] === '' && cr2[1][6] === '' && cr2[1][12] === '' && cr2[1][20].startsWith('写真・連絡先は削除済み'), 'car row keeps record, drops photos & contact');
E.api.regCleanup(); ok(book.sheets['レンタカー'].data.length === 4, 'cleanup idempotent');
ok(Object.values(E.files).filter(f => !f.trashed).length === liveBefore - 6, 'expired images trashed');

// 毎朝の未提出者メール（Airbnb iCal）
const ymd = d => new Date(Date.now() + 9 * 36e5 + d * 864e5).toISOString().slice(0, 10).replace(/-/g, '');
const ev = (code, d) => 'BEGIN:VEVENT\r\nDTSTART;VALUE=DATE:' + ymd(d) + '\r\nDTEND;VALUE=DATE:' + ymd(d + 3) + '\r\nSUMMARY:Reserved\r\nDESCRIPTION:Reservation URL: https://www.airbnb.com/hosting/reservations/details/' + code + '\\nPhone Num\r\n ber (Last 4 Digits): 1234\r\nEND:VEVENT\r\n';
E.g.__ical = 'BEGIN:VCALENDAR\r\n' + ev('HMNOREG01', 7) + ev('HMCARONLY', 3) + ev('HMFAR0001', 20) + 'BEGIN:VEVENT\r\nDTSTART;VALUE=DATE:' + ymd(2) + '\r\nSUMMARY:Airbnb (Not available)\r\nEND:VEVENT\r\nEND:VCALENDAR';
const bk = Object.values(E.books)[0];
bk.sheets['提出状況'].data.push(['HMCARONLY', 'Bob', '', '', '1', '2026-12-01', '希望あり', '', '']);
E.api.regDigest(); const nm3 = E.mails.length;
ok(nm3 === E.mails.length, 'no digest without ical url');
E.props.REG_ICAL_URLS = 'https://www.airbnb.com/calendar/ical/1.ics'; E.props.REG_FORM_URL = 'https://x/#register';
E.api.regDigest();
const dg = E.mails[E.mails.length - 1];
ok(dg.subject.includes('未提出') && dg.body.includes('HMNOREG01') && dg.body.includes('今日が7日前') && dg.body.includes('HMCARONLY') && !dg.body.includes('HMFAR0001'), 'digest lists non-submitters');
ok(!dg.body.includes('HM-ABC123'), 'submitted not listed');
console.log('ALL PASSED:', pass, 'checks');
