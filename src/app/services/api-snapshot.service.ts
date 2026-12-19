import {Injectable} from '@angular/core';
import {AngularFireAuth} from '@angular/fire/compat/auth';
import {AngularFirestore} from '@angular/fire/compat/firestore';
import firebase from 'firebase/compat/app';
import {take} from 'rxjs/operators';

/** The datasets the syncApiSnapshot function copies each day. */
export type SnapshotDataset =
    'backblasts'|'doubleDowns'|'pax'|'paxTree'|'workouts';

export interface Snapshot {
  data: any;
  syncedAt: Date;
}

interface SnapshotMeta {
  syncedAt: firebase.firestore.Timestamp;
  chunks: number;
}

declare const DecompressionStream: any;

const COLLECTION = 'apiSnapshots';

/**
 * Reads the daily copy of the stats server's data from Firestore, for when
 * the server itself is down. Each dataset is one gzipped JSON file split
 * over a few docs.
 */
@Injectable({providedIn: 'root'})
export class ApiSnapshotService {
  private readonly loads = new Map<string, Promise<Snapshot>>();

  constructor(
      private readonly firestore: AngularFirestore,
      private readonly auth: AngularFireAuth,
  ) {}

  load(dataset: SnapshotDataset): Promise<Snapshot> {
    let load = this.loads.get(dataset);
    if (!load) {
      load = this.read(dataset);
      load.catch(() => this.loads.delete(dataset));
      this.loads.set(dataset, load);
    }
    return load;
  }

  private async read(dataset: SnapshotDataset): Promise<Snapshot> {
    if (dataset === 'pax') {
      // the copy with emails is what ties a signed-in account to its PAX
      const user = await this.auth.authState.pipe(take(1)).toPromise();
      if (user?.emailVerified) {
        try {
          return await this.readDoc('paxRoster');
        } catch {
        }
      }
    }
    return this.readDoc(dataset);
  }

  private async readDoc(id: string): Promise<Snapshot> {
    const ref = this.firestore.collection(COLLECTION).doc<SnapshotMeta>(id).ref;
    const meta = (await ref.get()).data();
    if (!meta) throw new Error(`No saved copy of ${id}`);

    const parts = await Promise.all(
        Array.from({length: meta.chunks}, (_, i) => {
          return ref.collection('chunks').doc(String(i)).get();
        }));
    const blobs = parts.map(part => {
      const bytes = part.data()?.['data'] as firebase.firestore.Blob;
      if (!bytes) throw new Error(`Saved copy of ${id} is incomplete`);
      return bytes.toUint8Array();
    });

    const stream = new Blob(blobs).stream().pipeThrough(
        new DecompressionStream('gzip'));
    const text = await new Response(stream).text();
    return {data: JSON.parse(text), syncedAt: meta.syncedAt.toDate()};
  }
}
