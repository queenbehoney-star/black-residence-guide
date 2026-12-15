/**
 * THE BLACK RESIDENCE — Wine Menu & Delivery
 * Google Apps Script（Googleスプレッドシートに紐付けて使います）
 *
 * ・宿泊者向け：ワインメニューの取得、注文リクエストの受付（ログイン不要）
 * ・管理画面：ログイン必須。商品・写真・在庫・注文・決済URL・設定
 * ・Square：決済URLの発行と決済状況の確認のみ（商品・在庫とは連動しない）
 *   アクセストークンはスクリプトプロパティにのみ保存し、画面には一切返さない
 */

const TZ = 'Asia/Tokyo';
const SQ_VERSION = '2024-10-17';
const SQ_SCOPES = ['ORDERS_READ', 'ORDERS_WRITE', 'PAYMENTS_READ', 'PAYMENTS_WRITE'];

const SCHEMA = {
  Wines: ['id', 'category', 'name', 'producer', 'region', 'vintage', 'grapes', 'volume', 'desc_ja', 'desc_en',
    'price', 'stock', 'status', 'public', 'featured', 'sort', 'photo_id', 'photo_url', 'archived', 'sold_count', 'updated_at', 'updated_by'],
  Categories: ['id', 'label', 'label_ja', 'sort'],
  Orders: ['order_no', 'created_at', 'status', 'name', 'contact', 'contact_method', 'reservation', 'delivery_date', 'delivery_time',
    'notes', 'lang', 'items_json', 'total', 'reserved_json', 'payment_url', 'payment_link_id', 'sq_order_id', 'payment_status',
    'payment_deadline', 'paid_at', 'sq_payment_id', 'staff_memo', 'request_id', 'updated_at', 'updated_by', 'delivered_at',
    'notified_json', 'history_json'],
  StockLog: ['log_id', 'at', 'wine_id', 'wine_name', 'delta', 'before', 'after', 'reason', 'by', 'undone'],
  Settings: ['key', 'value', 'note'],
  Staff: ['name', 'role', 'pass_hash', 'salt', 'active', 'created_at'],
  Audit: ['at', 'by', 'action', 'detail'],
  Feedback: ['at', 'category', 'text', 'name', 'contact', 'lang', 'status', 'staff_memo'],
  Items: ['id', 'category', 'name_ja', 'name_en', 'keywords', 'location_ja', 'location_en', 'model', 'how_to_ja', 'how_to_en',
    'notes_ja', 'notes_en', 'photo_url', 'location_photo_url', 'public', 'sort', 'photo_id', 'location_photo_id', 'updated_at', 'updated_by']
};

const STATUSES = ['New Request', 'Checking Availability', 'Awaiting Guest Confirmation', 'Confirmed', 'Awaiting Payment',
  'Paid', 'Out for Delivery', 'Delivered', 'Cancelled', 'Expired'];
const WINE_STATUSES = ['Available', 'Subject to Availability', 'Unavailable'];

const DEFAULT_SETTINGS = [
  ['service_public', 'FALSE', '注文機能の公開（営業許可の確認が済むまでFALSE）'],
  ['ordering_enabled', 'TRUE', '注文受付ON/OFF（一時停止）'],
  ['open_time', '08:00', '注文受付開始'],
  ['close_time', '20:00', '注文受付終了'],
  ['closed_dates', '', '臨時休業日（例 2026-12-31,2027-01-01）'],
  ['delivery_start', '10:00', '配達可能時間（開始）'],
  ['delivery_end', '21:00', '配達可能時間（終了）'],
  ['slot_minutes', '30', '配達希望時間の刻み（分）'],
  ['payment_deadline_hours', '3', '決済期限（決済URL発行からの時間）'],
  ['low_stock', '1', 'この数以下で在庫不足の警告'],
  ['max_qty', '12', '1商品あたりの最大注文数'],
  ['notify_email', '', '注文通知を受け取るメール（複数はカンマ区切り）'],
  ['guest_ack_email', 'TRUE', '宿泊者がメールを入力した場合、受付メールを自動送信'],
  ['admin_url', '', '管理画面のURL（通知メールに記載）'],
  ['provider_en', 'Wines are provided and delivered by hybrid, our restaurant in Hakuba.', '提供者の表示（英語）'],
  ['provider_ja', 'ワインはレストラン「hybrid」よりお届けします。', '提供者の表示（日本語）'],
  ['tpl_payment', 'Your wine order has been confirmed.\n\nOrder: {order}\n\nItems:\n{items}\n\nTotal: ¥{total}\n\nEstimated Delivery: {delivery}\n\nPlease complete your payment using the secure link below:\n\n{url}\n\nOnce payment has been confirmed, we will arrange your delivery.\n\nThank you,\nThe Black Residence', '決済案内メッセージ'],
  ['tpl_unavailable', 'Unfortunately, one or more of your selected wines are currently unavailable.\n\nWe would be happy to recommend an alternative from our wine selection.\n\nWe apologize for the inconvenience.\n\nThe Black Residence', '在庫切れメッセージ'],
  ['tpl_changes', 'Thank you for your wine request.\n\nOrder: {order}\n\nWe have updated your order as follows:\n{items}\n\nTotal: ¥{total}\n\nEstimated Delivery: {delivery}\n\nPlease reply to confirm, and we will send you a secure payment link.\n\nThe Black Residence', '変更内容の確認メッセージ'],
  ['next_order_no', '1', '次の注文番号']
];

/* =========================================================
   エントリーポイント
   ========================================================= */
function doGet(e) {
  const p = (e && e.parameter) || {};
  if (p.code || p.error) return oauthCallback_(p);
  if (p.action === 'items') {
    try { return json_({ ok: true, data: publicItems_() }); }
    catch (err) { return json_({ ok: false, error: 'unavailable' }); }
  }
  if (p.action === 'menu') {
    try { return json_({ ok: true, data: publicMenu_() }); }
    catch (err) { return json_({ ok: false, error: 'unavailable' }); }
  }
  return json_({ ok: true, service: 'THE BLACK RESIDENCE wine' });
}

function doPost(e) {
  let req;
  try { req = JSON.parse(e.postData.contents); } catch (err) { return json_({ ok: false, error: 'bad_request' }); }
  try {
    return json_({ ok: true, data: route_(req || {}) });
  } catch (err) {
    if (!err.code) console.error(err && err.stack || err);
    return json_({ ok: false, error: err.code ? String(err.message) : 'サーバーエラーが発生しました', code: err.code || 'error' });
  }
}

const ADMIN = {
  me: (r, u) => ({ name: u.name, role: u.role }),
  dashboard: dashboard_,
  orders: listOrders_,
  order_status: orderStatus_,
  order_memo: orderMemo_,
  order_delivery: orderDelivery_,
  order_items: orderItems_,
  order_create_link: orderCreateLink_,
  order_set_link: orderSetLink_,
  order_check_payment: orderCheckPayment_,
  order_confirm_payment: orderConfirmPayment_,
  wines: listWines_,
  wine_save: wineSave_,
  wine_duplicate: wineDuplicate_,
  wine_archive: wineArchive_,
  wine_delete: wineDelete_,
  wine_photo: winePhoto_,
  wine_photo_delete: winePhotoDelete_,
  wines_reorder: winesReorder_,
  wines_bulk: winesBulk_,
  stock_adjust: stockAdjust_,
  stock_bulk: stockBulk_,
  stock_undo: stockUndo_,
  stock_log: stockLog_,
  categories_save: categoriesSave_,
  settings_get: settingsGet_,
  settings_save: settingsSave_,
  ordering_toggle: orderingToggle_,
  staff_list: staffList_,
  staff_save: staffSave_,
  password_change: passwordChange_,
  square_status: squareStatus_,
  square_auth_url: squareAuthUrl_,
  square_location: squareLocation_,
  square_disconnect: squareDisconnect_,
  items_list: itemsList_,
  item_save: itemSave_,
  item_delete: itemDelete_,
  item_photo: itemPhoto_,
  item_photo_delete: itemPhotoDelete_
};
const OWNER_ONLY = { settings_save: 1, staff_list: 1, staff_save: 1, square_auth_url: 1, square_location: 1, square_disconnect: 1, wine_delete: 1 };

function route_(req) {
  const a = String(req.action || '');
  if (a === 'menu') return publicMenu_();
  if (a === 'items') return publicItems_();
  if (a === 'order') return createOrder_(req);
  if (a === 'feedback') return feedback_(req);
  if (a === 'register') return register_(req);
  if (a === 'car') return carApply_(req);
  if (a === 'login') return login_(req);
  const user = auth_(req.token);
  const h = ADMIN[a];
  if (!h) fail_('不明な操作です', 'bad_action');
  if (OWNER_ONLY[a] && user.role !== 'owner') fail_('この操作はオーナーのみ可能です', 'forbidden');
  return h(req, user);
}

/* =========================================================
   共通
   ========================================================= */
function json_(o) { return ContentService.createTextOutput(JSON.stringify(o)).setMimeType(ContentService.MimeType.JSON); }
function fail_(msg, code) { const e = new Error(msg); e.code = code || 'invalid'; throw e; }
function ss_() { return SpreadsheetApp.getActive(); }
function sheet_(name) { const s = ss_().getSheetByName(name); if (!s) fail_('シート「' + name + '」がありません。初期設定を実行してください', 'setup'); return s; }
function header_(s) { return s.getRange(1, 1, 1, s.getLastColumn()).getValues()[0].map(String); }
function readAll_(name) {
  const s = sheet_(name);
  // 表示どおりの文字列で読む（スプレッドシートが 8:00 や TRUE を時刻・真偽値に変換しても崩れないように）
  const v = s.getDataRange().getDisplayValues();
  if (!v.length) return [];
  const h = v[0].map(String);
  const out = [];
  for (let i = 1; i < v.length; i++) {
    if (v[i].every(x => x === '' || x === null)) continue;
    const o = { _row: i + 1 };
    h.forEach((k, j) => { o[k] = v[i][j] === null || v[i][j] === undefined ? '' : v[i][j]; });
    out.push(o);
  }
  return out;
}
function writeRow_(name, obj) {
  const s = sheet_(name);
  const h = header_(s);
  const row = h.map(k => (obj[k] === undefined || obj[k] === null) ? '' : String(obj[k]));
  if (!obj._row) {
    obj._row = s.getLastRow() + 1;
    if (obj._row > s.getMaxRows()) s.insertRowsAfter(s.getMaxRows(), 100);
  }
  // 書く行を必ず「書式なしテキスト」にしてから保存（00001 や 090… が数値に変わらないように）
  s.getRange(obj._row, 1, 1, h.length).setNumberFormat('@').setValues([row]);
  return obj;
}
function now_() { return Utilities.formatDate(new Date(), TZ, 'yyyy-MM-dd HH:mm:ss'); }
function today_() { return Utilities.formatDate(new Date(), TZ, 'yyyy-MM-dd'); }
function hm_() { return Utilities.formatDate(new Date(), TZ, 'HH:mm'); }
function num_(v) { const n = Number(String(v).replace(/[,¥\s]/g, '')); return isFinite(n) ? n : 0; }
function int_(v) { return Math.trunc(num_(v)); }
function bool_(v) { return v === true || String(v).toUpperCase() === 'TRUE'; }
function clean_(v, max) { return String(v == null ? '' : v).replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F]/g, '').trim().slice(0, max || 200); }
function bySort_(a, b) { return num_(a.sort) - num_(b.sort); }
function lock_(fn) {
  const l = LockService.getScriptLock();
  l.waitLock(25000);
  try { return fn(); } finally { l.releaseLock(); }
}
function prop_(k) { return PropertiesService.getScriptProperties().getProperty(k) || ''; }
function setProp_(k, v) { const p = PropertiesService.getScriptProperties(); if (v === null || v === '') p.deleteProperty(k); else p.setProperty(k, String(v)); }
function audit_(user, action, detail) {
  try { writeRow_('Audit', { at: now_(), by: user ? user.name : 'guest', action: action, detail: typeof detail === 'string' ? detail : JSON.stringify(detail) }); } catch (e) { }
}
function hmToMin_(s) { const m = String(s).match(/^(\d{1,2}):(\d{2})/); return m ? Number(m[1]) * 60 + Number(m[2]) : 0; }
function fmt12_(s) {
  const m = hmToMin_(s); let h = Math.floor(m / 60); const mm = m % 60;
  const ap = h >= 12 ? 'PM' : 'AM'; h = h % 12 || 12;
  return h + ':' + String(mm).padStart(2, '0') + ' ' + ap;
}
function fmtHm_(s) { const m = hmToMin_(s); return Math.floor(m / 60) + ':' + String(m % 60).padStart(2, '0'); }

/* =========================================================
   設定
   ========================================================= */
function settings_() {
  const o = {};
  readAll_('Settings').forEach(r => { o[String(r.key)] = String(r.value); });
  DEFAULT_SETTINGS.forEach(d => { if (!(d[0] in o)) o[d[0]] = d[1]; });
  return o;
}
function setSetting_(key, value) {
  const rows = readAll_('Settings');
  const r = rows.find(x => String(x.key) === key);
  if (r) { r.value = value; writeRow_('Settings', r); }
  else writeRow_('Settings', { key: key, value: value, note: '' });
}
function hoursInfo_(st) {
  const nowM = hmToMin_(hm_());
  const open = hmToMin_(st.open_time), close = hmToMin_(st.close_time);
  const closedToday = String(st.closed_dates || '').split(/[,\s]+/).filter(Boolean).indexOf(today_()) >= 0;
  const inHours = nowM >= open && nowM < close;
  return {
    public: bool_(st.service_public),
    enabled: bool_(st.ordering_enabled),
    closed_today: closedToday,
    in_hours: inHours,
    open_now: bool_(st.service_public) && bool_(st.ordering_enabled) && !closedToday && inHours,
    open_time: st.open_time, close_time: st.close_time,
    label_en: fmt12_(st.open_time) + ' – ' + fmt12_(st.close_time),
    label_ja: fmtHm_(st.open_time) + '〜' + fmtHm_(st.close_time)
  };
}
function deliverySlots_(st) {
  const s = hmToMin_(st.delivery_start), e = hmToMin_(st.delivery_end), step = Math.max(10, int_(st.slot_minutes) || 30);
  const out = [];
  for (let m = s; m <= e; m += step) out.push(Math.floor(m / 60) + ':' + String(m % 60).padStart(2, '0'));
  return out;
}

/* =========================================================
   宿泊者向け
   ========================================================= */
function availability_(w) {
  if (w.status === 'Unavailable') return 'unavailable';
  if (w.status === 'Subject to Availability') return 'subject';
  return int_(w.stock) > 0 ? 'available' : 'soldout';
}
function publicMenu_() {
  const st = settings_();
  const hours = hoursInfo_(st);
  const wines = hours.public ? readAll_('Wines')
    .filter(w => bool_(w.public) && !bool_(w.archived) && int_(w.price) > 0)
    .sort(bySort_)
    .map(w => ({
      id: String(w.id), category: String(w.category), name: String(w.name), producer: String(w.producer), region: String(w.region),
      vintage: String(w.vintage), grapes: String(w.grapes), volume: String(w.volume), desc_ja: String(w.desc_ja), desc_en: String(w.desc_en),
      price: int_(w.price), featured: bool_(w.featured), photo: String(w.photo_url), availability: availability_(w)
    })) : [];
  const cats = readAll_('Categories').sort(bySort_)
    .filter(c => wines.some(w => w.category === String(c.id)))
    .map(c => ({ id: String(c.id), label: String(c.label), label_ja: String(c.label_ja || c.label) }));
  return {
    hours: hours, categories: cats, wines: wines,
    provider: { ja: st.provider_ja, en: st.provider_en },
    slots: deliverySlots_(st), max_qty: int_(st.max_qty) || 12, today: today_()
  };
}

function createOrder_(req) {
  const st = settings_();
  const hours = hoursInfo_(st);
  if (!hours.public) fail_('not_public', 'not_public');
  if (!hours.open_now) fail_('closed', 'closed');
  const name = clean_(req.name, 80), contact = clean_(req.contact, 120);
  const method = ['Email', 'WhatsApp', 'LINE', 'Phone'].indexOf(req.contact_method) >= 0 ? req.contact_method : 'Email';
  if (!name || !contact) fail_('missing', 'invalid');
  if (req.age !== true) fail_('age', 'age');
  const items = Array.isArray(req.items) ? req.items.slice(0, 30) : [];
  if (!items.length) fail_('empty', 'invalid');
  const maxQ = int_(st.max_qty) || 12;
  const date = /^\d{4}-\d{2}-\d{2}$/.test(req.delivery_date || '') ? req.delivery_date : today_();
  const slots = deliverySlots_(st);
  const time = req.delivery_time === 'ASAP' || slots.indexOf(req.delivery_time) >= 0 ? req.delivery_time : 'ASAP';
  const rid = clean_(req.request_id, 64);
  const cache = CacheService.getScriptCache();

  const order = lock_(() => {
    if (rid) { const prev = cache.get('rid:' + rid); if (prev) return { order_no: prev, duplicate: true }; }
    const burst = int_(cache.get('burst')) + 1;
    if (burst > 15) fail_('busy', 'busy');
    cache.put('burst', String(burst), 600);
    const map = {};
    readAll_('Wines').forEach(w => { map[String(w.id)] = w; });
    const lines = [];
    const seen = {};
    items.forEach(it => {
      const id = String(it.id || ''), qty = int_(it.qty);
      const w = map[id];
      if (!w || seen[id]) fail_('invalid item', 'invalid');
      seen[id] = 1;
      if (!bool_(w.public) || bool_(w.archived) || int_(w.price) <= 0) fail_(String(w.name), 'unavailable');
      if (qty < 1 || qty > maxQ) fail_('qty', 'invalid');
      const av = availability_(w);
      if (av === 'soldout' || av === 'unavailable') fail_(String(w.name), 'unavailable');
      if (av === 'available' && qty > int_(w.stock)) fail_(String(w.name), 'insufficient');
      lines.push({ id: id, name: String(w.name), producer: String(w.producer), vintage: String(w.vintage), volume: String(w.volume), price: int_(w.price), qty: qty, photo: String(w.photo_url) });
    });
    const total = lines.reduce((s, l) => s + l.price * l.qty, 0);
    const no = int_(st.next_order_no) || 1;
    setSetting_('next_order_no', String(no + 1));
    const o = {
      order_no: String(no).padStart(5, '0'), created_at: now_(), status: 'New Request', name: name, contact: contact,
      contact_method: method, reservation: clean_(req.reservation, 40), delivery_date: date, delivery_time: time,
      notes: clean_(req.notes, 500), lang: req.lang === 'ja' ? 'ja' : 'en', items_json: JSON.stringify(lines), total: total,
      reserved_json: '', payment_status: '', request_id: rid, updated_at: now_(), updated_by: 'guest',
      history_json: JSON.stringify([{ at: now_(), by: 'guest', s: 'New Request' }])
    };
    writeRow_('Orders', o);
    if (rid) cache.put('rid:' + rid, o.order_no, 21600);
    return o;
  });
  if (order.duplicate) return { order_no: order.order_no };
  try { notifyAdmin_('新規注文 #' + order.order_no, orderText_(order) + '\n\n在庫と配達可否を確認してください。'); } catch (e) { console.error(e); }
  try { guestAck_(order, st); } catch (e) { console.error(e); }
  return { order_no: order.order_no };
}

/* 滞在中のご要望・お困りごと（宿泊者から管理人へ。ログイン不要） */
const FEEDBACK_CATS = ['設備の不具合', '備品が足りない', '清掃', '騒音・周辺のこと', 'ご要望', 'その他'];
function feedback_(req) {
  const text = clean_(req.text, 2000);
  if (!text) fail_('empty', 'invalid');
  const cache = CacheService.getScriptCache();
  const n = int_(cache.get('fb_burst')) + 1;
  if (n > 10) fail_('busy', 'busy');
  cache.put('fb_burst', String(n), 600);
  const cat = FEEDBACK_CATS.indexOf(req.category) >= 0 ? req.category : 'その他';
  const row = { at: now_(), category: cat, text: text, name: clean_(req.name, 80), contact: clean_(req.contact, 120), lang: req.lang === 'en' ? 'en' : 'ja', status: '未対応', staff_memo: '' };
  lock_(() => {
    let s = ss_().getSheetByName('Feedback');
    if (!s) { s = ss_().insertSheet('Feedback'); s.getRange(1, 1, 1, SCHEMA.Feedback.length).setValues([SCHEMA.Feedback]); s.setFrozenRows(1); }
    writeRow_('Feedback', row);
  });
  try {
    notifyAdmin_('滞在中のご要望・お困りごと：' + cat, '日時：' + row.at + '\n種類：' + cat + '\nお名前：' + (row.name || '（未記入）') + '\n連絡先：' + (row.contact || '（未記入）') + '\n\n' + text + '\n\nできるだけ早く対応してください。スプレッドシートの「Feedback」シートにも記録されています。');
  } catch (e) { console.error(e); }
  return { received: true };
}

function guestAck_(o, st) {
  if (!bool_(st.guest_ack_email)) return;
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(o.contact)) return;
  const items = JSON.parse(o.items_json).map(l => '・' + l.name + ' × ' + l.qty).join('\n');
  const en = 'Thank you for your request.\n\nWe will check availability with our restaurant and confirm your delivery arrangements. Once confirmed, we will send you a secure payment link.\n\nPlease note that some wines may be unavailable depending on current stock.\n\nOrder: #' + o.order_no + '\n' + items + '\n\nThis is not a confirmed order and no payment has been taken.\n\nThe Black Residence';
  const ja = 'ご注文リクエストありがとうございます。\n\nレストランに在庫を確認し、お届けの手配が整いましたら、安全なお支払いリンクをお送りします。\n在庫状況により、ご用意できない場合がございます。\n\n※この時点ではご注文は確定しておらず、お支払いも発生していません。\n\n';
  MailApp.sendEmail({ to: o.contact, subject: 'THE BLACK RESIDENCE — Wine request #' + o.order_no, body: (o.lang === 'ja' ? ja : '') + en, name: 'THE BLACK RESIDENCE' });
}

/* =========================================================
   認証（管理画面）
   ========================================================= */
function pepper_() {
  let p = prop_('PASS_PEPPER');
  if (!p) { p = Utilities.getUuid() + Utilities.getUuid(); setProp_('PASS_PEPPER', p); }
  return p;
}
function hashPw_(pw, salt) {
  let h = salt + ':' + pw;
  const key = pepper_();
  for (let i = 0; i < 300; i++) h = Utilities.base64Encode(Utilities.computeHmacSha256Signature(h, key));
  return h;
}
function b64u_(s) { return Utilities.base64EncodeWebSafe(s).replace(/=+$/, ''); }
function sign_(payload) {
  let sec = prop_('TOKEN_SECRET');
  if (!sec) { sec = Utilities.getUuid() + Utilities.getUuid(); setProp_('TOKEN_SECRET', sec); }
  return b64u_(Utilities.computeHmacSha256Signature(payload, sec));
}
function login_(req) {
  const name = clean_(req.name, 40), pw = String(req.password || '');
  const cache = CacheService.getScriptCache();
  const key = 'fail:' + name.toLowerCase();
  const fails = int_(cache.get(key));
  if (fails >= 5 || int_(cache.get('fail:all')) >= 30) fail_('ログインに続けて失敗したため、15分ほど待ってから再度お試しください', 'locked');
  const staff = readAll_('Staff').find(s => String(s.name).toLowerCase() === name.toLowerCase() && bool_(s.active));
  if (!staff || hashPw_(pw, String(staff.salt)) !== String(staff.pass_hash)) {
    cache.put(key, String(fails + 1), 900);
    cache.put('fail:all', String(int_(cache.get('fail:all')) + 1), 900);
    if (fails + 1 === 5) { try { notifyAdmin_('ログイン失敗の警告', '管理画面で「' + name + '」のログインに5回失敗しました。心当たりがない場合はパスワードを変更してください。'); } catch (e) { } }
    fail_('名前またはパスワードが違います', 'auth');
  }
  cache.remove(key);
  const exp = Date.now() + 14 * 24 * 3600 * 1000;
  const payload = b64u_(JSON.stringify({ u: String(staff.name), exp: exp, v: int_(prop_('TOKEN_VER')) }));
  audit_({ name: staff.name }, 'login', '');
  return { token: payload + '.' + sign_(payload), name: String(staff.name), role: String(staff.role) };
}
function auth_(token) {
  const t = String(token || '');
  const i = t.lastIndexOf('.');
  if (i < 0) fail_('ログインしてください', 'auth');
  const payload = t.slice(0, i), sig = t.slice(i + 1);
  if (sign_(payload) !== sig) fail_('ログインしてください', 'auth');
  let d;
  try { d = JSON.parse(Utilities.newBlob(Utilities.base64DecodeWebSafe(payload)).getDataAsString()); } catch (e) { fail_('ログインしてください', 'auth'); }
  if (!d || d.exp < Date.now() || d.v !== int_(prop_('TOKEN_VER'))) fail_('ログインの有効期限が切れました', 'auth');
  const staff = readAll_('Staff').find(s => String(s.name) === d.u && bool_(s.active));
  if (!staff) fail_('ログインしてください', 'auth');
  return { name: String(staff.name), role: String(staff.role) === 'owner' ? 'owner' : 'staff' };
}
function staffList_() {
  return readAll_('Staff').map(s => ({ name: String(s.name), role: String(s.role), active: bool_(s.active), created_at: String(s.created_at) }));
}
function staffSave_(req, user) {
  const name = clean_(req.name, 40);
  if (!name) fail_('名前を入力してください');
  return lock_(() => {
    const rows = readAll_('Staff');
    let s = rows.find(x => String(x.name).toLowerCase() === name.toLowerCase());
    if (!s) {
      if (!req.password) fail_('新しいスタッフにはパスワードが必要です');
      s = { name: name, created_at: now_() };
    }
    if (req.role) s.role = req.role === 'owner' ? 'owner' : 'staff';
    if (req.active !== undefined) s.active = req.active ? 'TRUE' : 'FALSE';
    if (s.active === undefined || s.active === '') s.active = 'TRUE';
    if (req.password) setPw_(s, req.password);
    const owners = rows.filter(x => x !== s && String(x.role) === 'owner' && bool_(x.active)).length + (s.role === 'owner' && bool_(s.active) ? 1 : 0);
    if (owners < 1) fail_('有効なオーナーが最低1人必要です');
    writeRow_('Staff', s);
    audit_(user, 'staff_save', name);
    return staffList_();
  });
}
function setPw_(s, pw) {
  pw = String(pw);
  if (pw.length < 10) fail_('パスワードは10文字以上にしてください');
  s.salt = Utilities.getUuid();
  s.pass_hash = hashPw_(pw, s.salt);
}
function passwordChange_(req, user) {
  return lock_(() => {
    const s = readAll_('Staff').find(x => String(x.name) === user.name);
    if (!s || hashPw_(String(req.current || ''), String(s.salt)) !== String(s.pass_hash)) fail_('現在のパスワードが違います');
    setPw_(s, req.password);
    writeRow_('Staff', s);
    audit_(user, 'password_change', '');
    return true;
  });
}

/* =========================================================
   ダッシュボード
   ========================================================= */
function dashboard_() {
  const st = settings_();
  const orders = readAll_('Orders');
  const wines = readAll_('Wines').filter(w => !bool_(w.archived));
  const today = today_();
  const c = s => orders.filter(o => s.indexOf(String(o.status)) >= 0).length;
  const low = int_(st.low_stock);
  return {
    new_requests: c(['New Request']),
    open: c(['Checking Availability', 'Awaiting Guest Confirmation', 'Confirmed']),
    awaiting_payment: c(['Awaiting Payment']),
    to_deliver: c(['Paid', 'Out for Delivery']),
    today_sales: orders.filter(o => ['Paid', 'Out for Delivery', 'Delivered'].indexOf(String(o.status)) >= 0 && String(o.paid_at).slice(0, 10) === today)
      .reduce((s, o) => s + int_(o.total), 0),
    sold_out: wines.filter(w => bool_(w.public) && availability_(w) === 'soldout').map(w => String(w.name)),
    low_stock: wines.filter(w => bool_(w.public) && w.status === 'Available' && int_(w.stock) > 0 && int_(w.stock) <= low).map(w => String(w.name) + '（残' + int_(w.stock) + '）'),
    hours: hoursInfo_(st),
    square: squareStatus_()
  };
}

/* =========================================================
   注文
   ========================================================= */
function orderOut_(o) {
  return {
    order_no: String(o.order_no), created_at: String(o.created_at), status: String(o.status), name: String(o.name), contact: String(o.contact),
    contact_method: String(o.contact_method), reservation: String(o.reservation), delivery_date: String(o.delivery_date),
    delivery_time: String(o.delivery_time), notes: String(o.notes), lang: String(o.lang), items: safeJson_(o.items_json, []),
    total: int_(o.total), reserved: !!String(o.reserved_json), payment_url: String(o.payment_url),
    payment_auto: !!String(o.sq_order_id), payment_status: String(o.payment_status), payment_deadline: String(o.payment_deadline),
    paid_at: String(o.paid_at), sq_payment_id: String(o.sq_payment_id), staff_memo: String(o.staff_memo),
    updated_at: String(o.updated_at), updated_by: String(o.updated_by), delivered_at: String(o.delivered_at),
    history: safeJson_(o.history_json, [])
  };
}
function safeJson_(s, d) { try { return s ? JSON.parse(s) : d; } catch (e) { return d; } }
function findOrder_(no) {
  const o = readAll_('Orders').find(x => String(x.order_no) === String(no));
  if (!o) fail_('注文が見つかりません', 'not_found');
  return o;
}
function listOrders_(req) {
  let rows = readAll_('Orders');
  if (req.status) rows = rows.filter(o => String(o.status) === req.status);
  if (req.active) rows = rows.filter(o => ['Delivered', 'Cancelled', 'Expired'].indexOf(String(o.status)) < 0);
  rows.sort((a, b) => String(b.created_at).localeCompare(String(a.created_at)));
  return rows.slice(0, int_(req.limit) || 150).map(orderOut_);
}
function pushHistory_(o, user, s, note) {
  const h = safeJson_(o.history_json, []);
  h.push({ at: now_(), by: user ? user.name : 'system', s: s, note: note || '' });
  o.history_json = JSON.stringify(h.slice(-40));
  o.updated_at = now_();
  o.updated_by = user ? user.name : 'system';
}

/* 在庫の確保（注文承認時）。二重に減らさないよう reserved_json で管理 */
function reserve_(o, user) {
  if (String(o.reserved_json)) return;
  const lines = safeJson_(o.items_json, []);
  const wines = readAll_('Wines');
  const map = {}; wines.forEach(w => { map[String(w.id)] = w; });
  const short = [];
  lines.forEach(l => {
    const w = map[l.id];
    if (!w) { short.push(l.name + '（商品なし）'); return; }
    if (w.status === 'Available' && int_(w.stock) < l.qty) short.push(l.name + '（在庫' + int_(w.stock) + '）');
  });
  if (short.length) fail_('在庫が足りません：' + short.join('、') + '。在庫を追加するか、注文内容を変更してください', 'insufficient');
  const reserved = [];
  lines.forEach(l => {
    const w = map[l.id];
    const take = w.status === 'Available' ? l.qty : Math.min(l.qty, Math.max(0, int_(w.stock)));
    if (take > 0) { changeStock_(w, -take, '注文 #' + o.order_no + ' 確保', user); }
    reserved.push({ id: l.id, qty: take });
    w.sold_count = int_(w.sold_count) + l.qty;
    writeRow_('Wines', w);
  });
  o.reserved_json = JSON.stringify(reserved);
}
/* 在庫を戻す（キャンセル・期限切れ・内容変更時） */
function unreserve_(o, user, reason) {
  const res = safeJson_(o.reserved_json, null);
  if (!res) return;
  const wines = readAll_('Wines');
  const lines = safeJson_(o.items_json, []);
  res.forEach(r => {
    const w = wines.find(x => String(x.id) === r.id);
    if (!w) return;
    if (r.qty > 0) changeStock_(w, r.qty, '注文 #' + o.order_no + ' ' + reason, user);
    const l = lines.find(x => x.id === r.id);
    w.sold_count = Math.max(0, int_(w.sold_count) - (l ? l.qty : 0));
    writeRow_('Wines', w);
  });
  o.reserved_json = '';
}

function orderStatus_(req, user) {
  const to = String(req.status || '');
  if (STATUSES.indexOf(to) < 0) fail_('ステータスが不正です');
  return lock_(() => {
    const o = findOrder_(req.order_no);
    setStatus_(o, to, user, req);
    writeRow_('Orders', o);
    audit_(user, 'order_status', o.order_no + ' → ' + to);
    return orderOut_(o);
  });
}
function setStatus_(o, to, user, req) {
  const from = String(o.status);
  if (from === to) return;
  const paid = String(o.payment_status) === 'PAID';
  if (to === 'Paid') fail_('決済完了は「決済状況を確認」または「決済を確認済みにする」から記録してください');
  if (to === 'Awaiting Payment' && !String(o.payment_url)) fail_('先に決済URLを発行または登録してください');
  if (['Out for Delivery', 'Delivered'].indexOf(to) >= 0 && !paid) fail_('決済完了前は配達に進めません');
  if (['Cancelled', 'Expired'].indexOf(to) >= 0) {
    if (paid && user.role !== 'owner') fail_('決済済みの注文のキャンセルはオーナーのみ可能です（返金はSquareで行ってください）', 'forbidden');
    if (!paid) closePaymentLink_(o, user);
    unreserve_(o, user, to === 'Cancelled' ? 'キャンセル' : '期限切れ');
  }
  if (to === 'Confirmed' || (['Awaiting Payment'].indexOf(to) >= 0)) reserve_(o, user);
  if (to === 'Delivered') o.delivered_at = now_();
  o.status = to;
  pushHistory_(o, user, to, req && req.note);
}
/* 未払いの決済リンクを閉じる。Squareで支払い済みなら閉じずに止める */
function closePaymentLink_(o, user) {
  if (String(o.sq_order_id) && sqReady_()) {
    const r = sqCheck_(o);
    if (r.paid) { markPaid_(o, r, user); writeRow_('Orders', o); fail_('Squareで支払いが完了していました。キャンセルせず「決済完了」に更新しました', 'paid'); }
    if (String(o.payment_link_id)) { try { sq_('delete', '/v2/online-checkout/payment-links/' + o.payment_link_id); } catch (e) { } }
  }
  o.payment_link_id = ''; o.payment_url = ''; o.sq_order_id = ''; o.payment_deadline = '';
}
function orderMemo_(req, user) {
  return lock_(() => { const o = findOrder_(req.order_no); o.staff_memo = clean_(req.memo, 1000); o.updated_at = now_(); o.updated_by = user.name; writeRow_('Orders', o); return orderOut_(o); });
}
function orderDelivery_(req, user) {
  return lock_(() => {
    const o = findOrder_(req.order_no);
    if (req.date !== undefined) o.delivery_date = clean_(req.date, 20);
    if (req.time !== undefined) o.delivery_time = clean_(req.time, 20);
    pushHistory_(o, user, String(o.status), '配達予定 ' + o.delivery_date + ' ' + o.delivery_time);
    writeRow_('Orders', o); return orderOut_(o);
  });
}
/* 内容変更（数量変更・削除・代替商品）。変更後は宿泊者の確認待ちにする */
function orderItems_(req, user) {
  return lock_(() => {
    const o = findOrder_(req.order_no);
    if (String(o.payment_status) === 'PAID') fail_('決済済みの注文は変更できません');
    if (['Cancelled', 'Expired', 'Delivered'].indexOf(String(o.status)) >= 0) fail_('この注文は変更できません');
    const items = Array.isArray(req.items) ? req.items : [];
    const old = safeJson_(o.items_json, []);
    const map = {}; readAll_('Wines').forEach(w => { map[String(w.id)] = w; });
    const lines = [];
    items.forEach(it => {
      const qty = int_(it.qty); if (qty <= 0) return;
      const prev = old.find(l => l.id === it.id);
      const w = map[String(it.id)];
      if (!w && !prev) fail_('商品が見つかりません');
      const base = prev || {};
      lines.push({ id: String(it.id), name: w ? String(w.name) : base.name, producer: w ? String(w.producer) : base.producer, vintage: w ? String(w.vintage) : base.vintage, volume: w ? String(w.volume) : base.volume, price: prev ? prev.price : int_(w.price), qty: qty, photo: w ? String(w.photo_url) : base.photo });
    });
    if (!lines.length) fail_('商品が0件になります。取り消す場合はキャンセルしてください');
    closePaymentLink_(o, user);
    unreserve_(o, user, '内容変更');
    o.items_json = JSON.stringify(lines);
    o.total = lines.reduce((s, l) => s + l.price * l.qty, 0);
    o.status = 'Awaiting Guest Confirmation';
    pushHistory_(o, user, o.status, '内容を変更 ¥' + o.total);
    writeRow_('Orders', o);
    audit_(user, 'order_items', o.order_no);
    return orderOut_(o);
  });
}

/* ---------- 決済URL ---------- */
function orderCreateLink_(req, user) {
  if (!sqReady_()) fail_('Squareがまだ接続されていません。設定画面から接続するか、決済URLを手動で登録してください', 'square_not_connected');
  return lock_(() => {
    const o = findOrder_(req.order_no);
    if (['Confirmed', 'Awaiting Payment'].indexOf(String(o.status)) < 0) fail_('注文を承認してから決済URLを発行してください');
    if (String(o.payment_status) === 'PAID') fail_('この注文は決済済みです');
    reserve_(o, user);
    if (String(o.sq_order_id)) closePaymentLink_(o, user);
    const lines = safeJson_(o.items_json, []);
    const loc = prop_('SQUARE_LOCATION_ID');
    const body = {
      idempotency_key: 'BR-' + o.order_no + '-' + Utilities.getUuid().slice(0, 12),
      description: 'THE BLACK RESIDENCE wine #' + o.order_no,
      order: {
        location_id: loc, reference_id: 'BR-' + o.order_no,
        line_items: lines.map(l => ({ name: (l.name + (l.vintage ? ' ' + l.vintage : '')).slice(0, 500), quantity: String(l.qty), base_price_money: { amount: l.price, currency: 'JPY' } }))
      },
      checkout_options: { allow_tipping: false, ask_for_shipping_address: false, enable_coupon: false, enable_loyalty: false },
      payment_note: 'THE BLACK RESIDENCE #' + o.order_no
    };
    const r = sq_('post', '/v2/online-checkout/payment-links', body);
    const link = r.payment_link || {};
    const sqOrder = (r.related_resources && r.related_resources.orders && r.related_resources.orders[0]) || {};
    const sqTotal = sqOrder.total_money ? sqOrder.total_money.amount : null;
    if (sqTotal !== null && sqTotal !== int_(o.total)) {
      try { sq_('delete', '/v2/online-checkout/payment-links/' + link.id); } catch (e) { }
      fail_('Square側の金額（¥' + sqTotal + '）が注文金額（¥' + o.total + '）と一致しないため、決済URLを取り消しました');
    }
    o.payment_url = link.url; o.payment_link_id = link.id; o.sq_order_id = link.order_id || sqOrder.id || '';
    o.payment_status = 'PENDING';
    const hrs = num_(settings_().payment_deadline_hours) || 3;
    o.payment_deadline = Utilities.formatDate(new Date(Date.now() + hrs * 3600 * 1000), TZ, 'yyyy-MM-dd HH:mm:ss');
    o.status = 'Awaiting Payment';
    pushHistory_(o, user, o.status, 'Square決済URLを発行');
    writeRow_('Orders', o);
    audit_(user, 'create_link', o.order_no);
    return orderOut_(o);
  });
}
function orderSetLink_(req, user) {
  const url = clean_(req.url, 600);
  let host = '';
  const m = url.match(/^https:\/\/([^\/?#]+)/i);
  if (m) host = m[1].toLowerCase();
  const ok = /(^|\.)square\.link$|(^|\.)squareup\.com$|(^|\.)squareupsandbox\.com$|(^|\.)square\.site$/.test(host);
  if (!ok) fail_('SquareのURL（https://square.link/… など）を入力してください');
  return lock_(() => {
    const o = findOrder_(req.order_no);
    if (String(o.payment_status) === 'PAID') fail_('この注文は決済済みです');
    if (['Confirmed', 'Awaiting Payment'].indexOf(String(o.status)) < 0) fail_('注文を承認してから決済URLを登録してください');
    reserve_(o, user);
    if (String(o.sq_order_id)) closePaymentLink_(o, user);
    o.payment_url = url; o.payment_link_id = ''; o.sq_order_id = ''; o.payment_status = 'PENDING';
    const hrs = num_(settings_().payment_deadline_hours) || 3;
    o.payment_deadline = Utilities.formatDate(new Date(Date.now() + hrs * 3600 * 1000), TZ, 'yyyy-MM-dd HH:mm:ss');
    o.status = 'Awaiting Payment';
    pushHistory_(o, user, o.status, '決済URLを手動登録');
    writeRow_('Orders', o);
    audit_(user, 'set_link', o.order_no);
    return orderOut_(o);
  });
}
function orderCheckPayment_(req, user) {
  return lock_(() => {
    const o = findOrder_(req.order_no);
    if (!String(o.sq_order_id)) fail_('手動登録のURLは自動確認できません。Squareアプリで入金を確認し、「決済を確認済みにする」を使ってください');
    if (!sqReady_()) fail_('Squareが接続されていません', 'square_not_connected');
    const r = sqCheck_(o);
    if (r.paid) { markPaid_(o, r, user); writeRow_('Orders', o); return { paid: true, order: orderOut_(o) }; }
    return { paid: false, state: r.state, order: orderOut_(o) };
  });
}
/* 手動登録URLの場合のみ：Squareの取引IDを入力して決済済みにする */
function orderConfirmPayment_(req, user) {
  return lock_(() => {
    const o = findOrder_(req.order_no);
    if (String(o.sq_order_id)) fail_('自動発行の決済URLは「決済状況を確認」でSquareの取引と照合してください');
    if (String(o.status) !== 'Awaiting Payment') fail_('決済待ちの注文ではありません');
    const txn = clean_(req.txn_id, 80);
    if (txn.length < 4) fail_('Squareの取引ID（レシート番号）を入力してください');
    markPaid_(o, { payment_id: txn, at: now_(), manual: true }, user);
    writeRow_('Orders', o);
    audit_(user, 'confirm_payment_manual', o.order_no + ' ' + txn);
    return orderOut_(o);
  });
}
function markPaid_(o, r, user) {
  o.payment_status = 'PAID';
  o.paid_at = now_();
  o.sq_payment_id = r.payment_id || '';
  if (['Awaiting Payment', 'Confirmed', 'Expired', 'Cancelled'].indexOf(String(o.status)) >= 0) o.status = 'Paid';
  pushHistory_(o, user, 'Paid', r.manual ? '手動で決済確認' : 'Squareで決済を確認');
}

/* =========================================================
   ワイン（商品）
   ========================================================= */
function wineOut_(w) {
  return {
    id: String(w.id), category: String(w.category), name: String(w.name), producer: String(w.producer), region: String(w.region),
    vintage: String(w.vintage), grapes: String(w.grapes), volume: String(w.volume), desc_ja: String(w.desc_ja), desc_en: String(w.desc_en),
    price: int_(w.price), stock: int_(w.stock), status: String(w.status) || 'Available', public: bool_(w.public), featured: bool_(w.featured),
    sort: num_(w.sort), photo_url: String(w.photo_url), archived: bool_(w.archived), sold_count: int_(w.sold_count),
    availability: availability_(w), updated_at: String(w.updated_at), updated_by: String(w.updated_by)
  };
}
function listWines_() {
  const st = settings_();
  return {
    wines: readAll_('Wines').sort(bySort_).map(wineOut_),
    categories: readAll_('Categories').sort(bySort_).map(c => ({ id: String(c.id), label: String(c.label), label_ja: String(c.label_ja) })),
    low_stock: int_(st.low_stock)
  };
}
function findWine_(rows, id) { const w = rows.find(x => String(x.id) === String(id)); if (!w) fail_('商品が見つかりません', 'not_found'); return w; }
function wineSave_(req, user) {
  const d = req.wine || {};
  return lock_(() => {
    const rows = readAll_('Wines');
    const cats = readAll_('Categories').map(c => String(c.id));
    let w;
    if (d.id) w = findWine_(rows, d.id);
    else {
      w = { id: 'w' + Utilities.getUuid().replace(/-/g, '').slice(0, 10), stock: 0, status: 'Available', public: 'FALSE', archived: 'FALSE', sold_count: 0,
        sort: rows.reduce((m, x) => Math.max(m, num_(x.sort)), 0) + 10 };
    }
    const name = d.name !== undefined ? clean_(d.name, 160) : String(w.name || '');
    if (!name) fail_('ワイン名を入力してください');
    w.name = name;
    ['producer', 'region', 'vintage', 'grapes', 'volume'].forEach(k => { if (d[k] !== undefined) w[k] = clean_(d[k], 160); });
    ['desc_ja', 'desc_en'].forEach(k => { if (d[k] !== undefined) w[k] = clean_(d[k], 1500); });
    if (d.category !== undefined) { if (cats.indexOf(String(d.category)) < 0) fail_('カテゴリーを選んでください'); w.category = d.category; }
    if (!w.category) w.category = cats[0] || '';
    if (d.price !== undefined) { const p = int_(d.price); if (p < 0 || p > 10000000) fail_('価格が不正です'); w.price = p; }
    if (d.status !== undefined) { if (WINE_STATUSES.indexOf(d.status) < 0) fail_('販売状態が不正です'); w.status = d.status; }
    if (d.public !== undefined) w.public = d.public ? 'TRUE' : 'FALSE';
    if (d.featured !== undefined) w.featured = d.featured ? 'TRUE' : 'FALSE';
    if (bool_(w.public) && !int_(w.price)) fail_('公開するには価格を入力してください');
    if (d.stock !== undefined && !d.id) { const s = int_(d.stock); if (s < 0) fail_('在庫数は0以上にしてください'); if (s) { w.updated_at = now_(); writeRow_('Wines', w); changeStock_(w, s, '新規登録', user); } }
    w.updated_at = now_(); w.updated_by = user.name;
    writeRow_('Wines', w);
    audit_(user, 'wine_save', w.id + ' ' + w.name);
    return wineOut_(w);
  });
}
function wineDuplicate_(req, user) {
  return lock_(() => {
    const rows = readAll_('Wines');
    const src = findWine_(rows, req.id);
    const w = {};
    SCHEMA.Wines.forEach(k => { w[k] = src[k]; });
    w.id = 'w' + Utilities.getUuid().replace(/-/g, '').slice(0, 10);
    w.name = String(src.name) + '（コピー）';
    w.stock = 0; w.public = 'FALSE'; w.archived = 'FALSE'; w.sold_count = 0; w.featured = 'FALSE';
    w.photo_id = ''; // 写真ファイルは共有しない（元の削除で消えないように URL だけ引き継ぐ）
    w.sort = num_(src.sort) + 1; w.updated_at = now_(); w.updated_by = user.name;
    writeRow_('Wines', w);
    audit_(user, 'wine_duplicate', src.id + ' → ' + w.id);
    return wineOut_(w);
  });
}
function wineArchive_(req, user) {
  return lock_(() => {
    const w = findWine_(readAll_('Wines'), req.id);
    w.archived = req.archived ? 'TRUE' : 'FALSE';
    if (req.archived) w.public = 'FALSE';
    w.updated_at = now_(); w.updated_by = user.name;
    writeRow_('Wines', w);
    audit_(user, req.archived ? 'wine_archive' : 'wine_restore', w.id);
    return wineOut_(w);
  });
}
/* 完全削除は販売履歴のない商品だけ（履歴がある商品はアーカイブ） */
function wineDelete_(req, user) {
  return lock_(() => {
    const w = findWine_(readAll_('Wines'), req.id);
    const used = readAll_('Orders').some(o => String(o.items_json).indexOf('"id":"' + w.id + '"') >= 0);
    if (used || int_(w.sold_count) > 0) fail_('注文履歴がある商品は削除できません。アーカイブしてください');
    if (String(w.photo_id)) { try { DriveApp.getFileById(String(w.photo_id)).setTrashed(true); } catch (e) { } }
    sheet_('Wines').deleteRow(w._row);
    audit_(user, 'wine_delete', w.id + ' ' + w.name);
    return true;
  });
}
/* =========================================================
   備品・設備（Items シート）
   スプレッドシートで直接編集しても、管理画面から編集してもOK
   使い方（how_to）は1行に1ステップ
   ========================================================= */
const ITEM_CATS = { 'キッチン': 'Kitchen', 'リビング': 'Living room', 'ダイニング': 'Dining', '寝室': 'Bedroom', 'バス・洗面': 'Bath & washroom',
  'トイレ': 'Toilet', '洗濯': 'Laundry', '清掃': 'Cleaning', '暖房・空調': 'Heating & air', 'ネット・電気': 'Internet & power',
  '屋外': 'Outdoors', 'ゴミ': 'Rubbish', '安全・救急': 'Safety & first aid', 'その他': 'Other' };
function driveImg_(u) {
  u = String(u || '').trim();
  if (!u) return '';
  const m = u.match(/drive\.google\.com\/(?:file\/d\/|open\?id=|uc\?(?:export=\w+&)?id=)([A-Za-z0-9_-]{20,})/);
  if (m) return 'https://lh3.googleusercontent.com/d/' + m[1] + '=w1200';
  return /^https:\/\//.test(u) ? u : '';
}
function itemOut_(r, admin) {
  const o = {
    id: String(r.id), category: String(r.category), category_en: ITEM_CATS[String(r.category)] || String(r.category),
    name_ja: String(r.name_ja), name_en: String(r.name_en), keywords: String(r.keywords),
    location_ja: String(r.location_ja), location_en: String(r.location_en), model: String(r.model),
    how_to_ja: String(r.how_to_ja), how_to_en: String(r.how_to_en), notes_ja: String(r.notes_ja), notes_en: String(r.notes_en),
    photo: driveImg_(r.photo_url), location_photo: driveImg_(r.location_photo_url), sort: num_(r.sort)
  };
  if (admin) { o.public = bool_(r.public); o.updated_at = String(r.updated_at); o.updated_by = String(r.updated_by); }
  return o;
}
function itemsSorted_() {
  const cats = Object.keys(ITEM_CATS);
  const ci = c => { const i = cats.indexOf(String(c)); return i < 0 ? 99 : i; };
  return readAll_('Items').filter(r => String(r.id) && (String(r.name_ja) || String(r.name_en)))
    .sort((a, b) => ci(a.category) - ci(b.category) || num_(a.sort) - num_(b.sort));
}
function publicItems_() {
  return { items: itemsSorted_().filter(r => bool_(r.public)).map(r => itemOut_(r, false)), categories: ITEM_CATS };
}
function itemsList_() {
  return { items: itemsSorted_().map(r => itemOut_(r, true)), categories: ITEM_CATS };
}
function itemSave_(req, user) {
  const d = req.item || {};
  return lock_(() => {
    const rows = readAll_('Items');
    let r;
    if (d.id) { r = rows.find(x => String(x.id) === String(d.id)); if (!r) fail_('備品が見つかりません', 'not_found'); }
    else r = { id: 'i' + Utilities.getUuid().replace(/-/g, '').slice(0, 8), public: 'TRUE', sort: rows.reduce((m, x) => Math.max(m, num_(x.sort)), 0) + 10 };
    ['category', 'name_ja', 'name_en', 'location_ja', 'location_en', 'model'].forEach(k => { if (d[k] !== undefined) r[k] = clean_(d[k], 160); });
    ['keywords'].forEach(k => { if (d[k] !== undefined) r[k] = clean_(d[k], 500); });
    ['how_to_ja', 'how_to_en', 'notes_ja', 'notes_en'].forEach(k => { if (d[k] !== undefined) r[k] = String(d[k] == null ? '' : d[k]).replace(/\r/g, '').slice(0, 4000); });
    if (d.public !== undefined) r.public = d.public ? 'TRUE' : 'FALSE';
    if (!String(r.name_ja || '') && !String(r.name_en || '')) fail_('名前を入力してください');
    r.updated_at = now_(); r.updated_by = user.name;
    writeRow_('Items', r);
    audit_(user, 'item_save', r.id + ' ' + (r.name_ja || r.name_en));
    return itemOut_(r, true);
  });
}
function itemDelete_(req, user) {
  return lock_(() => {
    const r = readAll_('Items').find(x => String(x.id) === String(req.id));
    if (!r) fail_('備品が見つかりません', 'not_found');
    ['photo_id', 'location_photo_id'].forEach(k => { if (String(r[k])) { try { DriveApp.getFileById(String(r[k])).setTrashed(true); } catch (e) { } } });
    sheet_('Items').deleteRow(r._row);
    audit_(user, 'item_delete', r.id + ' ' + r.name_ja);
    return true;
  });
}
function itemPhoto_(req, user) {
  const which = req.which === 'location' ? 'location_' : '';
  const data = String(req.data || '');
  if (!data || data.length > 4 * 1024 * 1024) fail_('写真のサイズが大きすぎます');
  const bytes = Utilities.base64Decode(data);
  return lock_(() => {
    const r = readAll_('Items').find(x => String(x.id) === String(req.id));
    if (!r) fail_('備品が見つかりません', 'not_found');
    const file = photoFolder_().createFile(Utilities.newBlob(bytes, 'image/jpeg', 'item-' + r.id + '-' + which + Date.now() + '.jpg'));
    file.setSharing(DriveApp.Access.ANYONE_WITH_LINK, DriveApp.Permission.VIEW);
    if (String(r[which + 'photo_id'])) { try { DriveApp.getFileById(String(r[which + 'photo_id'])).setTrashed(true); } catch (e) { } }
    r[which + 'photo_id'] = file.getId();
    r[which + 'photo_url'] = 'https://lh3.googleusercontent.com/d/' + file.getId() + '=w1200';
    r.updated_at = now_(); r.updated_by = user.name;
    writeRow_('Items', r);
    return itemOut_(r, true);
  });
}
function itemPhotoDelete_(req, user) {
  const which = req.which === 'location' ? 'location_' : '';
  return lock_(() => {
    const r = readAll_('Items').find(x => String(x.id) === String(req.id));
    if (!r) fail_('備品が見つかりません', 'not_found');
    if (String(r[which + 'photo_id'])) { try { DriveApp.getFileById(String(r[which + 'photo_id'])).setTrashed(true); } catch (e) { } }
    r[which + 'photo_id'] = ''; r[which + 'photo_url'] = '';
    r.updated_at = now_(); r.updated_by = user.name;
    writeRow_('Items', r);
    return itemOut_(r, true);
  });
}
const ITEM_SEED = [
  ['wifi', 'ネット・電気', 'Wi-Fiルーター', 'Wi-Fi router', 'wifi ワイファイ ネット インターネット internet ルーター router 電波', '', '', '',
    'ネットワーク「theblackresidence5G」を選び、パスワード「blacknet」を入力します。\nつながらない場合は、ルーターの電源を抜いて30秒後に差し直してください。',
    'Select the network “theblackresidence5G” and enter the password “blacknet”.\nIf it won’t connect, unplug the router, wait 30 seconds and plug it back in.', 'TRUE'],
  ['heating', '暖房・空調', '暖房', 'Heating', 'ヒーター エアコン 床暖房 heater heating aircon air conditioner 寒い cold 温度', '', '', '', '', '', 'TRUE'],
  ['oven', 'キッチン', 'オーブン', 'Oven', 'おーぶん oven 備え付け ビルトイン built-in', 'キッチン（備え付け）', 'Kitchen (built-in)', '', '', '', 'TRUE'],
  ['microwave', 'キッチン', '電子レンジ', 'Microwave', 'レンジ れんじ microwave 温め あたため チン', '', '', '', '', '', 'FALSE'],
  ['washer', '洗濯', '洗濯乾燥機', 'Washer-dryer', '洗濯機 乾燥機 洗剤 detergent washer dryer laundry ランドリー', '', '', '', '', '', 'TRUE'],
  ['kitchen', 'キッチン', 'キッチン家電', 'Kitchen appliances', '冷蔵庫 fridge コンロ stove IH 食洗機 dishwasher ケトル kettle', 'キッチン', 'Kitchen', '', '', '', 'TRUE'],
  ['breaker', 'ネット・電気', 'ブレーカー', 'Circuit breaker', '停電 電気 power outage blackout 分電盤', '', '', '', '', '', 'TRUE'],
  ['garbage', 'ゴミ', 'ゴミの分別', 'Rubbish sorting', 'ごみ ゴミ箱 分別 garbage trash rubbish recycle 資源', '', '', '', '', '', 'TRUE'],
  ['dryer', 'バス・洗面', 'ドライヤー', 'Hair dryer', 'ヘアドライヤー hairdryer hair dryer', '', '', '', '', '', 'FALSE'],
  ['vacuum', '清掃', '掃除機', 'Vacuum cleaner', 'そうじき vacuum hoover クリーナー', '', '', '', '', '', 'FALSE'],
  ['iron', '洗濯', 'アイロン・アイロン台', 'Iron & ironing board', 'アイロン iron', '', '', '', '', '', 'FALSE'],
  ['tp', 'トイレ', 'トイレットペーパーの予備', 'Spare toilet paper', 'ペーパー toilet paper ロール', '', '', '', '', '', 'FALSE'],
  ['firstaid', '安全・救急', '救急箱', 'First-aid kit', '絆創膏 ばんそうこう 薬 first aid plaster bandage medicine', '', '', '', '', '', 'FALSE'],
  ['flashlight', '安全・救急', '懐中電灯', 'Flashlight', 'ライト 電灯 torch flashlight 停電', '', '', '', '', '', 'FALSE'],
  ['glasses', 'キッチン', 'ワイングラス', 'Wine glasses', 'グラス glass シャンパングラス champagne', '', '', '', '', '', 'FALSE'],
  ['opener', 'キッチン', 'ワインオープナー・栓抜き', 'Corkscrew & bottle opener', 'オープナー コルク 栓抜き corkscrew opener', '', '', '', '', '', 'FALSE'],
  ['blanket', '寝室', '毛布・掛け布団の予備', 'Spare blankets', '毛布 ブランケット 布団 blanket duvet 寒い', '', '', '', '', '', 'FALSE'],
  ['umbrella', 'その他', '傘', 'Umbrellas', 'かさ umbrella 雨 rain', '', '', '', '', '', 'FALSE']
];
function seedItems_() {
  if (readAll_('Items').length) return;
  ITEM_SEED.forEach((x, i) => writeRow_('Items', { id: x[0], category: x[1], name_ja: x[2], name_en: x[3], keywords: x[4], location_ja: x[5], location_en: x[6], model: x[7], how_to_ja: x[8], how_to_en: x[9], public: x[10], sort: (i + 1) * 10, updated_at: now_(), updated_by: 'setup' }));
}

function photoFolder_() {
  const id = prop_('PHOTO_FOLDER_ID');
  if (id) { try { return DriveApp.getFolderById(id); } catch (e) { } }
  const f = DriveApp.createFolder('THE BLACK RESIDENCE Wine Photos');
  setProp_('PHOTO_FOLDER_ID', f.getId());
  return f;
}
function winePhoto_(req, user) {
  const data = String(req.data || '');
  const mime = req.mime === 'image/png' ? 'image/png' : 'image/jpeg';
  if (!data || data.length > 4 * 1024 * 1024) fail_('写真のサイズが大きすぎます');
  const bytes = Utilities.base64Decode(data);
  return lock_(() => {
    const w = findWine_(readAll_('Wines'), req.id);
    const file = photoFolder_().createFile(Utilities.newBlob(bytes, mime, w.id + '-' + Date.now() + (mime === 'image/png' ? '.png' : '.jpg')));
    file.setSharing(DriveApp.Access.ANYONE_WITH_LINK, DriveApp.Permission.VIEW);
    if (String(w.photo_id)) { try { DriveApp.getFileById(String(w.photo_id)).setTrashed(true); } catch (e) { } }
    w.photo_id = file.getId();
    w.photo_url = 'https://lh3.googleusercontent.com/d/' + file.getId() + '=w1000';
    w.updated_at = now_(); w.updated_by = user.name;
    writeRow_('Wines', w);
    audit_(user, 'wine_photo', w.id);
    return wineOut_(w);
  });
}
function winePhotoDelete_(req, user) {
  return lock_(() => {
    const w = findWine_(readAll_('Wines'), req.id);
    if (String(w.photo_id)) { try { DriveApp.getFileById(String(w.photo_id)).setTrashed(true); } catch (e) { } }
    w.photo_id = ''; w.photo_url = ''; w.updated_at = now_(); w.updated_by = user.name;
    writeRow_('Wines', w);
    return wineOut_(w);
  });
}
function winesReorder_(req, user) {
  const ids = Array.isArray(req.ids) ? req.ids.map(String) : [];
  return lock_(() => {
    const rows = readAll_('Wines');
    ids.forEach((id, i) => { const w = rows.find(x => String(x.id) === id); if (w && num_(w.sort) !== (i + 1) * 10) { w.sort = (i + 1) * 10; writeRow_('Wines', w); } });
    audit_(user, 'wines_reorder', ids.length + '件');
    return listWines_();
  });
}
function winesBulk_(req, user) {
  const ids = Array.isArray(req.ids) ? req.ids.map(String) : [];
  const op = String(req.op || ''), v = req.value;
  if (!ids.length) fail_('商品を選んでください');
  return lock_(() => {
    const rows = readAll_('Wines');
    const cats = readAll_('Categories').map(c => String(c.id));
    ids.forEach(id => {
      const w = findWine_(rows, id);
      if (op === 'public') { if (v && !int_(w.price)) fail_('価格未入力の商品は公開できません：' + w.name); w.public = v ? 'TRUE' : 'FALSE'; }
      else if (op === 'featured') w.featured = v ? 'TRUE' : 'FALSE';
      else if (op === 'status') { if (WINE_STATUSES.indexOf(v) < 0) fail_('販売状態が不正です'); w.status = v; }
      else if (op === 'category') { if (cats.indexOf(String(v)) < 0) fail_('カテゴリーが不正です'); w.category = v; }
      else if (op === 'archive') { w.archived = v ? 'TRUE' : 'FALSE'; if (v) w.public = 'FALSE'; }
      else if (op === 'price') { const p = int_(v); if (p <= 0) fail_('価格が不正です'); w.price = p; }
      else fail_('不正な一括操作です');
      w.updated_at = now_(); w.updated_by = user.name;
      writeRow_('Wines', w);
    });
    audit_(user, 'wines_bulk', op + ' ' + ids.length + '件');
    return listWines_();
  });
}

/* =========================================================
   在庫
   ========================================================= */
function changeStock_(w, delta, reason, user) {
  const before = int_(w.stock);
  const after = before + int_(delta);
  if (after < 0) fail_('在庫がマイナスになります（' + w.name + '：現在' + before + '）');
  w.stock = after;
  w.updated_at = now_(); w.updated_by = user ? user.name : 'system';
  writeRow_('Wines', w);
  writeRow_('StockLog', { log_id: 'L' + Date.now().toString(36) + Math.floor(Math.random() * 1e4).toString(36), at: now_(), wine_id: w.id, wine_name: w.name, delta: int_(delta), before: before, after: after, reason: reason, by: user ? user.name : 'system', undone: '' });
  return after;
}
function stockAdjust_(req, user) {
  return lock_(() => {
    const w = findWine_(readAll_('Wines'), req.id);
    let delta;
    if (req.set !== undefined && req.set !== null && req.set !== '') { const s = int_(req.set); if (s < 0) fail_('在庫数は0以上にしてください'); delta = s - int_(w.stock); }
    else delta = int_(req.delta);
    if (delta !== 0) changeStock_(w, delta, clean_(req.reason, 80) || '手動変更', user);
    return wineOut_(w);
  });
}
function stockBulk_(req, user) {
  const changes = Array.isArray(req.changes) ? req.changes : [];
  return lock_(() => {
    const rows = readAll_('Wines');
    // 先に全件チェックして、途中で止まらないようにする
    const plan = changes.map(c => {
      const w = findWine_(rows, c.id);
      const delta = (c.set !== undefined && c.set !== '' && c.set !== null) ? int_(c.set) - int_(w.stock) : int_(c.delta);
      if (int_(w.stock) + delta < 0) fail_('在庫がマイナスになります：' + w.name);
      return { w: w, delta: delta };
    });
    plan.forEach(p => { if (p.delta) changeStock_(p.w, p.delta, clean_(req.reason, 80) || '一括変更', user); });
    return listWines_();
  });
}
function stockUndo_(req, user) {
  return lock_(() => {
    const logs = readAll_('StockLog');
    const l = logs.find(x => String(x.log_id) === String(req.log_id));
    if (!l) fail_('履歴が見つかりません');
    if (bool_(l.undone)) fail_('この変更はすでに取り消し済みです');
    if (String(l.reason).indexOf('注文 #') === 0) fail_('注文による在庫変更は、注文のキャンセルで戻してください');
    const w = findWine_(readAll_('Wines'), l.wine_id);
    changeStock_(w, -int_(l.delta), '取り消し（' + l.at + 'の変更）', user);
    l.undone = 'TRUE'; writeRow_('StockLog', l);
    return wineOut_(w);
  });
}
function stockLog_(req) {
  let logs = readAll_('StockLog');
  if (req.id) logs = logs.filter(l => String(l.wine_id) === String(req.id));
  return logs.slice(-(int_(req.limit) || 80)).reverse().map(l => ({
    log_id: String(l.log_id), at: String(l.at), wine_id: String(l.wine_id), wine_name: String(l.wine_name), delta: int_(l.delta),
    before: int_(l.before), after: int_(l.after), reason: String(l.reason), by: String(l.by), undone: bool_(l.undone)
  }));
}

/* =========================================================
   カテゴリー
   ========================================================= */
function categoriesSave_(req, user) {
  const list = Array.isArray(req.categories) ? req.categories : [];
  return lock_(() => {
    const s = sheet_('Categories');
    const wines = readAll_('Wines');
    const keep = list.map((c, i) => ({
      id: clean_(c.id, 40).toLowerCase().replace(/[^a-z0-9_-]/g, '') || ('c' + Utilities.getUuid().replace(/-/g, '').slice(0, 6)), label: clean_(c.label, 60), label_ja: clean_(c.label_ja, 60), sort: (i + 1) * 10
    })).filter(c => c.label);
    const ids = keep.map(c => c.id);
    const orphan = wines.filter(w => !bool_(w.archived) && ids.indexOf(String(w.category)) < 0);
    if (orphan.length) fail_('商品が登録されているカテゴリーは削除できません：' + orphan.map(w => w.name).slice(0, 3).join('、'));
    const last = s.getLastRow();
    if (last > 1) s.getRange(2, 1, last - 1, s.getLastColumn()).clearContent();
    keep.forEach((c, i) => { c._row = i + 2; writeRow_('Categories', c); });
    audit_(user, 'categories_save', ids.join(','));
    return keep;
  });
}

/* =========================================================
   設定
   ========================================================= */
const EDITABLE = ['service_public', 'ordering_enabled', 'open_time', 'close_time', 'closed_dates', 'delivery_start', 'delivery_end', 'slot_minutes',
  'payment_deadline_hours', 'low_stock', 'max_qty', 'notify_email', 'guest_ack_email', 'admin_url', 'provider_en', 'provider_ja',
  'tpl_payment', 'tpl_unavailable', 'tpl_changes'];
function settingsGet_() {
  const st = settings_();
  const o = {};
  EDITABLE.forEach(k => { o[k] = st[k]; });
  return o;
}
function settingsSave_(req, user) {
  const d = req.settings || {};
  return lock_(() => {
    Object.keys(d).forEach(k => {
      if (EDITABLE.indexOf(k) < 0) return;
      let v = String(d[k] == null ? '' : d[k]).slice(0, 3000);
      if (/_time$|delivery_(start|end)$/.test(k) && !/^\d{1,2}:\d{2}$/.test(v)) fail_('時刻は 8:00 の形式で入力してください（' + k + '）');
      if (['service_public', 'ordering_enabled', 'guest_ack_email'].indexOf(k) >= 0) v = bool_(v) ? 'TRUE' : 'FALSE';
      setSetting_(k, v);
    });
    audit_(user, 'settings_save', Object.keys(d).join(','));
    return settingsGet_();
  });
}
function orderingToggle_(req, user) {
  return lock_(() => {
    setSetting_('ordering_enabled', req.enabled ? 'TRUE' : 'FALSE');
    audit_(user, 'ordering_toggle', String(!!req.enabled));
    return hoursInfo_(settings_());
  });
}

/* =========================================================
   通知
   ========================================================= */
function notifyAdmin_(subject, body) {
  const st = settings_();
  const to = String(st.notify_email || Session.getEffectiveUser().getEmail()).split(/[,、\s]+/).filter(x => /@/.test(x)).join(',');
  if (!to) return;
  MailApp.sendEmail({ to: to, subject: '[BR Wine] ' + subject, body: body + (st.admin_url ? '\n\n管理画面：' + st.admin_url : ''), name: 'THE BLACK RESIDENCE' });
}
function orderText_(o) {
  const lines = safeJson_(o.items_json, []);
  return '注文番号：#' + o.order_no + '\n日時：' + o.created_at + '\nお名前：' + o.name + '\n連絡先：' + o.contact + '（' + o.contact_method + '）' +
    (o.reservation ? '\n予約番号：' + o.reservation : '') + '\n配達希望：' + o.delivery_date + ' ' + (o.delivery_time === 'ASAP' ? 'できるだけ早く' : o.delivery_time) +
    '\n\n' + lines.map(l => '・' + l.name + (l.vintage ? ' ' + l.vintage : '') + ' ¥' + l.price.toLocaleString() + ' × ' + l.qty).join('\n') +
    '\n合計：¥' + int_(o.total).toLocaleString() + (o.notes ? '\n\n備考：' + o.notes : '');
}

/* 10分ごとの定期処理：決済確認・期限切れ・未対応通知・トークン更新 */
function cron() {
  const l = LockService.getScriptLock();
  if (!l.tryLock(20000)) return;
  try {
    const sys = { name: 'system', role: 'owner' };
    const rows = readAll_('Orders');
    const now = now_();
    rows.forEach(o => {
      try {
        const notified = safeJson_(o.notified_json, {});
        let dirty = false;
        if (String(o.status) === 'Awaiting Payment') {
          if (String(o.sq_order_id) && sqReady_()) {
            const r = sqCheck_(o);
            if (r.paid) { markPaid_(o, r, sys); dirty = true; notifyAdmin_('決済完了 #' + o.order_no, orderText_(o) + '\n\nSquareで決済を確認しました。配達を手配してください。'); }
            else if (String(o.payment_deadline) && now > String(o.payment_deadline)) {
              setStatus_(o, 'Expired', sys, { note: '決済期限切れ' }); dirty = true;
              notifyAdmin_('決済期限切れ #' + o.order_no, orderText_(o) + '\n\n決済リンクを無効にし、在庫を戻しました。');
            }
          } else if (String(o.payment_deadline) && now > String(o.payment_deadline) && !notified.deadline) {
            notified.deadline = 1; dirty = true;
            notifyAdmin_('決済期限を過ぎています #' + o.order_no, orderText_(o) + '\n\n手動登録の決済URLです。Squareで入金を確認し、未入金ならリンクを無効にしてからキャンセルしてください。');
          }
        }
        if (String(o.status) === 'New Request' && !notified.pending) {
          const age = (new Date() - parseTs_(String(o.created_at))) / 60000;
          if (age > 20) { notified.pending = 1; dirty = true; notifyAdmin_('未対応の注文 #' + o.order_no, orderText_(o) + '\n\n20分以上未対応です。'); }
        }
        if (dirty) { o.notified_json = JSON.stringify(notified); writeRow_('Orders', o); }
      } catch (e) { console.error('cron order ' + o.order_no + ': ' + e); }
    });
    try { sqRefreshIfNeeded_(); } catch (e) { console.error(e); }
  } finally { l.releaseLock(); }
}
function parseTs_(s) {
  const m = s.match(/^(\d{4})-(\d{2})-(\d{2}) (\d{2}):(\d{2}):(\d{2})/);
  if (!m) return new Date();
  return new Date(Date.UTC(+m[1], +m[2] - 1, +m[3], +m[4] - 9, +m[5], +m[6]));
}

/* =========================================================
   Square（サーバー側のみ）
   ========================================================= */
function sqBase_() { return prop_('SQUARE_ENV') === 'production' ? 'https://connect.squareup.com' : 'https://connect.squareupsandbox.com'; }
function sqReady_() { return !!(prop_('SQUARE_ACCESS_TOKEN') && prop_('SQUARE_LOCATION_ID')); }
function squareStatus_() {
  return {
    env: prop_('SQUARE_ENV') === 'production' ? 'production' : 'sandbox',
    connected: !!prop_('SQUARE_ACCESS_TOKEN'),
    location_set: !!prop_('SQUARE_LOCATION_ID'),
    app_set: !!prop_('SQUARE_APP_ID'),
    ready: sqReady_(),
    expires_at: prop_('SQUARE_TOKEN_EXPIRES'),
    scopes: SQ_SCOPES
  };
}
function sqToken_() {
  sqRefreshIfNeeded_();
  return prop_('SQUARE_ACCESS_TOKEN');
}
function sq_(method, path, body) {
  const token = sqToken_();
  if (!token) fail_('Squareが接続されていません', 'square_not_connected');
  const opt = { method: method, headers: { Authorization: 'Bearer ' + token, 'Square-Version': SQ_VERSION }, muteHttpExceptions: true };
  if (body) { opt.contentType = 'application/json'; opt.payload = JSON.stringify(body); }
  const res = UrlFetchApp.fetch(sqBase_() + path, opt);
  const code = res.getResponseCode();
  const txt = res.getContentText() || '{}';
  let j = {};
  try { j = JSON.parse(txt); } catch (e) { }
  if (code >= 300) {
    const m = (j.errors || []).map(e => (e.code || '') + ' ' + (e.detail || '')).join('; ') || ('HTTP ' + code);
    fail_('Squareエラー：' + m, code === 401 || code === 403 ? 'square_auth' : 'square_error');
  }
  return j;
}
/* Squareの実際の取引と照合する */
function sqCheck_(o) {
  const loc = prop_('SQUARE_LOCATION_ID');
  const total = int_(o.total);
  const ord = (sq_('get', '/v2/orders/' + encodeURIComponent(String(o.sq_order_id))).order) || {};
  const ids = (ord.tenders || []).map(t => t.payment_id || t.id).filter(Boolean);
  const okPay = p => p && p.status === 'COMPLETED' && p.location_id === loc && p.amount_money && p.amount_money.currency === 'JPY' && p.amount_money.amount >= total;
  for (let i = 0; i < ids.length; i++) {
    const p = (sq_('get', '/v2/payments/' + encodeURIComponent(ids[i])).payment) || {};
    if (p.order_id === String(o.sq_order_id) && okPay(p)) return { paid: true, payment_id: p.id, at: p.updated_at, state: ord.state };
  }
  // 念のため：決済リンク作成後の決済から order_id で探す
  const begin = new Date(parseTs_(String(o.created_at)).getTime() - 3600 * 1000).toISOString();
  const list = sq_('get', '/v2/payments?location_id=' + encodeURIComponent(loc) + '&begin_time=' + encodeURIComponent(begin) + '&limit=100');
  const p = (list.payments || []).find(x => x.order_id === String(o.sq_order_id) && okPay(x));
  if (p) return { paid: true, payment_id: p.id, at: p.updated_at, state: ord.state };
  return { paid: false, state: ord.state || '' };
}
function squareAuthUrl_(req, user) {
  const app = prop_('SQUARE_APP_ID');
  if (!app || !prop_('SQUARE_APP_SECRET')) fail_('SquareのアプリIDとシークレットが未設定です（セットアップ手順を参照）');
  const state = Utilities.getUuid();
  CacheService.getScriptCache().put('oauth_state', state, 900);
  audit_(user, 'square_auth_start', '');
  const prod = prop_('SQUARE_ENV') === 'production';
  return { url: sqBase_() + '/oauth2/authorize?client_id=' + encodeURIComponent(app) + '&scope=' + SQ_SCOPES.join('+') + (prod ? '&session=false' : '') + '&state=' + state };
}
function oauthCallback_(p) {
  const page = (title, msg) => HtmlService.createHtmlOutput('<meta name="viewport" content="width=device-width,initial-scale=1"><div style="font-family:sans-serif;max-width:480px;margin:60px auto;padding:0 20px;line-height:1.7"><h2>' + title + '</h2><p>' + msg + '</p><p>このページは閉じて、管理画面に戻ってください。</p></div>');
  if (p.error) return page('接続できませんでした', 'Squareで許可されませんでした。');
  const state = CacheService.getScriptCache().get('oauth_state');
  if (!state || state !== p.state) return page('接続できませんでした', '有効期限が切れています。管理画面からもう一度「Squareと接続」を押してください。');
  CacheService.getScriptCache().remove('oauth_state');
  const res = UrlFetchApp.fetch(sqBase_() + '/oauth2/token', {
    method: 'post', contentType: 'application/json', muteHttpExceptions: true, headers: { 'Square-Version': SQ_VERSION },
    payload: JSON.stringify({ client_id: prop_('SQUARE_APP_ID'), client_secret: prop_('SQUARE_APP_SECRET'), code: p.code, grant_type: 'authorization_code' })
  });
  const j = JSON.parse(res.getContentText() || '{}');
  if (res.getResponseCode() >= 300 || !j.access_token) return page('接続できませんでした', 'トークンを取得できませんでした。');
  saveTokens_(j);
  audit_({ name: 'square' }, 'square_connected', j.merchant_id || '');
  return page('Squareと接続しました', '決済URLの発行と決済確認だけに使う権限（' + SQ_SCOPES.join(', ') + '）で接続しました。');
}
function saveTokens_(j) {
  setProp_('SQUARE_ACCESS_TOKEN', j.access_token);
  if (j.refresh_token) setProp_('SQUARE_REFRESH_TOKEN', j.refresh_token);
  setProp_('SQUARE_TOKEN_EXPIRES', j.expires_at || '');
}
function sqRefreshIfNeeded_() {
  const exp = prop_('SQUARE_TOKEN_EXPIRES'), rt = prop_('SQUARE_REFRESH_TOKEN');
  if (!exp || !rt) return;
  if (new Date(exp).getTime() - Date.now() > 7 * 24 * 3600 * 1000) return;
  const res = UrlFetchApp.fetch(sqBase_() + '/oauth2/token', {
    method: 'post', contentType: 'application/json', muteHttpExceptions: true, headers: { 'Square-Version': SQ_VERSION },
    payload: JSON.stringify({ client_id: prop_('SQUARE_APP_ID'), client_secret: prop_('SQUARE_APP_SECRET'), refresh_token: rt, grant_type: 'refresh_token' })
  });
  const j = JSON.parse(res.getContentText() || '{}');
  if (j.access_token) saveTokens_(j);
  else { try { notifyAdmin_('Squareの接続更新に失敗しました', '管理画面の設定から、もう一度「Squareと接続」を行ってください。'); } catch (e) { } }
}
function squareLocation_(req, user) {
  const id = clean_(req.location_id, 40);
  if (!/^[A-Za-z0-9]{6,40}$/.test(id)) fail_('ロケーションIDの形式が正しくありません');
  setProp_('SQUARE_LOCATION_ID', id);
  audit_(user, 'square_location', id);
  return squareStatus_();
}
function squareDisconnect_(req, user) {
  const tok = prop_('SQUARE_ACCESS_TOKEN');
  if (tok && prop_('SQUARE_APP_ID') && prop_('SQUARE_APP_SECRET')) {
    try {
      UrlFetchApp.fetch(sqBase_() + '/oauth2/revoke', {
        method: 'post', contentType: 'application/json', muteHttpExceptions: true,
        headers: { Authorization: 'Client ' + prop_('SQUARE_APP_SECRET'), 'Square-Version': SQ_VERSION },
        payload: JSON.stringify({ client_id: prop_('SQUARE_APP_ID'), access_token: tok })
      });
    } catch (e) { }
  }
  ['SQUARE_ACCESS_TOKEN', 'SQUARE_REFRESH_TOKEN', 'SQUARE_TOKEN_EXPIRES'].forEach(k => setProp_(k, ''));
  audit_(user, 'square_disconnect', '');
  return squareStatus_();
}

/* =========================================================
   初期設定（スプレッドシートのメニューから実行）
   ========================================================= */
function onOpen() {
  SpreadsheetApp.getUi().createMenu('BLACK RESIDENCE')
    .addItem('1. 初期設定', 'setup')
    .addItem('2. オーナーのログインを作成・パスワード再設定', 'setOwnerFromMenu')
    .addSeparator()
    .addItem('Square：テスト用（Sandbox）トークンを登録', 'setSandboxFromMenu')
    .addItem('Square：本番アプリIDとシークレットを登録', 'setSquareAppFromMenu')
    .addItem('全員を強制ログアウト', 'logoutAll')
    .addSeparator()
    .addItem('宿泊者名簿：初期設定（最初に1回）', 'setupRegistration')
    .addItem('宿泊者名簿：保存先を開く', 'showRegistrationLinks')
    .addItem('宿泊者名簿：AirbnbのカレンダーURLを登録（未提出者メール用）', 'setRegIcalFromMenu')
    .addToUi();
}
function setup() {
  const ss = ss_();
  Object.keys(SCHEMA).forEach(name => {
    let s = ss.getSheetByName(name);
    if (!s) s = ss.insertSheet(name);
    const h = SCHEMA[name];
    // 新しいシートは26列しかないので、必要な列数まで増やしてから全体を「書式なしテキスト」にする
    const need = Math.max(h.length + 2, 26);
    if (s.getMaxColumns() < need) s.insertColumnsAfter(s.getMaxColumns(), need - s.getMaxColumns());
    s.getRange(1, 1, s.getMaxRows(), s.getMaxColumns()).setNumberFormat('@');
    const cur = s.getLastColumn() ? s.getRange(1, 1, 1, s.getLastColumn()).getValues()[0].map(String) : [];
    const missing = h.filter(k => cur.indexOf(k) < 0);
    if (!cur.filter(Boolean).length) s.getRange(1, 1, 1, h.length).setValues([h]);
    else if (missing.length) s.getRange(1, cur.length + 1, 1, missing.length).setValues([missing]);
    s.setFrozenRows(1);
  });
  seedItems_();
  if (readAll_('Categories').length === 0) {
    [['champagne', 'Champagne', 'シャンパーニュ'], ['sparkling', 'Sparkling Wine', 'スパークリングワイン'], ['white', 'White Wine', '白ワイン'],
      ['red', 'Red Wine', '赤ワイン'], ['rose', 'Rosé Wine', 'ロゼワイン']].forEach((c, i) => writeRow_('Categories', { id: c[0], label: c[1], label_ja: c[2], sort: (i + 1) * 10 }));
  }
  const have = readAll_('Settings').map(r => String(r.key));
  DEFAULT_SETTINGS.forEach(d => {
    if (have.indexOf(d[0]) >= 0) return;
    let v = d[1];
    if (d[0] === 'notify_email') v = Session.getEffectiveUser().getEmail() || '';
    writeRow_('Settings', { key: d[0], value: v, note: d[2] });
  });
  pepper_(); sign_('init'); photoFolder_();
  ScriptApp.getProjectTriggers().filter(t => t.getHandlerFunction() === 'cron').forEach(t => ScriptApp.deleteTrigger(t));
  ScriptApp.newTrigger('cron').timeBased().everyMinutes(10).create();
  try { SpreadsheetApp.getUi().alert('初期設定が完了しました。次に「2. オーナーのログインを作成」を実行してください。'); } catch (e) { }
}
function setOwnerFromMenu() {
  const ui = SpreadsheetApp.getUi();
  const n = ui.prompt('オーナーのログイン名', '管理画面で使う名前（例：IZUMI）', ui.ButtonSet.OK_CANCEL);
  if (n.getSelectedButton() !== ui.Button.OK) return;
  const p = ui.prompt('パスワード（10文字以上）', 'このパスワードは保存時に暗号化され、誰にも表示されません', ui.ButtonSet.OK_CANCEL);
  if (p.getSelectedButton() !== ui.Button.OK) return;
  lock_(() => {
    const name = clean_(n.getResponseText(), 40);
    if (!name) fail_('名前が空です');
    const rows = readAll_('Staff');
    let s = rows.find(x => String(x.name).toLowerCase() === name.toLowerCase()) || { name: name, created_at: now_() };
    s.role = 'owner'; s.active = 'TRUE';
    setPw_(s, p.getResponseText());
    writeRow_('Staff', s);
  });
  ui.alert('オーナー「' + n.getResponseText() + '」を登録しました。');
}
function setSandboxFromMenu() {
  const ui = SpreadsheetApp.getUi();
  const t = ui.prompt('Sandboxアクセストークン', 'Square Developer の Sandbox タブにあるアクセストークン（テスト専用・実際のお金は動きません）', ui.ButtonSet.OK_CANCEL);
  if (t.getSelectedButton() !== ui.Button.OK) return;
  const l = ui.prompt('SandboxのロケーションID', 'Square Developer の Locations に表示されるID', ui.ButtonSet.OK_CANCEL);
  if (l.getSelectedButton() !== ui.Button.OK) return;
  setProp_('SQUARE_ENV', 'sandbox');
  setProp_('SQUARE_ACCESS_TOKEN', t.getResponseText().trim());
  setProp_('SQUARE_REFRESH_TOKEN', ''); setProp_('SQUARE_TOKEN_EXPIRES', '');
  setProp_('SQUARE_LOCATION_ID', l.getResponseText().trim());
  ui.alert('Sandbox（テスト環境）に接続しました。管理画面で決済URLの発行を試せます。');
}
function setSquareAppFromMenu() {
  const ui = SpreadsheetApp.getUi();
  const a = ui.prompt('本番アプリID', 'Square Developer の Production の Application ID（sq0idp-…）', ui.ButtonSet.OK_CANCEL);
  if (a.getSelectedButton() !== ui.Button.OK) return;
  const s = ui.prompt('本番アプリシークレット', 'OAuth の Application secret（sq0csp-…）。画面には表示されません', ui.ButtonSet.OK_CANCEL);
  if (s.getSelectedButton() !== ui.Button.OK) return;
  ['SQUARE_ACCESS_TOKEN', 'SQUARE_REFRESH_TOKEN', 'SQUARE_TOKEN_EXPIRES', 'SQUARE_LOCATION_ID'].forEach(k => setProp_(k, ''));
  setProp_('SQUARE_ENV', 'production');
  setProp_('SQUARE_APP_ID', a.getResponseText().trim());
  setProp_('SQUARE_APP_SECRET', s.getResponseText().trim());
  ui.alert('登録しました。管理画面の「設定 → Square連携」から、レストランのSquareアカウントで接続してください。');
}
function logoutAll() {
  setProp_('TOKEN_VER', String(int_(prop_('TOKEN_VER')) + 1));
  try { SpreadsheetApp.getUi().alert('全員をログアウトしました。'); } catch (e) { }
}

/* =========================================================
   宿泊者名簿・レンタカー申込（ログイン不要の受付のみ）
   ・個人情報はワイン用とは別の非公開スプレッドシート「BR 宿泊者名簿」に保存
   ・パスポート・免許証・署名の画像は非公開のドライブフォルダに保存（共有設定は変えない）
   ・宿泊者には何も返さない（受付番号のみ）。通知メールには名前・予約コード・日付だけを書く
   ・保管期限を過ぎた行と画像は、毎日の定期処理で削除する
   ========================================================= */
const REG_SCHEMA = {
  '提出状況': ['予約コード', '代表者', 'チェックイン', 'チェックアウト', '人数', '名簿の提出', 'レンタカー', 'レンタカー書類の提出', '最終更新'],
  '宿泊者名簿': ['受付日時', '予約コード', 'チェックイン', 'チェックアウト', '番号', '氏名', '住所', '電話', 'メール', '日本に住所', '国籍', '旅券番号', 'パスポート画像', '言語', '受付ID', '削除予定日'],
  'レンタカー': ['受付日時', '予約コード', '氏名', '生年月日', '住所', '電話', 'メール', '免許の種類', '免許証番号', '免許証の有効期限', '利用開始日', '返却日',
    '免許証（表）', '免許証（裏）', '国際運転免許証', 'パスポート', '署名', '同意した免責事項', '言語', '受付ID', '削除予定日', '乗車人数']
};
const REG_KEEP_YEARS = 3;      // 宿泊者名簿：チェックアウトから3年
const CAR_KEEP_YEARS = 1;      // 免許証などの写真と連絡先：返却日から1年（契約の記録は残す）
const CAR_KEEP_COLS = ['受付日時', '予約コード', '氏名', '免許の種類', '免許証番号', '免許証の有効期限', '利用開始日', '返却日', '同意した免責事項', '言語', '受付ID', '乗車人数'];
const REG_MAX_IMG = 3 * 1024 * 1024; // base64 1枚あたりの上限

function regSs_() {
  const id = prop_('REG_SS_ID');
  let ss = null;
  if (id) { try { ss = SpreadsheetApp.openById(id); } catch (e) { ss = null; } }
  if (!ss) {
    ss = SpreadsheetApp.create('BR 宿泊者名簿（個人情報・共有しない）');
    setProp_('REG_SS_ID', ss.getId());
    try { DriveApp.getFileById(ss.getId()).moveTo(regFolder_()); } catch (e) { }
  }
  Object.keys(REG_SCHEMA).forEach(name => {
    let s = ss.getSheetByName(name);
    if (!s) s = ss.insertSheet(name);
    const h = REG_SCHEMA[name];
    if (s.getMaxColumns() < h.length + 2) s.insertColumnsAfter(s.getMaxColumns(), h.length + 2 - s.getMaxColumns());
    if (!s.getLastRow()) { s.getRange(1, 1, 1, h.length).setValues([h]); s.setFrozenRows(1); }
    else if (s.getLastColumn() < h.length) s.getRange(1, 1, 1, h.length).setValues([h]); // 列を後から足したとき見出しを補う
  });
  try { const d = ss.getSheetByName('Sheet1') || ss.getSheetByName('シート1'); if (d && ss.getSheets().length > 1) ss.deleteSheet(d); } catch (e) { }
  return ss;
}
function regFolder_() {
  const id = prop_('REG_FOLDER_ID');
  if (id) { try { return DriveApp.getFolderById(id); } catch (e) { } }
  const f = DriveApp.createFolder('BR 宿泊者名簿（個人情報・共有しない）');
  setProp_('REG_FOLDER_ID', f.getId());
  return f;
}
function regRows_(ss, name) {
  const s = ss.getSheetByName(name);
  const v = s.getDataRange().getDisplayValues();
  const h = (v[0] || []).map(String), out = [];
  for (let i = 1; i < v.length; i++) {
    if (v[i].every(x => x === '')) continue;
    const o = { _row: i + 1 }; h.forEach((k, j) => o[k] = v[i][j]); out.push(o);
  }
  return out;
}
function regWrite_(ss, name, obj) {
  const s = ss.getSheetByName(name);
  const h = REG_SCHEMA[name];
  if (!obj._row) { obj._row = s.getLastRow() + 1; if (obj._row > s.getMaxRows()) s.insertRowsAfter(s.getMaxRows(), 100); }
  s.getRange(obj._row, 1, 1, h.length).setNumberFormat('@').setValues([h.map(k => obj[k] == null ? '' : String(obj[k]))]);
  return obj;
}
function regDate_(v) { const s = clean_(v, 10); return /^\d{4}-\d{2}-\d{2}$/.test(s) ? s : ''; }
function regCode_(v) { return clean_(v, 40).replace(/[^A-Za-z0-9\-_]/g, '').toUpperCase(); }
function addYears_(ymd, n) { const d = ymd || today_(); return (Number(d.slice(0, 4)) + n) + d.slice(4); }
function regImage_(data, name, folder) {
  const m = String(data || '').match(/^data:(image\/(?:jpeg|png));base64,(.+)$/);
  if (!m) return '';
  if (m[2].length > REG_MAX_IMG) fail_('too_large', 'too_large');
  const blob = Utilities.newBlob(Utilities.base64Decode(m[2]), m[1], name + (m[1] === 'image/png' ? '.png' : '.jpg'));
  const f = folder.createFile(blob); // 共有設定は変更しない（オーナーのみ閲覧可）
  return 'https://drive.google.com/file/d/' + f.getId() + '/view';
}
function regBurst_() {
  const cache = CacheService.getScriptCache();
  const n = int_(cache.get('reg_burst')) + 1;
  if (n > 20) fail_('busy', 'busy');
  cache.put('reg_burst', String(n), 600);
}
function regStatus_(ss, code, patch) {
  const rows = regRows_(ss, '提出状況');
  const r = rows.find(x => x['予約コード'] === code) || { '予約コード': code };
  Object.keys(patch).forEach(k => { if (patch[k] !== undefined && patch[k] !== '') r[k] = patch[k]; });
  r['最終更新'] = now_();
  regWrite_(ss, '提出状況', r);
}
function regNotify_(subject, body) {
  const st = settings_();
  const to = String(st.notify_email || Session.getEffectiveUser().getEmail()).split(/[,、\s]+/).filter(x => /@/.test(x)).join(',');
  if (!to) return;
  const url = prop_('REG_SS_ID') ? '\n\n一覧（オーナーのみ閲覧可）：https://docs.google.com/spreadsheets/d/' + prop_('REG_SS_ID') + '/edit' : '';
  MailApp.sendEmail({ to: to, subject: '[BR 宿泊者名簿] ' + subject, body: body + url, name: 'THE BLACK RESIDENCE' });
}

/* 宿泊者名簿 */
function register_(req) {
  regBurst_();
  const code = regCode_(req.code), cin = regDate_(req.checkin), cout = regDate_(req.checkout);
  if (!code) fail_('code', 'invalid');
  if (!cin || !cout || cout < cin) fail_('dates', 'invalid');
  const guests = Array.isArray(req.guests) ? req.guests.slice(0, 10) : [];
  if (!guests.length) fail_('guests', 'invalid');
  if (req.consent !== true) fail_('consent', 'invalid');
  const lang = req.lang === 'en' ? 'en' : 'ja';
  const clean = guests.map((g, i) => {
    const o = {
      name: clean_(g.name, 100), address: clean_(g.address, 300), phone: clean_(g.phone, 40), email: clean_(g.email, 120),
      resident: g.resident === true, nationality: clean_(g.nationality, 60), passport: clean_(g.passport, 30).toUpperCase(), photo: g.photo
    };
    if (!o.name || !o.address) fail_('guest' + (i + 1), 'invalid');
    if (i === 0 && !o.phone && !o.email) fail_('contact', 'invalid');
    if (!o.resident && (!o.nationality || !o.passport || !o.photo)) fail_('passport' + (i + 1), 'invalid');
    return o;
  });
  const id = Utilities.getUuid().slice(0, 8).toUpperCase();
  const at = now_(), del = addYears_(cout, REG_KEEP_YEARS);
  lock_(() => {
    const ss = regSs_(), folder = regFolder_();
    clean.forEach((g, i) => {
      const url = g.resident ? '' : regImage_(g.photo, code + '_' + (i + 1) + '_passport', folder);
      regWrite_(ss, '宿泊者名簿', {
        '受付日時': at, '予約コード': code, 'チェックイン': cin, 'チェックアウト': cout, '番号': i + 1, '氏名': g.name, '住所': g.address,
        '電話': g.phone, 'メール': g.email, '日本に住所': g.resident ? 'あり' : 'なし', '国籍': g.resident ? '' : g.nationality,
        '旅券番号': g.resident ? '' : g.passport, 'パスポート画像': url, '言語': lang, '受付ID': id, '削除予定日': del
      });
    });
    regStatus_(ss, code, {
      '代表者': clean[0].name, 'チェックイン': cin, 'チェックアウト': cout, '人数': clean.length, '名簿の提出': at,
      'レンタカー': req.car === true ? '希望あり' : (req.car === false ? 'なし' : undefined)
    });
  });
  try {
    regNotify_('名簿の提出 ' + code, '予約コード：' + code + '\n代表者：' + clean[0].name + '\n日程：' + cin + '〜' + cout + '\n人数：' + clean.length + '名' +
      (req.car === true ? '\nレンタカー：希望あり' : '') + '\n\n内容はスプレッドシート「BR 宿泊者名簿」で確認してください。');
  } catch (e) { console.error(e); }
  return { received: true, id: id };
}

/* レンタカー申込（免許証・同意書） */
function carApply_(req) {
  regBurst_();
  const code = regCode_(req.code); // 名簿の登録から続けた場合だけ入る（なくても受け付ける）
  const d = {
    name: clean_(req.name, 100), birth: regDate_(req.birth), address: clean_(req.address, 300), phone: clean_(req.phone, 40), email: clean_(req.email, 120),
    kind: req.kind === 'overseas' ? 'overseas' : 'japan', pax: Math.min(10, Math.max(1, int_(req.passengers) || 1)), lic: clean_(req.licence, 40), exp: regDate_(req.expiry), from: regDate_(req.from), to: regDate_(req.to)
  };
  if (!d.name || !d.birth || !d.address || !d.phone || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(d.email) || !d.lic || !d.exp || !d.from || !d.to || d.to < d.from) fail_('fields', 'invalid');
  const img = req.images || {};
  const need = d.kind === 'overseas' ? ['front', 'back', 'idp', 'passport', 'signature'] : ['front', 'back', 'signature'];
  need.forEach(k => { if (!img[k]) fail_('image_' + k, 'invalid'); });
  if (req.agree !== true || req.consent !== true) fail_('consent', 'invalid');
  const id = Utilities.getUuid().slice(0, 8).toUpperCase();
  const at = now_();
  lock_(() => {
    const ss = regSs_(), folder = regFolder_();
    const u = {};
    need.forEach(k => { u[k] = regImage_(img[k], (code || 'car' + id) + '_car_' + k, folder); });
    regWrite_(ss, 'レンタカー', {
      '受付日時': at, '予約コード': code, '氏名': d.name, '生年月日': d.birth, '住所': d.address, '電話': d.phone, 'メール': d.email,
      '免許の種類': d.kind === 'overseas' ? '海外免許＋国際運転免許証' : '日本の免許証', '免許証番号': d.lic, '免許証の有効期限': d.exp,
      '利用開始日': d.from, '返却日': d.to, '免許証（表）': u.front, '免許証（裏）': u.back, '国際運転免許証': u.idp || '', 'パスポート': u.passport || '',
      '署名': u.signature, '同意した免責事項': clean_(req.terms_version, 40), '言語': req.lang === 'en' ? 'en' : 'ja', '受付ID': id, '削除予定日': addYears_(d.to, CAR_KEEP_YEARS), '乗車人数': d.pax
    });
    if (code) regStatus_(ss, code, { 'レンタカー': '希望あり', 'レンタカー書類の提出': at });
  });
  try {
    regNotify_('レンタカー書類の提出 ' + (code || d.name), (code ? '予約コード：' + code + '\n' : '') + '運転する方：' + d.name + '\n乗車人数：' + d.pax + '名\n利用期間：' + d.from + '〜' + d.to +
      '\n\n免許証の写真と署名をスプレッドシート「BR 宿泊者名簿」の「レンタカー」シートで確認し、鍵の受け渡しをご連絡ください。');
  } catch (e) { console.error(e); }
  return { received: true, id: id };
}

/* 保管期限を過ぎた名簿・レンタカー書類を削除（毎日1回） */
function regCleanup() {
  if (!prop_('REG_SS_ID')) return;
  const ss = regSs_(), today = today_();
  const trashLinks = r => Object.keys(r).forEach(k => {
    const m = String(r[k]).match(/^https:\/\/drive\.google\.com\/file\/d\/([^/]+)\/view$/);
    if (m) { try { DriveApp.getFileById(m[1]).setTrashed(true); } catch (e) { } }
  });
  // 宿泊者名簿：期限が来たら行ごと削除
  const gs = ss.getSheetByName('宿泊者名簿');
  regRows_(ss, '宿泊者名簿').filter(r => r['削除予定日'] && r['削除予定日'] <= today)
    .sort((a, b) => b._row - a._row).forEach(r => { trashLinks(r); gs.deleteRow(r._row); });
  // レンタカー：写真と連絡先だけ消し、契約の記録（氏名・免許証番号・期間など）は残す
  regRows_(ss, 'レンタカー').filter(r => r['削除予定日'] && /^\d{4}-/.test(r['削除予定日']) && r['削除予定日'] <= today).forEach(r => {
    trashLinks(r);
    REG_SCHEMA['レンタカー'].forEach(k => { if (CAR_KEEP_COLS.indexOf(k) < 0) r[k] = ''; });
    r['削除予定日'] = '写真・連絡先は削除済み（' + today + '）';
    regWrite_(ss, 'レンタカー', r);
  });
  const keep = {};
  ['宿泊者名簿', 'レンタカー'].forEach(n => regRows_(ss, n).forEach(r => keep[r['予約コード']] = 1));
  const st = ss.getSheetByName('提出状況');
  regRows_(ss, '提出状況').filter(r => !keep[r['予約コード']] && r['チェックアウト'] && addYears_(r['チェックアウト'], REG_KEEP_YEARS) <= today)
    .sort((a, b) => b._row - a._row).forEach(r => st.deleteRow(r._row));
}

/* オーナーが最初に1回実行：保存先の作成と毎日の削除処理の登録 */
function setupRegistration() {
  const ss = regSs_(); regFolder_();
  ScriptApp.getProjectTriggers().filter(t => t.getHandlerFunction() === 'regCleanup').forEach(t => ScriptApp.deleteTrigger(t));
  ScriptApp.newTrigger('regCleanup').timeBased().everyDays(1).atHour(4).create();
  ScriptApp.getProjectTriggers().filter(t => t.getHandlerFunction() === 'regDigest').forEach(t => ScriptApp.deleteTrigger(t));
  ScriptApp.newTrigger('regDigest').timeBased().everyDays(1).atHour(8).create();
  // 確認画面（alert）はエディタから実行すると止まって見えるため、消える通知だけにする
  try { SpreadsheetApp.getActive().toast('宿泊者名簿の保存先を作成しました。このファイルとフォルダは共有しないでください。', 'BLACK RESIDENCE', 10); } catch (e) { }
  console.log('宿泊者名簿：' + ss.getUrl());
}
function showRegistrationLinks() {
  const ss = regSs_();
  SpreadsheetApp.getUi().alert('宿泊者名簿：' + ss.getUrl() + '\n画像フォルダ：' + regFolder_().getUrl());
}


/* =========================================================
   毎朝の「未提出者一覧」メール
   Airbnbのカレンダー書き出し（iCal）から予約コードとチェックイン日を読み、
   7日以内に到着する予約のうち、名簿が未提出のもの・レンタカー書類が未提出のものを知らせる
   （カレンダーURLはスクリプトプロパティ REG_ICAL_URLS に保存。複数はスペース区切り）
   ========================================================= */
function icalBookings_(text) {
  const lines = String(text).replace(/\r\n/g, '\n').replace(/\n[ \t]/g, '').split('\n');
  const out = []; let ev = null;
  lines.forEach(l => {
    if (l === 'BEGIN:VEVENT') ev = {};
    else if (l === 'END:VEVENT') { if (ev) out.push(ev); ev = null; }
    else if (ev) {
      const i = l.indexOf(':'); if (i < 0) return;
      const k = l.slice(0, i).split(';')[0], v = l.slice(i + 1);
      if (k === 'DTSTART' || k === 'DTEND') { const m = v.match(/(\d{4})(\d{2})(\d{2})/); if (m) ev[k] = m[1] + '-' + m[2] + '-' + m[3]; }
      else if (k === 'SUMMARY' || k === 'DESCRIPTION') ev[k] = v.replace(/\\n/g, '\n').replace(/\\,/g, ',');
    }
  });
  return out.map(e => {
    const m = String(e.DESCRIPTION || '').match(/reservations\/details\/([A-Z0-9]+)/i);
    return m && e.DTSTART ? { code: m[1].toUpperCase(), checkin: e.DTSTART, checkout: e.DTEND || '' } : null;
  }).filter(Boolean);
}
function regDigest() {
  const urls = prop_('REG_ICAL_URLS').split(/\s+/).filter(Boolean);
  if (!urls.length) return;
  const today = today_();
  const in7 = Utilities.formatDate(new Date(Date.now() + 7 * 864e5), TZ, 'yyyy-MM-dd');
  let books = [];
  urls.forEach(u => {
    try { books = books.concat(icalBookings_(UrlFetchApp.fetch(u, { muteHttpExceptions: true }).getContentText())); }
    catch (e) { console.error('ical ' + e); }
  });
  const soon = books.filter(b => b.checkin >= today && b.checkin <= in7).sort((a, b) => a.checkin < b.checkin ? -1 : 1);
  if (!soon.length) return;
  const ss = regSs_();
  const st = {}; regRows_(ss, '提出状況').forEach(r => st[r['予約コード']] = r);
  const noReg = soon.filter(b => !st[b.code] || !st[b.code]['名簿の提出']);
  const noCar = soon.filter(b => st[b.code] && st[b.code]['レンタカー'] === '希望あり' && !st[b.code]['レンタカー書類の提出']);
  if (!noReg.length && !noCar.length) return;
  const line = b => '・' + b.checkin + ' 着　予約コード ' + b.code + (st[b.code] && st[b.code]['代表者'] ? '　' + st[b.code]['代表者'] : '') + (b.checkin === in7 ? '　← 今日が7日前' : '');
  regNotify_('未提出のご予約（7日以内に到着）',
    (noReg.length ? '宿泊者名簿が未提出：\n' + noReg.map(line).join('\n') + '\n\n' : '') +
    (noCar.length ? 'レンタカー希望で、免許証・同意書が未提出：\n' + noCar.map(line).join('\n') + '\n\n' : '') +
    '「今日が7日前」の予約には、予約サイトのメッセージでリマインドを送ってください。\nフォームのURL：' + prop_('REG_FORM_URL') + '?code=予約コード');
}
function setRegIcalFromMenu() {
  const ui = SpreadsheetApp.getUi();
  const r = ui.prompt('AirbnbのカレンダーURL', 'Airbnbの「カレンダーを書き出す」に表示されるURL（.ics）を貼り付けてください。複数ある場合はスペースで区切ります。', ui.ButtonSet.OK_CANCEL);
  if (r.getSelectedButton() !== ui.Button.OK) return;
  setProp_('REG_ICAL_URLS', r.getResponseText().trim());
  if (!prop_('REG_FORM_URL')) setProp_('REG_FORM_URL', 'https://heartfelt-speculoos-7876e3.netlify.app/#register');
  ui.alert('登録しました。毎朝8時ごろ、7日以内に到着する予約のうち未提出のものがあればメールでお知らせします。');
}
