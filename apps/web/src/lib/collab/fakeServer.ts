import { TransportError, type Change, type ChangeLog, type CommitResult, type Stored, type Transport } from './syncEngine';
import { applyPatch, type Patch } from './patch';

/** An in-memory server for tests, with the same rules as the functions in supabase/migrations. */
export class FakeServer<D> {
  revision = 0;
  log: Change[] = [];
  snapshot: { document: D; revision: number };
  readonly listeners = new Set<(change: Change) => void>();

  constructor(document: D) {
    this.snapshot = { document: wire(document), revision: 0 };
  }

  get document(): D {
    return this.log.filter((c) => c.revision > this.snapshot.revision).reduce((d, c) => applyPatch(d, c.patch!), this.snapshot.document);
  }

  since(revision: number): ChangeLog {
    const changes = this.log.filter((c) => c.revision > revision);
    return wire({ revision: this.revision, changes, complete: changes.length === this.revision - revision });
  }

  commit(base: number, id: string, patch: Patch): CommitResult {
    const done = this.log.find((c) => c.change_id === id);
    if (done) return { status: 'ok', revision: done.revision };
    if (base !== this.revision) return { status: 'stale', ...this.since(base) };
    const change = wire({ revision: ++this.revision, change_id: id, patch });
    this.log.push(change);
    this.listeners.forEach((listen) => listen(change));
    return { status: 'ok', revision: this.revision };
  }

  open(): Stored<D> {
    return wire({ ...this.snapshot, log: this.since(this.snapshot.revision) });
  }

  /** A client's connection. `wait` is called around every request, and may throw to break it. */
  connect(wait: (when: 'before' | 'after') => Promise<void> = async () => {}): Transport<D> {
    const request = async <T>(answer: () => T): Promise<T> => {
      await wait('before');
      const result = answer();
      await wait('after');
      return result;
    };
    return {
      open: () => request(() => this.open()),
      changesSince: (revision) => request(() => this.since(revision)),
      commit: (base, id, patch) => request(() => this.commit(base, id, wire(patch))),
      saveSnapshot: (revision, document) =>
        request(() => {
          if (revision <= this.snapshot.revision || revision > this.revision) return;
          this.snapshot = wire({ document, revision });
          this.log = this.log.filter((c) => c.revision > revision - 5);
        }),
    };
  }
}

/** What JSON does to a value on its way through the network. */
const wire = <T>(value: T): T => JSON.parse(JSON.stringify(value));

export const offline = () => new TransportError('network', 'offline');
