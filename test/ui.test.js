const { chromium, devices } = require('playwright');
const { start } = require('./server');
const assert = require('assert');
const PORT = 8787, B = `http://localhost:${PORT}`;
const shots = __dirname + '/shots/';
require('fs').mkdirSync(shots, { recursive: true });

const { E, srv } = start(PORT, E => {
  const s = { name: 'IZUMI', role: 'owner', active: 'TRUE', created_at: 'x' };
  E.api.setPw_(s, 'correct-horse-1'); E.api.writeRow_('Staff', s);
  ['open_time:00:00', 'close_time:23:59', 'service_public:TRUE'].forEach(kv => { const [k, ...v] = kv.split(':'); E.api.setSetting_(k, v.join(':')); });
  E.api.setProp_('SQUARE_ACCESS_TOKEN', 'TEST_TOKEN'); E.api.setProp_('SQUARE_LOCATION_ID', 'LOC123');
  const add = (id, o) => E.api.writeRow_('Wines', Object.assign({ id, status: 'Available', public: 'TRUE', archived: 'FALSE', featured: 'FALSE', sold_count: 0, photo_url: '' }, o));
  add('w1', { category: 'champagne', name: 'Ruinart Blanc de Blancs', producer: 'Ruinart', region: 'France, Champagne', vintage: 'NV', grapes: 'Chardonnay', volume: '750ml', desc_en: 'Fresh citrus and white flowers with a fine, creamy mousse.', desc_ja: '柑橘と白い花の香り、きめ細かな泡。', price: 18000, stock: 3, sort: 10, featured: 'TRUE', photo_url: '/apple-touch-icon.png' });
  add('w2', { category: 'champagne', name: 'Krug Grande Cuvée', producer: 'Krug', region: 'France, Champagne', volume: '750ml', price: 52000, stock: 0, sort: 20 });
  add('w3', { category: 'white', name: 'Chablis 1er Cru', producer: 'William Fèvre', vintage: '2021', volume: '750ml', price: 9800, stock: 0, status: 'Subject to Availability', sort: 30 });
  add('w4', { category: 'red', name: 'Barolo', producer: 'G.D. Vajra', vintage: '2019', grapes: 'Nebbiolo', price: 14000, stock: 2, sort: 40 });
});

(async () => {
  const browser = await chromium.launch();
  const errors = [];
  const ctx = await browser.newContext(Object.assign({}, devices['iPhone 13']));
  const page = await ctx.newPage();
  page.on('pageerror', e => errors.push('guest: ' + e.message));
  page.on('console', m => { if (m.type() === 'error') errors.push('guest console: ' + m.text()); });

  // ---- guest ----
  await page.goto(B + '/#wine');
  await page.waitForSelector('.wcard');
  await page.screenshot({ path: shots + 'g1-menu-ja.png', fullPage: true });
  assert.ok(await page.isVisible('text=Drink & Wine Delivery'));
  assert.ok(await page.isVisible('text=売り切れ'), 'sold out label');
  // sold out has no qty buttons
  assert.strictEqual(await page.locator('.wcard').nth(1).locator('.qty').count(), 0);
  await page.locator('.wcard').first().locator('button[aria-label="増やす"]').click();
  await page.locator('.wcard').first().locator('button[aria-label="増やす"]').click();
  await page.click('.tabs button:has-text("白ワイン")');
  await page.locator('.wcard').first().locator('button[aria-label="増やす"]').click();
  assert.ok((await page.textContent('.cartbar')).includes('¥45,800'));
  await page.click('text=注文内容の確認へ');
  await page.waitForSelector('#wo-send');
  await page.click('#wo-send'); // validation
  assert.ok(await page.isVisible('#wo-name-err'));
  await page.fill('#wo-name', 'Anna Smith');
  await page.fill('#wo-contact', 'anna@example.com');
  await page.selectOption('#wo-time', '19:30');
  await page.fill('#wo-note', 'Please chill');
  await page.click('#wo-send');
  assert.ok(await page.isVisible('#wo-age-err'));
  await page.check('#wo-age');
  await page.screenshot({ path: shots + 'g2-form.png', fullPage: true });
  await page.click('#wo-send');
  await page.waitForSelector('text=受付番号');
  await page.screenshot({ path: shots + 'g3-done.png', fullPage: true });
  assert.ok(E.mails.some(m => m.to === 'anna@example.com'), 'guest ack mail');
  // EN + localStorage holds no personal info
  const ls = await page.evaluate(() => JSON.stringify(localStorage));
  assert.ok(!ls.includes('Anna') && !ls.includes('anna@'), 'no PII stored on device');
  await page.click('.lang button[data-lang="en"]');
  await page.goto(B + '/#wine'); await page.waitForSelector('.wcard');
  assert.ok(await page.isVisible('text=Order Hours: 12:00 AM – 11:59 PM'));
  await page.screenshot({ path: shots + 'g4-menu-en.png', fullPage: true });
  // home still works
  await page.goto(B + '/'); await page.waitForSelector('.hero');

  // closed state
  E.api.setSetting_('close_time', '00:01');
  await page.goto(B + '/#wine'); await page.reload(); await page.waitForSelector('.wm-closed');
  assert.strictEqual(await page.locator('.qty').count(), 0, 'no ordering when closed');
  await page.screenshot({ path: shots + 'g5-closed.png', fullPage: true });
  E.api.setSetting_('close_time', '23:59');

  // ---- house items search ----
  await page.click('.lang button[data-lang="ja"]');
  await page.goto(B + '/'); await page.waitForSelector('#q');
  await page.waitForTimeout(800);
  await page.fill('#q', 'おーぶん');
  await page.waitForSelector('.results a[href="#eq-oven"]');
  await page.fill('#q', 'ドライヤー');
  const nr = await page.textContent('.results');
  assert.ok(nr.includes('見つかりませんでした') && !nr.includes('管理人'), 'no-result text without host: ' + nr);
  await page.fill('#q', 'wifi');
  await page.click('.results a[href="#eq-wifi"]');
  await page.waitForSelector('text=使い方');
  assert.ok(await page.isVisible('text=blacknet'), 'how-to on detail');
  await page.screenshot({ path: shots + 'h2-item-detail.png', fullPage: true });
  await page.goto(B + '/#house'); await page.waitForSelector('#hq');
  await page.fill('#hq', 'ごみ');
  assert.strictEqual(await page.locator('#houseList [data-item]:not([hidden])').count(), 1, 'house filter');
  await page.fill('#hq', '');
  await page.screenshot({ path: shots + 'h1-house.png', fullPage: true });
  await page.goto(B + '/'); await page.fill('#q', 'kitchen'); await page.waitForSelector('.results a');
  await page.screenshot({ path: shots + 'h0-search.png' });

  // ---- requests page ----
  await page.goto(B + '/#review'); await page.waitForSelector('#rv-send');
  assert.ok(!(await page.textContent('#app')).includes('レビュー'), 'no review wording on requests page');
  await page.click('.fb-cat[data-c="設備の不具合"]');
  await page.fill('#rv-text', '寝室の暖房がつかない');
  await page.screenshot({ path: shots + 'r1-requests.png', fullPage: true });
  await page.click('#rv-send'); await page.waitForSelector('.done');
  assert.ok(E.api.readAll_('Feedback').some(f => f.text === '寝室の暖房がつかない' && f.category === '設備の不具合'), 'request saved');
  await page.goto(B + '/#checkout'); await page.waitForSelector('text=レビューのお願い');
  await page.screenshot({ path: shots + 'r2-checkout.png', fullPage: true });

  // ---- admin ----
  const a = await ctx.newPage();
  a.on('pageerror', e => errors.push('admin: ' + e.message));
  a.on('console', m => { if (m.type() === 'error') errors.push('admin console: ' + m.text()); });
  await a.goto(B + '/admin/');
  await a.fill('#lgName', 'IZUMI'); await a.fill('#lgPw', 'correct-horse-1'); await a.click('#loginForm button');
  await a.waitForSelector('.tiles');
  await a.screenshot({ path: shots + 'a1-dash.png', fullPage: true });
  await a.click('.nav a[data-nav="orders"]');
  await a.waitForSelector('.item');
  await a.click('.item');
  await a.waitForSelector('text=Order #00001');
  await a.screenshot({ path: shots + 'a2-order-new.png', fullPage: true });
  await a.click('button:has-text("承認する")');
  await a.waitForSelector('#createLink');
  await a.click('#createLink');
  await a.waitForSelector('#qr');
  await a.screenshot({ path: shots + 'a3-order-pay.png', fullPage: true });
  const msg = await a.textContent('.paybox .msg');
  assert.ok(msg.includes('Order: #00001') && msg.includes('Total: ¥45,800') && msg.includes('https://sandbox.square.link/'), 'payment message');
  assert.ok(msg.includes('Today, 19:30'), 'delivery in message: ' + msg);
  // stock reserved: w1 3 -> 1
  assert.strictEqual(E.api.readAll_('Wines').find(w => w.id === 'w1').stock, '1');
  // pay at square and check
  const so = Object.values(E.sq.orders)[0]; E.sq.pay(so.id);
  await a.click('#checkPay');
  await a.waitForSelector('button:has-text("配達に出発")');
  await a.click('button:has-text("配達に出発")');
  await a.waitForSelector('button:has-text("配達完了")');
  // wines
  await a.click('.nav a[data-nav="wines"]');
  await a.waitForSelector('#wl .item');
  await a.screenshot({ path: shots + 'a4-wines.png', fullPage: true });
  await a.click('text=＋ 追加');
  await a.waitForSelector('#f_name');
  await a.fill('#f_name', 'Domaine Tempier Rosé');
  await a.selectOption('#f_category', 'rose');
  await a.fill('#f_price', '8800');
  await a.fill('#f_stock', '4');
  await a.check('#f_public');
  await a.click('#wSave');
  await a.waitForURL(/#wine\/w[0-9a-f]+/);
  await a.waitForSelector('#wDup');
  // upload a photo (generated PNG)
  const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAIAAAADCAYAAAC56t6BAAAAEklEQVR42mNk+M9Qz0AEYBxVSF+FAP5FDvcfRYWgAAAAAElFTkSuQmCC', 'base64');
  await a.setInputFiles('#phPick', { name: 'x.png', mimeType: 'image/png', buffer: png });
  await a.waitForSelector('#phDel');
  const rose = E.api.readAll_('Wines').find(w => w.name === 'Domaine Tempier Rosé');
  assert.ok(rose && rose.photo_url && rose.stock === '4', 'rose saved with photo & stock');
  await a.screenshot({ path: shots + 'a5-wine-edit.png', fullPage: true });
  // inventory +/-
  await a.click('.nav a[data-nav="stock"]');
  await a.waitForSelector('[data-id="w4"]');
  await a.click('[data-id="w4"] [data-d="1"]'); await a.click('[data-id="w4"] [data-d="1"]'); await a.click('[data-id="w4"] [data-d="-1"]');
  await a.waitForTimeout(1500);
  assert.strictEqual(E.api.readAll_('Wines').find(w => w.id === 'w4').stock, '3', 'debounced stock +1');
  await a.fill('[data-id="w2"] [data-set]', '6'); await a.press('[data-id="w2"] [data-set]', 'Enter'); await a.locator('[data-id="w2"] [data-set]').evaluate(e => e.dispatchEvent(new Event('change')));
  await a.waitForTimeout(800);
  assert.strictEqual(E.api.readAll_('Wines').find(w => w.id === 'w2').stock, '6', 'direct input');
  await a.click('.nav a[data-nav="stock"]'); await a.waitForSelector('[data-id="w4"]');
  assert.ok((await a.textContent('[data-id="w4"]')).includes('最終入荷'), 'stock-in date shown');
  await a.screenshot({ path: shots + 'a6-stock.png', fullPage: true });
  await a.click('text=変更履歴'); await a.waitForSelector('[data-undo]');
  await a.screenshot({ path: shots + 'a7-log.png', fullPage: true });
  // items admin
  await a.click('.nav a[data-nav="items"]'); await a.waitForSelector('text=House Items');
  await a.screenshot({ path: shots + 'a9-items.png', fullPage: true });
  await a.click('text=＋ 追加'); await a.waitForSelector('#i_name_ja');
  await a.fill('#i_name_ja', 'ヘアアイロン'); await a.fill('#i_name_en', 'Hair straightener');
  await a.selectOption('#i_category', 'バス・洗面'); await a.fill('#i_keywords', 'ストレートアイロン コテ');
  await a.fill('#i_location_ja', '2階 洗面台の右の引き出し'); await a.fill('#i_location_en', 'Upstairs, right drawer of the washbasin');
  await a.fill('#i_how_to_ja', '電源を入れる\n2分待つ');
  await a.click('#iSave'); await a.waitForURL(/#item\/i[0-9a-f]+/); await a.waitForSelector('#iDel');
  await a.setInputFiles('[data-up="location"] >> nth=1', { name: 'x.png', mimeType: 'image/png', buffer: png });
  await a.waitForSelector('[data-del="location"]');
  await a.screenshot({ path: shots + 'a10-item-edit.png', fullPage: true });
  await page.goto(B + '/'); await page.waitForTimeout(300); await page.reload(); await page.waitForSelector('#q'); await page.waitForTimeout(800);
  await page.fill('#q', 'こて'); await page.waitForSelector('.results a:has-text("ヘアアイロン")');
  // settings
  await a.click('.nav a[data-nav="settings"]'); await a.waitForSelector('#sSave');
  await a.screenshot({ path: shots + 'a8-settings.png', fullPage: true });
  // guest sees new rosé + sold-out restock
  await page.goto(B + '/#wine'); await page.reload(); await page.waitForSelector('.wcard');
  assert.ok(await page.isVisible('.tabs button:has-text("ロゼワイン")'), 'new category visible');

  // iPad view of admin order
  const ip = await browser.newContext(Object.assign({}, devices['iPad (gen 7)']));
  const g2 = await ip.newPage();
  await g2.goto(B + '/#wine'); await g2.waitForSelector('.wcard');
  await g2.screenshot({ path: shots + 'i1-ipad-menu.png' });
  // dark
  const dk = await browser.newContext(Object.assign({}, devices['iPhone 13'], { colorScheme: 'dark' }));
  const d2 = await dk.newPage(); await d2.goto(B + '/#wine'); await d2.waitForSelector('.wcard');
  await d2.screenshot({ path: shots + 'd1-dark.png', fullPage: true });


  // ---- 宿泊者名簿 → レンタカー（予約コードはURLから自動入力） ----
  const icon = __dirname + '/../site/apple-touch-icon.png';
  await page.click('.lang button[data-lang="ja"]');
  await page.goto(B + '/#register?code=HMTEST99'); await page.waitForSelector('#r-code');
  assert.strictEqual(await page.inputValue('#r-code'), 'HMTEST99', 'code prefilled');
  assert.ok(await page.isHidden('#protoNote'), 'no prototype note on register');
  await page.fill('#r-in', '2027-01-10'); await page.fill('#r-out', '2027-01-08');
  await page.click('#r-next'); assert.ok(await page.isVisible('#r-out-err'), 'date order checked');
  await page.fill('#r-out', '2027-01-15');
  await page.screenshot({ path: shots + 'r1-booking.png', fullPage: true });
  await page.click('#r-next'); await page.waitForSelector('#r0-nm');
  assert.strictEqual(await page.locator('#r1-nm').count(), 0, 'one guest by default');
  await page.fill('#r0-nm', 'Anna Smith');
  await page.check('input[name="r0-res"][value="no"]');
  assert.ok(await page.isVisible('#r0-nat'), 'passport fields for non-resident');
  await page.fill('#r0-ad', '1 High St, Sydney, Australia'); await page.fill('#r0-em', 'anna@example.com');
  await page.fill('#r0-nat', 'Australia'); await page.fill('#r0-no', 'PA1234567');
  assert.strictEqual(await page.locator('#r-add').count(), 0, 'lead guest only');
  await page.click('#r-next'); assert.ok(await page.isVisible('#r0-ph-err'), 'passport photo required');
  await page.setInputFiles('input[data-g="0"]', icon); await page.waitForSelector('.photo img');
  assert.strictEqual(await page.inputValue('#r0-nat'), 'Australia', 'values kept after photo');
  await page.screenshot({ path: shots + 'r2-guests.png', fullPage: true });
  await page.click('#r-next'); await page.waitForSelector('#r-send');
  await page.click('#r-send'); assert.ok(await page.isVisible('#r-car-err'), 'car question required');
  await page.check('input[name="r-car"][value="yes"]'); await page.check('#r-ok');
  await page.screenshot({ path: shots + 'r3-confirm.png', fullPage: true });
  await page.click('#r-send'); await page.waitForSelector('text=レンタカーの申し込みへ');
  const rb = Object.values(E.books)[0];
  assert.ok(rb && rb.sheets['宿泊者名簿'].data.length === 2, 'lead guest saved');
  assert.ok(rb.sheets['宿泊者名簿'].data[1][12].startsWith('https://drive.google.com/'), 'passport saved to drive');
  await page.click('text=レンタカーの申し込みへ'); await page.waitForSelector('#c-name');
  assert.strictEqual(await page.inputValue('#c-code'), 'HMTEST99', 'car code carried over');
  assert.strictEqual(await page.inputValue('#c-name'), 'Anna Smith', 'driver name carried over');
  await page.fill('#c-birth', '1990-05-01'); await page.fill('#c-tel', '+61 400 000 000');
  await page.check('input[name="c-kind"][value="overseas"]');
  await page.selectOption('#c-pax', '3'); await page.fill('#c-lic', 'X123'); await page.fill('#c-exp', '2029-01-01'); await page.fill('#c-from', '2027-01-11'); await page.fill('#c-to', '2027-01-14');
  await page.click('#c-next'); await page.waitForSelector('.photo');
  assert.strictEqual(await page.locator('.photo label').count(), 4, 'IDP & passport for overseas');
  await page.click('#c-next'); assert.ok(await page.isVisible('#ph-err'), 'photos required');
  for (const k of ['front', 'back', 'idp', 'passport']) { await page.setInputFiles(`input[data-side="${k}"]`, icon); await page.waitForSelector(`input[data-side="${k}"] >> xpath=.. >> img`); }
  await page.screenshot({ path: shots + 'c1-photos.png', fullPage: true });
  await page.click('#c-next'); await page.check('#t1'); await page.check('#t2'); await page.check('#t3'); await page.click('#c-next');
  await page.waitForSelector('#sig');
  const bx = await page.locator('#sig').boundingBox();
  await page.mouse.move(bx.x + 30, bx.y + 60); await page.mouse.down(); await page.mouse.move(bx.x + 150, bx.y + 90, { steps: 8 }); await page.mouse.up();
  await page.screenshot({ path: shots + 'c2-sign.png', fullPage: true });
  await page.click('#c-send'); await page.waitForSelector('text=同意書と免許証の写真を受け付けました');
  assert.ok(rb.sheets['レンタカー'].data.length === 2 && rb.sheets['レンタカー'].data[1][16].startsWith('https://') && rb.sheets['レンタカー'].data[1][21] === '3', 'car saved with signature');
  assert.ok(rb.sheets['提出状況'].data[1][7] !== '', 'status shows car submitted');
  const ls2 = await page.evaluate(() => JSON.stringify(localStorage));
  assert.ok(!ls2.includes('Anna') && !ls2.includes('PA1234567'), 'no PII stored on device');
  await page.click('.lang button[data-lang="en"]'); await page.goto(B + '/#register'); await page.waitForSelector('#r-code');
  await page.screenshot({ path: shots + 'r4-en.png', fullPage: true });
  await page.click('.lang button[data-lang="ja"]');

  // overflow check
  for (const p of [page, a]) {
    const ov = await p.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
    assert.ok(ov <= 0, 'horizontal overflow ' + ov);
  }
  console.log('ERRORS:', errors.filter(e => !/ERR_NAME_NOT_RESOLVED|fonts\.g|Failed to load resource/.test(e)));
  await browser.close(); srv.close();
  console.log('UI OK');
})().catch(e => { console.error(e); process.exit(1); });
