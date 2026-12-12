const DATABASE = 'champions-ally-team';
const STORE = 'teams';
const CURRENT_TEAM = 'current';

interface TeamRecord {
  value: string;
  revision: number;
}

interface DatabaseConnection {
  db: IDBDatabase;
  generation: number;
}

let connection: Promise<DatabaseConnection | null> | undefined;
let generation = 0;

function openDatabase(): Promise<DatabaseConnection | null> {
  if (connection) return connection;

  const opening = new Promise<DatabaseConnection | null>((resolve, reject) => {
    const openFailed = (error: unknown) => {
      // Keep edits queued if the database was previously available. A write to
      // localStorage alone could be lost when the database comes back.
      if (generation > 0) reject(error);
      else resolve(null);
    };
    if (typeof indexedDB === 'undefined') {
      openFailed(new Error('IndexedDB is unavailable'));
      return;
    }
    let request: IDBOpenDBRequest;
    try {
      request = indexedDB.open(DATABASE, 1);
    } catch (error) {
      openFailed(error);
      return;
    }
    request.onupgradeneeded = () => { request.result.createObjectStore(STORE); };
    request.onerror = () => openFailed(request.error ?? new Error('Could not open the ally team database'));
    request.onsuccess = () => {
      const db = request.result;
      db.onclose = forgetConnection;
      db.onversionchange = () => {
        db.close();
        forgetConnection();
      };
      resolve({ db, generation: ++generation });
    };
  });
  function forgetConnection() {
    if (connection === opening) connection = undefined;
  }
  connection = opening;
  void opening.catch(forgetConnection);
  return opening;
}

// An update reads and replaces the current team within one read-write transaction.
// Track which connection read the record so that revisions from before a reset
// cannot override results from the reopened database.
export async function accessAllyTeamRecord(
  update?: (current: TeamRecord | null, generation: number) => string,
): Promise<{ record: TeamRecord | null; generation: number } | undefined> {
  const opened = await openDatabase();
  if (!opened) return undefined;
  const { db, generation } = opened;
  return new Promise((resolve, reject) => {
    const transaction = db.transaction(STORE, update ? 'readwrite' : 'readonly');
    const store = transaction.objectStore(STORE);
    const request = store.get(CURRENT_TEAM);
    let current: TeamRecord | null = null;
    transaction.oncomplete = () => resolve({ record: current, generation });
    transaction.onabort = () => reject(transaction.error ?? new Error('Could not save the ally team'));
    request.onsuccess = () => {
      current = request.result ?? null;
      if (!update) return;
      try {
        const value = update(current, generation);
        if (value === current?.value) return;
        current = { value, revision: (current?.revision ?? 0) + 1 };
        store.put(current, CURRENT_TEAM);
      } catch (error) {
        transaction.abort();
        reject(error);
      }
    };
  });
}
