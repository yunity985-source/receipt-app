import * as db from './db.js';
import { CATEGORIES, CATEGORY_NAMES, categoryColor, looksLikeAlcohol, PAYMENT_METHODS, PAYMENT_METHOD_NAMES, paymentInfo, guessPaymentMethod, AEON_PAY } from './categories.js';
import { analyzeReceipt, hasApiKey } from './claude.js';

const $view = document.getElementById('view');
const analyzing = new Set(); // 読み取り中のレシートID
let objectUrls = [];
let openCategory = null;

// ---------- ユーティリティ ----------
const yen = (n) => '¥' + Math.round(n || 0).toLocaleString('ja-JP');
const fmt = (n) => (Number(n) || 0).toLocaleString('ja-JP');
const num = (v) => Number(String(v ?? '').replace(/[^\d-]/g, '')) || 0; // 「1,234」→1234
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const pad = (n) => String(n).padStart(2, '0');
const todayStr = () => { const d = new Date(); return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`; };
const monthOf = (date) => (date || '').slice(0, 7);
const shiftMonth = (ym, diff) => { const [y, m] = ym.split('-').map(Number); const d = new Date(y, m - 1 + diff, 1); return `${d.getFullYear()}-${pad(d.getMonth() + 1)}`; };
const monthLabel = (ym) => { const [y, m] = ym.split('-'); return `${y}年${Number(m)}月`; };
const methodOf = (r) => {
  // AEON Pay 追加前に QRコード決済として保存したものも AEON Pay として扱う
  if (r.paymentMethod === 'QRコード決済' && AEON_PAY.test(r.payment || '')) return 'AEON Pay';
  return PAYMENT_METHOD_NAMES.includes(r.paymentMethod) ? r.paymentMethod : guessPaymentMethod(r.payment);
};
const newId = () => (crypto.randomUUID ? crypto.randomUUID() : Date.now().toString(36) + Math.random().toString(36).slice(2));

function toast(msg, ms = 2500) {
  const t = document.getElementById('toast');
  t.textContent = msg;
  t.hidden = false;
  clearTimeout(toast.timer);
  toast.timer = setTimeout(() => (t.hidden = true), ms);
}

function url(blob) {
  const u = URL.createObjectURL(blob);
  objectUrls.push(u);
  return u;
}

function showLightbox(src) {
  const lb = document.getElementById('lightbox');
  lb.querySelector('img').src = src;
  lb.hidden = false;
}
document.getElementById('lightbox').addEventListener('click', (e) => (e.currentTarget.hidden = true));

// 撮影画像を縮小して JPEG にする（保存容量と API 料金の節約）
async function compressImage(file, maxEdge = 2000, quality = 0.85) {
  const bmp = await createImageBitmap(file, { imageOrientation: 'from-image' });
  const scale = Math.min(1, maxEdge / Math.max(bmp.width, bmp.height));
  const canvas = document.createElement('canvas');
  canvas.width = Math.round(bmp.width * scale);
  canvas.height = Math.round(bmp.height * scale);
  canvas.getContext('2d').drawImage(bmp, 0, 0, canvas.width, canvas.height);
  bmp.close?.();
  return new Promise((resolve) => canvas.toBlob(resolve, 'image/jpeg', quality));
}

// レシート1枚の金額をカテゴリ別に分ける。
// 明細の合計と支払額の差（外税・端数）は各カテゴリへ比例配分する。
function allocate(r) {
  const out = {};
  const items = r.items || [];
  const itemsSum = items.reduce((s, i) => s + (Number(i.price) || 0), 0);
  if (!items.length || itemsSum <= 0) {
    out['その他'] = Number(r.total) || 0;
    return out;
  }
  const total = Number(r.total) || itemsSum;
  for (const i of items) {
    const c = CATEGORY_NAMES.includes(i.category) ? i.category : 'その他';
    out[c] = (out[c] || 0) + ((Number(i.price) || 0) * total) / itemsSum;
  }
  return out;
}

// ---------- ルーティング ----------
async function route() {
  objectUrls.forEach((u) => URL.revokeObjectURL(u));
  objectUrls = [];
  const h = location.hash.replace(/^#/, '') || '/';
  const tab = h.startsWith('/settings') ? 'settings' : h.startsWith('/add') ? 'add' : 'home';
  document.querySelectorAll('.tabbar a').forEach((a) => a.classList.toggle('active', a.dataset.tab === tab));

  let m;
  if ((m = h.match(/^\/r\/(.+)$/))) return renderEditor(decodeURIComponent(m[1]));
  if (h.startsWith('/add')) return renderAdd();
  if (h.startsWith('/settings')) return renderSettings();
  m = h.match(/^\/m\/(\d{4}-\d{2})$/);
  return renderHome(m ? m[1] : monthOf(todayStr()));
}
window.addEventListener('hashchange', route);

// ---------- 集計（ホーム） ----------
async function renderHome(ym) {
  const all = await db.listReceipts();
  const inMonth = all.filter((r) => monthOf(r.date) === ym).sort((a, b) => (b.date + (b.time || '')).localeCompare(a.date + (a.time || '')));
  const counted = (list) => list.filter((r) => r.status !== 'duplicate');
  const sumOf = (list) => counted(list).reduce((s, r) => s + (Number(r.total) || 0), 0);
  const total = sumOf(inMonth);
  const prevTotal = sumOf(all.filter((r) => monthOf(r.date) === shiftMonth(ym, -1)));

  const byCat = {};
  for (const r of counted(inMonth)) for (const [c, v] of Object.entries(allocate(r))) byCat[c] = (byCat[c] || 0) + v;
  const cats = CATEGORIES.filter((c) => byCat[c.name] > 0.5).sort((a, b) => byCat[b.name] - byCat[a.name]);
  const maxCat = Math.max(1, ...cats.map((c) => byCat[c.name]));

  const months = Array.from({ length: 6 }, (_, i) => shiftMonth(ym, i - 5));
  const monthTotals = months.map((mm) => sumOf(all.filter((r) => monthOf(r.date) === mm)));
  const maxMonth = Math.max(1, ...monthTotals);

  const byPay = {};
  for (const r of counted(inMonth)) { const p = methodOf(r); byPay[p] = (byPay[p] || 0) + (Number(r.total) || 0); }
  const pays = PAYMENT_METHODS.filter((p) => byPay[p.name] > 0).sort((a, b) => byPay[b.name] - byPay[a.name]);
  const maxPay = Math.max(1, ...pays.map((p) => byPay[p.name]));
  const payCount = (name) => counted(inMonth).filter((r) => methodOf(r) === name).length;

  let diffHtml = '';
  if (prevTotal > 0) {
    const d = total - prevTotal;
    diffHtml = `前月 ${yen(prevTotal)}（${d >= 0 ? '+' : '−'}${yen(Math.abs(d)).slice(1)}）`;
  }

  $view.innerHTML = `
    <section class="card">
      <div class="row monthnav">
        <a class="iconbtn" href="#/m/${shiftMonth(ym, -1)}" aria-label="前の月">‹</a>
        <span class="label">${monthLabel(ym)}</span>
        <a class="iconbtn" href="#/m/${shiftMonth(ym, 1)}" aria-label="次の月">›</a>
      </div>
      <div class="total">${yen(total)}</div>
      <div class="compare muted">${counted(inMonth).length}枚のレシート${diffHtml ? '　' + diffHtml : ''}</div>
      ${cats.length ? `<div class="stack">${cats.map((c) => `<span style="width:${(byCat[c.name] / total) * 100}%;background:${c.color}" title="${c.name}"></span>`).join('')}</div>` : ''}
      <div id="cats">
        ${cats.map((c) => `
          <button class="cat" data-cat="${c.name}">
            <div class="row">
              <span class="dot" style="background:${c.color}"></span>
              <span>${c.name}</span><span class="spacer"></span>
              <span class="muted">${Math.round((byCat[c.name] / total) * 100)}%</span>
              <span class="amt">${yen(byCat[c.name])}</span>
            </div>
            <div class="bar" style="width:${(byCat[c.name] / maxCat) * 100}%;background:${c.color}"></div>
          </button>
          ${openCategory === c.name ? catItemsHtml(inMonth, c.name) : ''}`).join('')}
      </div>
      ${!inMonth.length ? '<div class="empty">この月のレシートはまだありません。<br>下の「撮影」から追加しましょう。</div>' : ''}
    </section>

    ${pays.length ? `
    <section class="card">
      <h2>支払方法別</h2>
      ${pays.map((p) => `
        <div class="cat">
          <div class="row">
            <span>${p.icon}</span><span>${p.name}</span><span class="muted">${payCount(p.name)}枚</span><span class="spacer"></span>
            <span class="muted">${Math.round((byPay[p.name] / total) * 100)}%</span>
            <span class="amt">${yen(byPay[p.name])}</span>
          </div>
          <div class="bar" style="width:${(byPay[p.name] / maxPay) * 100}%;background:${p.color}"></div>
        </div>`).join('')}
    </section>` : ''}

    <section class="card">
      <h2>月ごとの推移</h2>
      <div class="months">
        ${months.map((mm, i) => `
          <a class="m ${mm === ym ? 'cur' : ''}" href="#/m/${mm}">
            <div class="b" style="height:${(monthTotals[i] / maxMonth) * 80}px"></div>
            ${Number(mm.slice(5))}月
          </a>`).join('')}
      </div>
    </section>

    ${inMonth.length ? `
    <section class="card">
      <h2>レシート一覧</h2>
      <div id="list">
        ${inMonth.map((r) => `
          <a class="receipt" href="#/r/${encodeURIComponent(r.id)}">
            <span class="noimg" data-img="${esc(r.id)}"></span>
            <div class="info">
              <div class="store">${esc(r.store || '（店名なし）')}${statusBadge(r)}</div>
              <div class="muted">${esc(r.date)} ${esc(r.time || '')}・${(r.items || []).length}品目・${paymentInfo(methodOf(r)).icon}${esc(methodOf(r))}</div>
            </div>
            <div class="amt">${yen(r.total)}</div>
          </a>`).join('')}
      </div>
    </section>` : ''}
  `;

  $view.querySelectorAll('.cat').forEach((b) =>
    b.addEventListener('click', () => {
      openCategory = openCategory === b.dataset.cat ? null : b.dataset.cat;
      renderHome(ym);
    })
  );

  // サムネイルは後から読み込む
  for (const el of $view.querySelectorAll('[data-img]')) {
    const blob = await db.getImage(el.dataset.img);
    if (blob && el.isConnected) {
      const img = document.createElement('img');
      img.src = url(blob);
      img.alt = '';
      el.replaceWith(img);
    }
  }
}

function catItemsHtml(receipts, cat) {
  const rows = [];
  for (const r of receipts) if (r.status !== 'duplicate') for (const i of r.items || []) if (i.category === cat) rows.push({ ...i, date: r.date });
  if (!rows.length) return '<div class="catitems">明細なし（合計のみのレシート）</div>';
  rows.sort((a, b) => b.date.localeCompare(a.date));
  return `<div class="catitems">${rows.map((i) => `<div><span>${esc(i.date.slice(5).replace('-', '/'))} ${esc(i.name)}${i.quantity > 1 ? ' ×' + i.quantity : ''}</span><span>${yen(i.price)}</span></div>`).join('')}</div>`;
}

function statusBadge(r) {
  if (analyzing.has(r.id) || r.status === 'analyzing') return '<span class="badge">読み取り中</span>';
  if (r.status === 'duplicate') return '<span class="badge">重複？</span>';
  if (r.status === 'error') return '<span class="badge">要確認</span>';
  if (r.status === 'pending') return '<span class="badge">未読み取り</span>';
  return '';
}

// ---------- 追加 ----------
function renderAdd() {
  const keyMsg = hasApiKey()
    ? '撮影すると自動で明細を読み取ります。'
    : '⚠ APIキーが未設定のため、自動読み取りはできません（画像の保存と手入力はできます）。<a href="#/settings">設定する</a>';
  $view.innerHTML = `
    <section class="card bigadd">
      <div class="ico">🧾</div>
      <p class="muted">${keyMsg}</p>
      <button class="btn block" id="cam">📷 カメラで撮影</button>
      <button class="btn secondary block" id="pick">🖼 写真から選ぶ</button>
      <button class="btn secondary block" id="manual">✏️ 画像なしで手入力</button>
    </section>
    <p class="muted">コツ：レシート全体が入るように、平らな場所で真上から撮ると精度が上がります。長いレシートは画面いっぱいに縦向きで。</p>
  `;
  document.getElementById('cam').onclick = () => document.getElementById('cameraInput').click();
  document.getElementById('pick').onclick = () => document.getElementById('fileInput').click();
  document.getElementById('manual').onclick = async () => {
    const r = baseReceipt();
    r.status = 'done';
    await db.saveReceipt(r);
    location.hash = `#/r/${encodeURIComponent(r.id)}`;
  };
}

function baseReceipt() {
  const now = new Date().toISOString();
  return { id: newId(), date: todayStr(), time: '', store: '', total: 0, tax: 0, paymentMethod: '不明', payment: '', items: [], note: '', status: 'pending', createdAt: now, updatedAt: now };
}

async function onImagePicked(e) {
  const file = e.target.files[0];
  e.target.value = '';
  if (!file) return;
  const imageHash = await hashFile(file);
  if (imageHash) {
    const same = (await db.listReceipts()).find((o) => o.imageHash === imageHash);
    if (same && !confirm(`この写真はすでに登録されています。\n\n${receiptLabel(same)}\n\nもう一度登録しますか？`)) {
      location.hash = `#/r/${encodeURIComponent(same.id)}`;
      return;
    }
  }
  toast('画像を保存しています…');
  const blob = await compressImage(file);
  const r = baseReceipt();
  r.imageHash = imageHash;
  await db.saveReceipt(r, blob); // まず画像を確実に保存
  location.hash = `#/r/${encodeURIComponent(r.id)}`;
  if (hasApiKey()) runAnalysis(r.id);
}
async function hashFile(file) {
  if (!crypto.subtle) return null; // https 以外では使えない
  const buf = await crypto.subtle.digest('SHA-256', await file.arrayBuffer());
  return [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, '0')).join('');
}

function receiptLabel(r) {
  return `${r.date} ${r.time || ''}　${r.store || '（店名なし）'}　${yen(r.total)}`;
}

// 日付と合計が同じで、店名か時刻も同じなら「明らかに同じレシート」とみなす
async function findDuplicate(r) {
  const norm = (t) => String(t || '').normalize('NFKC').replace(/\s/g, '').toLowerCase();
  if (!r.date || !(Number(r.total) > 0)) return null;
  return (await db.listReceipts()).find(
    (o) =>
      o.id !== r.id &&
      o.status !== 'duplicate' &&
      o.date === r.date &&
      Number(o.total) === Number(r.total) &&
      ((norm(o.store) && norm(o.store) === norm(r.store)) || (o.time && o.time === r.time))
  );
}

document.getElementById('cameraInput').addEventListener('change', onImagePicked);
document.getElementById('fileInput').addEventListener('change', onImagePicked);

async function runAnalysis(id) {
  if (analyzing.has(id)) return;
  analyzing.add(id);
  rerenderIfShowing(id);
  try {
    const blob = await db.getImage(id);
    if (!blob) throw new Error('画像が見つかりません。');
    const res = await analyzeReceipt(blob);
    const r = await db.getReceipt(id);
    if (!r) return;
    if (!res.is_receipt) {
      r.status = 'error';
      r.note = 'レシートとして読み取れませんでした。撮り直すか手入力してください。';
    } else {
      Object.assign(r, {
        store: res.store,
        date: /^\d{4}-\d{2}-\d{2}$/.test(res.date) ? res.date : r.date,
        time: res.time,
        total: res.total,
        tax: res.tax,
        paymentMethod: PAYMENT_METHOD_NAMES.includes(res.payment_method) ? res.payment_method : '不明',
        payment: res.payment_detail,
        items: res.items,
        note: res.note,
        status: 'done',
      });
      const dup = r.dupConfirmed ? null : await findDuplicate(r);
      if (dup) {
        r.status = 'duplicate';
        r.duplicateOf = dup.id;
      }
    }
    r.updatedAt = new Date().toISOString();
    await db.saveReceipt(r);
    toast(
      r.status === 'duplicate' ? '⚠ 同じレシートがすでに登録されているようです。確認してください。'
      : r.status === 'done' ? `読み取り完了：${r.store || 'レシート'} ${yen(r.total)}` : r.note,
      r.status === 'duplicate' ? 5000 : 2500
    );
  } catch (err) {
    console.error(err);
    const r = await db.getReceipt(id);
    if (r) {
      r.status = 'error';
      r.note = err.message;
      await db.saveReceipt(r);
    }
    toast(err.message, 4000);
  } finally {
    analyzing.delete(id);
    rerenderIfShowing(id);
  }
}

function rerenderIfShowing(id) {
  const h = location.hash;
  if (h === `#/r/${encodeURIComponent(id)}` || h === '' || h === '#/' || h.startsWith('#/m/')) route();
}

// ---------- レシート詳細・編集 ----------
async function renderEditor(id) {
  const r = await db.getReceipt(id);
  if (!r) {
    $view.innerHTML = '<div class="empty">レシートが見つかりません。</div>';
    return;
  }
  const blob = await db.getImage(id);
  const isBusy = analyzing.has(id);
  const imgUrl = blob ? url(blob) : null;
  const dupOf = r.status === 'duplicate' && r.duplicateOf ? await db.getReceipt(r.duplicateOf) : null;

  $view.innerHTML = `
    <div class="row" style="margin-bottom:8px">
      <a class="iconbtn" href="#/m/${monthOf(r.date) || monthOf(todayStr())}">‹ 戻る</a>
    </div>
    ${imgUrl ? `<section class="card"><img class="preview" id="pv" src="${imgUrl}" alt="レシート画像"><div class="muted" style="text-align:center;margin-top:4px">タップで拡大</div></section>` : ''}
    ${isBusy ? `<section class="card" style="text-align:center"><div class="spinner"></div><div>Claude がレシートを読み取っています…</div><div class="muted">10〜30秒ほどかかります。他の画面に移っても続きます。</div></section>` : `
    ${r.status === 'duplicate' ? `<section class="card dupwarn">
      <h2>⚠ 同じレシートが登録済みかもしれません</h2>
      <p class="muted">日付と金額が同じレシートがあります。確認するまで、このレシートは集計に含めません。</p>
      ${dupOf ? `<a class="receipt" href="#/r/${encodeURIComponent(dupOf.id)}"><div class="info"><div class="store">${esc(dupOf.store || '（店名なし）')}</div><div class="muted">${esc(dupOf.date)} ${esc(dupOf.time || '')}・${(dupOf.items || []).length}品目</div></div><div class="amt">${yen(dupOf.total)}</div></a>` : ''}
      <button class="btn danger block" id="dup-discard">同じレシートなので取り消す（削除）</button>
      <button class="btn secondary block" id="dup-keep">別のレシートなので登録する</button>
    </section>` : ''}
    ${r.note ? `<div class="note">${esc(r.note)}</div>` : ''}
    <section class="card">
      <label class="field"><span>店名</span><input id="f-store" value="${esc(r.store)}"></label>
      <div class="grid2">
        <label class="field"><span>合計（税込）</span><input id="f-total" class="num" inputmode="numeric" value="${fmt(r.total)}"></label>
        <label class="field"><span>うち消費税</span><input id="f-tax" class="num" inputmode="numeric" value="${fmt(r.tax)}"></label>
        <label class="field"><span>日付</span><input id="f-date" type="date" value="${esc(r.date)}"></label>
        <label class="field"><span>時刻</span><input id="f-time" type="time" value="${esc(r.time)}"></label>
      </div>
      <label class="field"><span>支払方法</span><select id="f-method">${PAYMENT_METHODS.map((p) => `<option value="${p.name}" ${p.name === methodOf(r) ? 'selected' : ''}>${p.icon} ${p.name}</option>`).join('')}</select></label>
      <label class="field"><span>支払の詳細（カード名・サービス名など）</span><input id="f-payment" value="${esc(r.payment)}" placeholder="例: VISA ****1234、チャージ払い、Suica"></label>
    </section>
    <section class="card">
      <div class="row"><h2 style="margin:0">明細</h2><span class="spacer"></span><button class="btn secondary" id="additem">＋ 行を追加</button></div>
      <div id="items"></div>
      <div class="sumcheck" id="sumcheck"></div>
    </section>
    <button class="btn block" id="save">保存する</button>
    ${blob && hasApiKey() ? '<button class="btn secondary block" id="reanalyze">もう一度読み取る</button>' : ''}
    <button class="btn danger block" id="delete">このレシートを削除</button>
    `}
  `;

  if (imgUrl) document.getElementById('pv').onclick = () => showLightbox(imgUrl);
  if (isBusy) return;

  const items = (r.items || []).map((i) => ({ ...i }));
  const $items = document.getElementById('items');
  const catOptions = (sel) => CATEGORY_NAMES.map((c) => `<option ${c === sel ? 'selected' : ''}>${c}</option>`).join('');

  function drawItems() {
    $items.innerHTML = items.length
      ? items.map((i, idx) => `
        <div class="item" data-idx="${idx}">
          <div class="l1"><input data-k="name" value="${esc(i.name)}" placeholder="品名"><button class="del" data-del="${idx}" aria-label="削除">✕</button></div>
          <div class="l2">
            <input data-k="quantity" type="number" inputmode="numeric" value="${Number(i.quantity) || 1}" aria-label="数量">
            <select data-k="category" style="border-left:4px solid ${categoryColor(i.category)}">${catOptions(i.category)}</select>
            <input data-k="price" class="price num" inputmode="numeric" value="${fmt(i.price)}" aria-label="金額">
          </div>
        </div>`).join('')
      : '<div class="empty">明細はありません</div>';
    updateSum();
  }

  function updateSum() {
    const sum = items.reduce((s, i) => s + (Number(i.price) || 0), 0);
    const total = num(document.getElementById('f-total').value);
    const tax = num(document.getElementById('f-tax').value);
    const el = document.getElementById('sumcheck');
    if (!items.length) { el.textContent = ''; return; }
    const diff = total - sum;
    let msg = `明細の合計 ${yen(sum)}`;
    let ok = diff === 0;
    if (diff !== 0) {
      msg += `（支払額との差 ${diff > 0 ? '+' : ''}${diff.toLocaleString()}円`;
      if (tax && Math.abs(diff - tax) <= 2) { msg += '＝外税分'; ok = true; }
      msg += '）';
    }
    el.textContent = msg + (ok ? ' ✓' : ' ⚠ 金額を確認してください');
    el.classList.toggle('ng', !ok);
  }

  $items.addEventListener('input', (e) => {
    const row = e.target.closest('.item');
    if (!row) return;
    const i = items[Number(row.dataset.idx)];
    const k = e.target.dataset.k;
    i[k] = k === 'price' ? num(e.target.value) : k === 'quantity' ? Number(e.target.value) || 0 : e.target.value;
    if (k === 'category') e.target.style.borderLeftColor = categoryColor(i.category);
    updateSum();
  });
  $items.addEventListener('click', (e) => {
    const d = e.target.dataset.del;
    if (d !== undefined) { items.splice(Number(d), 1); drawItems(); }
  });
  document.getElementById('f-total').addEventListener('input', updateSum);
  document.getElementById('f-tax').addEventListener('input', updateSum);
  document.getElementById('additem').onclick = () => { items.push({ name: '', quantity: 1, price: 0, category: '食料品' }); drawItems(); };

  document.getElementById('save').onclick = async () => {
    Object.assign(r, {
      store: document.getElementById('f-store').value.trim(),
      total: num(document.getElementById('f-total').value),
      date: document.getElementById('f-date').value || todayStr(),
      time: document.getElementById('f-time').value,
      paymentMethod: document.getElementById('f-method').value,
      payment: document.getElementById('f-payment').value.trim(),
      tax: num(document.getElementById('f-tax').value),
      items: items.filter((i) => i.name || i.price),
      status: 'done',
      dupConfirmed: r.dupConfirmed || r.status === 'duplicate',
      note: '',
      updatedAt: new Date().toISOString(),
    });
    await db.saveReceipt(r);
    toast('保存しました');
    location.hash = `#/m/${monthOf(r.date)}`;
  };
  document.getElementById('reanalyze')?.addEventListener('click', () => runAnalysis(id));
  document.getElementById('dup-keep')?.addEventListener('click', async () => {
    Object.assign(r, { status: 'done', dupConfirmed: true, updatedAt: new Date().toISOString() });
    delete r.duplicateOf;
    await db.saveReceipt(r);
    toast('別のレシートとして登録しました');
    route();
  });
  document.getElementById('dup-discard')?.addEventListener('click', async () => {
    await db.deleteReceipt(id);
    toast('取り消しました');
    location.hash = dupOf ? `#/r/${encodeURIComponent(dupOf.id)}` : `#/m/${monthOf(r.date)}`;
  });
  document.getElementById('delete').onclick = async () => {
    if (!confirm('このレシートと画像を削除します。元に戻せません。よろしいですか？')) return;
    await db.deleteReceipt(id);
    toast('削除しました');
    location.hash = `#/m/${monthOf(r.date)}`;
  };

  drawItems();
}

// ---------- 設定 ----------
async function renderSettings() {
  const key = localStorage.getItem('anthropic_api_key') || '';
  let usage = '';
  if (navigator.storage?.estimate) {
    const est = await navigator.storage.estimate();
    usage = `使用中 ${(est.usage / 1024 / 1024).toFixed(1)} MB`;
  }
  const count = (await db.listReceipts()).length;

  $view.innerHTML = `
    <section class="card">
      <h2>Claude API キー</h2>
      <p class="muted">レシートの自動読み取りに使います。キーはこの端末のブラウザ内にだけ保存されます。<br>
      取得：<a href="https://console.anthropic.com/settings/keys" target="_blank" rel="noopener">Claude Console</a> → API Keys。1枚あたり数円程度の料金がかかります。</p>
      <label class="field"><span>APIキー</span><input id="apikey" type="password" autocomplete="off" placeholder="sk-ant-..." value="${esc(key)}"></label>
      <div class="row"><button class="btn" id="savekey">保存</button>${key ? '<button class="btn secondary" id="delkey">削除</button>' : ''}</div>
    </section>
    <section class="card">
      <h2>データ</h2>
      <p class="muted">レシート ${count} 枚・${usage}<br>データはこの端末の中だけにあります。機種変更やブラウザのデータ削除に備えて、ときどきバックアップしてください。</p>
      <button class="btn secondary block" id="backup">💾 バックアップを書き出す（画像込み）</button>
      <button class="btn secondary block" id="restore">📂 バックアップから復元</button>
      <button class="btn secondary block" id="csv">📄 明細をCSVで書き出す</button>
      <button class="btn danger block" id="wipe">すべてのデータを削除</button>
    </section>
  `;

  document.getElementById('savekey').onclick = () => {
    const v = document.getElementById('apikey').value.trim();
    if (v) localStorage.setItem('anthropic_api_key', v);
    else localStorage.removeItem('anthropic_api_key');
    toast('保存しました');
    renderSettings();
  };
  document.getElementById('delkey')?.addEventListener('click', () => {
    localStorage.removeItem('anthropic_api_key');
    toast('キーを削除しました');
    renderSettings();
  });
  document.getElementById('backup').onclick = exportBackup;
  document.getElementById('restore').onclick = () => document.getElementById('importInput').click();
  document.getElementById('csv').onclick = exportCsv;
  document.getElementById('wipe').onclick = async () => {
    if (!confirm(`レシート${count}枚と画像をすべて削除します。元に戻せません。よろしいですか？`)) return;
    await db.clearAll();
    toast('すべて削除しました');
    renderSettings();
  };
}

function download(filename, blob) {
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = filename;
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 5000);
}

const blobToDataUrl = (blob) => new Promise((res, rej) => { const r = new FileReader(); r.onload = () => res(r.result); r.onerror = () => rej(r.error); r.readAsDataURL(blob); });

async function exportBackup() {
  toast('書き出し中…');
  const receipts = await db.listReceipts();
  const out = [];
  for (const r of receipts) {
    const blob = await db.getImage(r.id);
    out.push({ ...r, image: blob ? await blobToDataUrl(blob) : null });
  }
  const json = JSON.stringify({ app: 'receipt-app', version: 1, exportedAt: new Date().toISOString(), receipts: out });
  download(`receipts-backup-${todayStr()}.json`, new Blob([json], { type: 'application/json' }));
}

document.getElementById('importInput').addEventListener('change', async (e) => {
  const file = e.target.files[0];
  e.target.value = '';
  if (!file) return;
  try {
    const data = JSON.parse(await file.text());
    if (data.app !== 'receipt-app' || !Array.isArray(data.receipts)) throw new Error('形式が違います');
    for (const { image, ...r } of data.receipts) {
      const blob = image ? await (await fetch(image)).blob() : null;
      await db.saveReceipt(r, blob);
    }
    toast(`${data.receipts.length}枚を復元しました`);
    route();
  } catch (err) {
    toast('復元できませんでした：' + err.message, 4000);
  }
});

async function exportCsv() {
  const receipts = (await db.listReceipts()).sort((a, b) => a.date.localeCompare(b.date));
  const q = (v) => `"${String(v ?? '').replace(/"/g, '""')}"`;
  const lines = [['日付', '店名', '品名', '数量', '金額', '分類', 'レシート合計', '支払方法', '支払詳細'].map(q).join(',')];
  for (const r of receipts) {
    if (!r.items?.length) lines.push([r.date, r.store, '', '', '', '', r.total, methodOf(r), r.payment].map(q).join(','));
    for (const i of r.items || []) lines.push([r.date, r.store, i.name, i.quantity, i.price, i.category, r.total, methodOf(r), r.payment].map(q).join(','));
  }
  // Excel で文字化けしないよう BOM を付ける
  download(`receipts-${todayStr()}.csv`, new Blob(['﻿' + lines.join('\r\n')], { type: 'text/csv' }));
}

$view.addEventListener('focusin', (e) => {
  if (e.target.classList?.contains('num')) e.target.value = e.target.value.replace(/,/g, '');
});
$view.addEventListener('focusout', (e) => {
  if (e.target.classList?.contains('num') && e.target.value.trim() !== '') e.target.value = fmt(num(e.target.value));
});

// ---------- 起動 ----------
// 「お酒」分類の追加前に「飲料・お菓子」で登録したお酒を、品名から一度だけ振り分ける
async function migrateAlcohol() {
  if (localStorage.getItem('migrated_alcohol')) return;
  let moved = 0;
  for (const r of await db.listReceipts()) {
    let changed = false;
    for (const i of r.items || []) {
      if (i.category === '飲料・お菓子' && looksLikeAlcohol(i.name)) { i.category = 'お酒'; changed = true; moved++; }
    }
    if (changed) await db.saveReceipt(r);
  }
  localStorage.setItem('migrated_alcohol', '1');
  if (moved) toast(`登録済みの ${moved} 品目を「お酒」に振り分けました`, 4000);
}

navigator.storage?.persist?.(); // ブラウザに勝手に消されないよう要求
if ('serviceWorker' in navigator && window.isSecureContext) navigator.serviceWorker.register('sw.js').catch(() => {});
migrateAlcohol().catch(console.error).finally(route);
