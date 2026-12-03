import { Injectable } from '@angular/core';
import { DBSchema, IDBPDatabase, openDB } from 'idb';
import { SQUAWK_CONFIG } from '../config';
import { ChatMessage, FileMeta } from './message';

interface CachedFile extends FileMeta {
  blob: Blob;
  lastAccess: number;
}

interface SquawkDb extends DBSchema {
  history: { key: string; value: { roomId: string; messages: ChatMessage[] } };
  files: { key: string; value: CachedFile; indexes: { lastAccess: number } };
}

/** Local persistence: each room's recent history and a size-capped LRU file cache. */
@Injectable({ providedIn: 'root' })
export class LocalStore {
  private db: Promise<IDBPDatabase<SquawkDb>> | null = null;

  private open(): Promise<IDBPDatabase<SquawkDb>> {
    this.db ??= openDB<SquawkDb>('squawk', 1, {
      upgrade(db) {
        db.createObjectStore('history', { keyPath: 'roomId' });
        db.createObjectStore('files', { keyPath: 'fileId' }).createIndex('lastAccess', 'lastAccess');
      },
    });
    return this.db;
  }

  async getHistory(roomId: string): Promise<ChatMessage[]> {
    return (await (await this.open()).get('history', roomId))?.messages ?? [];
  }

  async putHistory(roomId: string, messages: ChatMessage[]): Promise<void> {
    await (await this.open()).put('history', { roomId, messages });
  }

  async hasFile(fileId: string): Promise<boolean> {
    return (await (await this.open()).getKey('files', fileId)) !== undefined;
  }

  async deleteFile(fileId: string): Promise<void> {
    await (await this.open()).delete('files', fileId);
  }

  async getFile(fileId: string): Promise<Blob | null> {
    const db = await this.open();
    const f = await db.get('files', fileId);
    if (!f) return null;
    await db.put('files', { ...f, lastAccess: Date.now() });
    return f.blob;
  }

  async putFile(meta: FileMeta, blob: Blob): Promise<void> {
    const db = await this.open();
    await db.put('files', { ...meta, blob, lastAccess: Date.now() });
    await this.evict(SQUAWK_CONFIG.fileCacheLimitMb * 1024 * 1024, meta.fileId);
  }

  /** Drops least-recently-used files until the cache fits, never evicting `keep`. */
  private async evict(limitBytes: number, keep: string): Promise<void> {
    const db = await this.open();
    const tx = db.transaction('files', 'readwrite');
    let total = 0;
    for (const f of await tx.store.getAll()) total += f.size;
    let cursor = await tx.store.index('lastAccess').openCursor();
    while (cursor && total > limitBytes) {
      if (cursor.value.fileId !== keep) {
        total -= cursor.value.size;
        await cursor.delete();
      }
      cursor = await cursor.continue();
    }
    await tx.done;
  }
}
