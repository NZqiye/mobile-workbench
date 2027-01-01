// Store receipt blobs separately from the device's account-scoped ledger.
export function ledgerPhoto(accountKey, id, blob) {
  return new Promise((resolve, reject) => {
    const open = indexedDB.open("qiye-ledger-photos", 1);
    open.onupgradeneeded = () => open.result.createObjectStore("photos");
    open.onerror = () => reject(open.error);
    open.onsuccess = () => {
      const db = open.result;
      const tx = db.transaction("photos", blob === undefined ? "readonly" : "readwrite");
      const photos = tx.objectStore("photos");
      const key = [accountKey, id];
      const request = blob === undefined ? photos.get(key) : blob === null ? photos.delete(key) : photos.put(blob, key);
      tx.oncomplete = () => resolve(request.result);
      tx.onabort = () => reject(tx.error);
      db.close();
    };
  });
}
