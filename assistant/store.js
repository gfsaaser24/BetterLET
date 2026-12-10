// Local chat store. IndexedDB, no dependency. One record per chat.
const DB_NAME = 'betterlet-assistant';
const DB_VERSION = 1;

let opening = null;

const open = () => {
  if (!opening) {
    opening = new Promise((resolve, reject) => {
      const request = indexedDB.open(DB_NAME, DB_VERSION);
      request.onupgradeneeded = () => {
        const db = request.result;
        if (!db.objectStoreNames.contains('chats')) {
          const store = db.createObjectStore('chats', { keyPath: 'id' });
          store.createIndex('updatedAt', 'updatedAt');
        }
      };
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => reject(request.error);
    });
  }
  return opening;
};

const run = async (mode, action) => {
  const db = await open();
  return new Promise((resolve, reject) => {
    const transaction = db.transaction('chats', mode);
    const store = transaction.objectStore('chats');
    const request = action(store);
    transaction.oncomplete = () => resolve(request ? request.result : undefined);
    transaction.onerror = () => reject(transaction.error);
    transaction.onabort = () => reject(transaction.error);
  });
};

export const saveChat = (chat) => run('readwrite', (store) => store.put(chat));

export const getChat = (id) => run('readonly', (store) => store.get(id));

export const deleteChat = (id) => run('readwrite', (store) => store.delete(id));

export const clearChats = () => run('readwrite', (store) => store.clear());

export const latestChat = async () => {
  const db = await open();
  return new Promise((resolve, reject) => {
    const transaction = db.transaction('chats', 'readonly');
    const index = transaction.objectStore('chats').index('updatedAt');
    const request = index.openCursor(null, 'prev');
    request.onsuccess = () => resolve(request.result ? request.result.value : null);
    request.onerror = () => reject(request.error);
  });
};

export const allChats = async () => {
  const db = await open();
  return new Promise((resolve, reject) => {
    const transaction = db.transaction('chats', 'readonly');
    const request = transaction.objectStore('chats').getAll();
    request.onsuccess = () => resolve((request.result || []).sort((a, b) => b.updatedAt - a.updatedAt));
    request.onerror = () => reject(request.error);
  });
};
