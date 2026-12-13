// IndexedDB でレシートと画像をスマホ内に保存する
const DB_NAME = 'receipt-app';
const DB_VERSION = 1;

let dbPromise;

function openDB() {
  if (!dbPromise) {
    dbPromise = new Promise((resolve, reject) => {
      const req = indexedDB.open(DB_NAME, DB_VERSION);
      req.onupgradeneeded = () => {
        const db = req.result;
        const receipts = db.createObjectStore('receipts', { keyPath: 'id' });
        receipts.createIndex('date', 'date');
        db.createObjectStore('images'); // key = receipt id, value = Blob
      };
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => reject(req.error);
    });
  }
  return dbPromise;
}

function run(storeNames, mode, fn) {
  return openDB().then(
    (db) =>
      new Promise((resolve, reject) => {
        const tx = db.transaction(storeNames, mode);
        let result;
        Promise.resolve(fn(tx)).then((r) => (result = r));
        tx.oncomplete = () => resolve(result);
        tx.onerror = () => reject(tx.error);
        tx.onabort = () => reject(tx.error);
      })
  );
}

function req2p(req) {
  return new Promise((resolve, reject) => {
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

export function saveReceipt(receipt, imageBlob) {
  return run(['receipts', 'images'], 'readwrite', (tx) => {
    tx.objectStore('receipts').put(receipt);
    if (imageBlob) tx.objectStore('images').put(imageBlob, receipt.id);
  });
}

export function getReceipt(id) {
  return run(['receipts'], 'readonly', (tx) => req2p(tx.objectStore('receipts').get(id)));
}

export function getImage(id) {
  return run(['images'], 'readonly', (tx) => req2p(tx.objectStore('images').get(id)));
}

export function listReceipts() {
  return run(['receipts'], 'readonly', (tx) => req2p(tx.objectStore('receipts').getAll()));
}

export function deleteReceipt(id) {
  return run(['receipts', 'images'], 'readwrite', (tx) => {
    tx.objectStore('receipts').delete(id);
    tx.objectStore('images').delete(id);
  });
}

export function clearAll() {
  return run(['receipts', 'images'], 'readwrite', (tx) => {
    tx.objectStore('receipts').clear();
    tx.objectStore('images').clear();
  });
}
