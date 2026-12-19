// レシートを Supabase（クラウド）に保存し、夫婦で共有する。
// 画像は一度ダウンロードしたら端末内（IndexedDB）にも置いて、通信を減らす。
import { supabase } from './supabase.js';

const BUCKET = 'receipts';
let householdId = null;
let myUserId = null;
let cache = null; // Map<id, receipt>
let settings = {}; // 家計簿の共有設定（覚えた分類など）
let channel = null;

// 共有設定は receipts テーブルの特別な1行に置く（テーブルを増やさずに済むように）。
// レシートの一覧には出さない。
const settingsId = () => `settings:${householdId}`;
const isSettingsId = (id) => String(id).startsWith('settings:');
const listeners = new Set();

const clone = (r) => structuredClone(r);

function fromRow(row) {
  return { ...row.data, id: row.id, createdBy: row.created_by };
}

function toRow(r) {
  const { id, createdBy, ...data } = r;
  return { id, household_id: householdId, date: r.date || null, data };
}

export function init(hid, userId) {
  householdId = hid;
  myUserId = userId;
  cache = null;
  subscribe();
}

export function reset() {
  householdId = null;
  cache = null;
  settings = {};
  if (channel) supabase.removeChannel(channel);
  channel = null;
}

// 相手の追加・変更・削除を受け取る
function subscribe() {
  if (channel) supabase.removeChannel(channel);
  channel = supabase
    .channel('receipts-' + householdId)
    .on('postgres_changes', { event: '*', schema: 'public', table: 'receipts' }, (p) => {
      if (!cache) return;
      const id = p.eventType === 'DELETE' ? p.old.id : p.new.id;
      if (isSettingsId(id)) {
        if (p.eventType === 'DELETE') settings = {};
        else if (p.new.household_id === householdId) settings = p.new.data || {};
      } else if (p.eventType === 'DELETE') cache.delete(id);
      else if (p.new.household_id === householdId) cache.set(id, fromRow(p.new));
      listeners.forEach((fn) => fn(p));
    })
    .subscribe();
}

export function onChange(fn) {
  listeners.add(fn);
}

async function load() {
  const { data, error } = await supabase.from('receipts').select('id, created_by, data').eq('household_id', householdId);
  if (error) throw new Error('データを読み込めませんでした：' + error.message);
  settings = data.find((row) => row.id === settingsId())?.data || {};
  cache = new Map(data.filter((row) => !isSettingsId(row.id)).map((row) => [row.id, fromRow(row)]));
}

// ---------- 共有設定 ----------
export async function getSettings() {
  if (!cache) await load();
  return clone(settings);
}

// 相手の変更を消さないよう、最新を読み直してから書き換える
export async function updateSettings(fn) {
  const { data, error: e1 } = await supabase.from('receipts').select('data').eq('id', settingsId()).maybeSingle();
  if (e1) throw new Error('設定を読み込めませんでした：' + e1.message);
  const next = fn(clone(data?.data || {})) || {};
  const { error } = await supabase.from('receipts').upsert({ id: settingsId(), household_id: householdId, date: null, data: next });
  if (error) throw new Error('設定を保存できませんでした：' + error.message);
  settings = next;
  return clone(next);
}

export async function refresh() {
  await load();
}

export async function listReceipts() {
  if (!cache) await load();
  return [...cache.values()].map(clone);
}

export async function getReceipt(id) {
  if (!cache) await load();
  const r = cache.get(id);
  return r ? clone(r) : undefined;
}

export async function saveReceipt(receipt, imageBlob) {
  const r = clone(receipt);
  if (imageBlob) {
    const path = `${householdId}/${r.id}.jpg`;
    const { error } = await supabase.storage.from(BUCKET).upload(path, imageBlob, { upsert: true, contentType: imageBlob.type || 'image/jpeg' });
    if (error) throw new Error('画像を保存できませんでした：' + error.message);
    r.imagePath = path;
    receipt.imagePath = path;
    await imageCache.put(r.id, imageBlob);
  }
  const { error } = await supabase.from('receipts').upsert(toRow(r));
  if (error) throw new Error('保存できませんでした：' + error.message);
  if (!r.createdBy) r.createdBy = myUserId;
  cache?.set(r.id, r);
}

export async function getImage(id) {
  const cached = await imageCache.get(id);
  if (cached) return cached;
  const r = cache?.get(id);
  if (!r?.imagePath) return null;
  const { data, error } = await supabase.storage.from(BUCKET).download(r.imagePath);
  if (error || !data) return null;
  await imageCache.put(id, data);
  return data;
}

export async function deleteReceipt(id) {
  const r = cache?.get(id) || (await getReceipt(id));
  if (r?.imagePath) await supabase.storage.from(BUCKET).remove([r.imagePath]);
  const { error } = await supabase.from('receipts').delete().eq('id', id);
  if (error) throw new Error('削除できませんでした：' + error.message);
  cache?.delete(id);
  await imageCache.delete(id);
}

export async function clearAll() {
  const all = await listReceipts();
  const paths = all.map((r) => r.imagePath).filter(Boolean);
  for (let i = 0; i < paths.length; i += 100) await supabase.storage.from(BUCKET).remove(paths.slice(i, i + 100));
  const { error } = await supabase.from('receipts').delete().eq('household_id', householdId);
  if (error) throw new Error('削除できませんでした：' + error.message);
  cache = new Map();
  settings = {};
  await imageCache.clear();
}

// ---------- 画像の端末内キャッシュ ----------
const imageCache = (() => {
  let dbp;
  const open = () =>
    (dbp ??= new Promise((resolve, reject) => {
      const req = indexedDB.open('receipt-image-cache', 1);
      req.onupgradeneeded = () => req.result.createObjectStore('images');
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => reject(req.error);
    }));
  const run = async (mode, fn) => {
    const db = await open();
    return new Promise((resolve, reject) => {
      const tx = db.transaction('images', mode);
      const req = fn(tx.objectStore('images'));
      tx.oncomplete = () => resolve(req?.result);
      tx.onerror = () => reject(tx.error);
    });
  };
  return {
    get: (id) => run('readonly', (s) => s.get(id)).catch(() => null),
    put: (id, blob) => run('readwrite', (s) => s.put(blob, id)).catch(() => {}),
    delete: (id) => run('readwrite', (s) => s.delete(id)).catch(() => {}),
    clear: () => run('readwrite', (s) => s.clear()).catch(() => {}),
  };
})();
