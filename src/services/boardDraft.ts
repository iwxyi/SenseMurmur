import { storageKey } from '../constants/brand';
import { surface, type BoardView, type Scene } from './replyBoard';

type Draft = { scene: Scene; view: BoardView };
type RecordData = { scene: Omit<Scene, 'image'>; view: BoardView; hasImage: boolean };

// Store the current scene only. Bitmap pixels live separately so a stroke
// doesn't require cloning or encoding the underlying photo again.
export function boardDraft(owner: string, chat: string) {
  const key = [owner, chat];
  let previous: HTMLCanvasElement | undefined;
  let loaded = false;
  const connection = new Promise<IDBDatabase>((resolve, reject) => {
    const open = indexedDB.open(storageKey('board-drafts'), 1);
    open.onupgradeneeded = () => {
      open.result.createObjectStore('scenes');
      open.result.createObjectStore('images');
    };
    open.onsuccess = () => resolve(open.result);
    open.onerror = () => reject(open.error);
  });
  async function transact(write: boolean, run: (scenes: IDBObjectStore, images: IDBObjectStore) => void) {
    const db = await connection;
    return new Promise<void>((resolve, reject) => {
      const tx = db.transaction(['scenes', 'images'], write ? 'readwrite' : 'readonly');
      tx.oncomplete = () => resolve();
      tx.onabort = () => reject(tx.error);
      try { run(tx.objectStore('scenes'), tx.objectStore('images')); }
      catch (error) { tx.abort(); reject(error); }
    });
  }
  let pending = Promise.resolve();
  async function write(draft?: Draft) {
    await transact(true, (scenes, images) => {
      if (!draft) {
        scenes.delete(key);
        images.delete(key);
        return;
      }
      const { image, ...scene } = draft.scene;
      if (!loaded || image !== previous) {
        if (image) {
          const ctx = image.getContext('2d');
          if (!ctx) throw new Error('无法保存白板底图');
          images.put(ctx.getImageData(0, 0, image.width, image.height), key);
        } else images.delete(key);
      }
      scenes.put({ scene, view: draft.view, hasImage: !!image } satisfies RecordData, key);
    });
    previous = draft?.scene.image;
    loaded = !!draft;
  }
  return {
    async read(): Promise<Draft | undefined> {
      let record: IDBRequest<RecordData | undefined>;
      let image: IDBRequest<ImageData>;
      await transact(false, (scenes, images) => {
        record = scenes.get(key);
        image = images.get(key);
      });
      const data = record!.result;
      if (!data) return;
      if (data.hasImage) {
        const pixels = image!.result;
        const ctx = surface(pixels.width, pixels.height);
        ctx.putImageData(pixels, 0, 0);
        previous = ctx.canvas;
      }
      loaded = true;
      return { scene: { ...data.scene, image: previous }, view: data.view };
    },
    write(draft?: Draft) {
      // A quick undo can replace an image before the previous transaction has
      // finished. Keep the cached image in commit order, including deletion.
      const result = pending.then(() => write(draft));
      pending = result.catch(() => { loaded = false; });
      return result;
    },
    close() {
      void pending.then(() => connection).then(db => db.close(), () => console.warn('[board] 草稿存储未连接'));
    },
  };
}
