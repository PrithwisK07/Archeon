import { applyPatch, diff, sameJson, type Patch } from './patch';

export interface Change {
  revision: number;
  change_id: string;
  /** Null when the edit was too large for a live message and has to be fetched. */
  patch: Patch | null;
}

export interface ChangeLog {
  revision: number;
  /** False when some of the edits are no longer stored one by one. */
  complete: boolean;
  changes: Change[];
}

export type CommitResult = { status: 'ok'; revision: number } | ({ status: 'stale' } & ChangeLog);

export interface Stored<D> {
  document: D;
  revision: number;
  log: ChangeLog;
}

export type TransportErrorKind =
  /** Worth trying again: no connection, a timeout, a busy server. */
  | 'network'
  /** The caller may not do this, or not any more. */
  | 'denied'
  /** The server will never accept this edit. */
  | 'refused';

export class TransportError extends Error {
  constructor(
    readonly kind: TransportErrorKind,
    message: string
  ) {
    super(message);
  }
}

export interface Transport<D> {
  open(): Promise<Stored<D>>;
  commit(base: number, changeId: string, patch: Patch): Promise<CommitResult>;
  changesSince(revision: number): Promise<ChangeLog>;
  saveSnapshot(revision: number, document: D): Promise<unknown>;
}

export type SyncStatus = 'synced' | 'syncing' | 'error';

/** Computes the next document, or throws to refuse. It may run again on a newer document. */
export type Edit<D> = (document: D) => D;

export interface EngineOptions<D> {
  transport: Transport<D>;
  onDocument: (document: D) => void;
  onStatus: (status: SyncStatus) => void;
  /** An edit of this user could not be kept. */
  onDropped: (reason: string) => void;
  onDenied: () => void;
  canEdit: boolean;
  newId?: () => string;
  snapshotDelayMs?: number;
  maxRetryMs?: number;
}

interface Waiting<D> {
  run: Edit<D>;
}

const SNAPSHOT_EVERY = 50;

/**
 * Keeps one copy of a shared document in step with the server's.
 *
 * The server puts all edits in one order. An edit shows here at once, and is sent as the
 * difference to the latest revision. When someone else was first, their edit is applied and
 * the waiting ones run again on top of it. So every edit is checked against the document it
 * really lands on, and one that no longer fits is refused instead of breaking it.
 */
export class SyncEngine<D> {
  private confirmed: D;
  private revision: number;
  private local: D;
  private pending: Waiting<D>[] = [];
  private inFlight: { id: string; base: number; patch: Patch; edits: Waiting<D>[]; result: D } | null = null;
  private sending: Promise<void> | null = null;
  private catching: Promise<void> | null = null;
  private timer: { at: number; id: ReturnType<typeof setTimeout> } | null = null;
  private snapshotTimer: ReturnType<typeof setTimeout> | null = null;
  private snapshotRevision: number;
  private failures = 0;
  private status: SyncStatus = 'synced';
  private closed = false;
  private canEdit: boolean;
  private readonly newId: () => string;

  constructor(
    stored: Stored<D>,
    private readonly options: EngineOptions<D>
  ) {
    this.canEdit = options.canEdit;
    this.newId = options.newId ?? (() => crypto.randomUUID());
    this.confirmed = stored.document;
    this.revision = this.snapshotRevision = stored.revision;
    this.local = this.confirmed;
    for (const change of stored.log.changes) this.advance(change);
    this.local = this.confirmed;
    if (this.canEdit && this.revision - this.snapshotRevision >= SNAPSHOT_EVERY) this.scheduleSnapshot();
  }

  get document(): D {
    return this.local;
  }

  get headRevision(): number {
    return this.revision;
  }

  hasUnsavedChanges(): boolean {
    return this.canEdit && this.pending.length > 0;
  }

  /** Applies an edit now and sends it after `delay` ms. Throws, changing nothing, if it is refused. */
  edit(run: Edit<D>, delay = 0): void {
    const next = run(this.local);
    if (next === this.local || sameJson(next, this.local)) return;
    this.pending.push({ run });
    this.show(next);
    this.updateStatus();
    this.schedule(delay);
  }

  /** Takes in a live message. Messages may be late, doubled or missing. */
  receive(change: Change): void {
    if (this.closed || change.revision <= this.revision) return;
    if (change.revision > this.revision + 1 || !change.patch) {
      void this.catchUp();
      return;
    }
    if (this.inFlight?.id === change.change_id) {
      this.confirmInFlight();
      this.updateStatus();
      return;
    }
    this.advance(change);
    this.rebase();
  }

  /** Asks the server for edits that no live message brought. */
  catchUp(): Promise<void> {
    this.catching ??= (async () => {
      try {
        this.integrate(await this.options.transport.changesSince(this.revision)) || (await this.reload());
      } catch (error) {
        if (error instanceof TransportError && error.kind === 'denied') this.options.onDenied();
      }
    })().finally(() => (this.catching = null));
    return this.catching;
  }

  setCanEdit(canEdit: boolean): void {
    if (this.canEdit === canEdit) return;
    this.canEdit = canEdit;
    if (!canEdit) {
      // What was not saved in time will never be, so it must not look as if it were.
      this.pending = [];
      this.inFlight = null;
      this.show(this.confirmed);
    }
    this.updateStatus();
    if (this.pending.length > 0) this.schedule(0);
  }

  /** Sends everything that is waiting. Resolves to whether it all arrived. */
  async flush(): Promise<boolean> {
    while (this.hasUnsavedChanges()) {
      const failures = this.failures;
      await this.send();
      if (this.failures > failures) return false;
    }
    return true;
  }

  /** Stops, after trying to save what is left. */
  async close(): Promise<void> {
    await this.flush();
    this.closed = true;
    if (this.timer) clearTimeout(this.timer.id);
    if (this.snapshotTimer) await this.snapshot();
  }

  // Order ------------------------------------------------------------------------------

  private advance(change: Change): void {
    this.confirmed = applyPatch(this.confirmed, change.patch!);
    this.revision = change.revision;
  }

  /** Applies the edits that are new here. Returns false when the log has a gap. */
  private integrate(log: ChangeLog): boolean {
    if (log.revision <= this.revision) return true;
    const news = log.changes.filter((c) => c.revision > this.revision);
    if (news[0]?.revision !== this.revision + 1 || news.length !== log.revision - this.revision) return false;
    try {
      for (const change of news) {
        if (this.inFlight?.id === change.change_id) this.confirmInFlight();
        else this.advance(change);
      }
    } catch {
      return false;
    }
    this.rebase();
    return true;
  }

  /** Starts again from what is stored. Only needed after a very long break. */
  private async reload(): Promise<void> {
    const stored = await this.options.transport.open();
    this.confirmed = stored.document;
    this.revision = this.snapshotRevision = stored.revision;
    for (const change of stored.log.changes) {
      this.advance(change);
      if (this.inFlight?.id !== change.change_id) continue;
      this.settle(this.inFlight.edits);
      this.inFlight = null;
    }
    this.rebase();
  }

  /** Runs the waiting edits again on the latest confirmed document. */
  private rebase(): void {
    let document = this.confirmed;
    const kept: typeof this.pending = [];
    const refused: string[] = [];
    for (const edit of this.pending) {
      try {
        const next = edit.run(document);
        if (sameJson(next, document)) continue;
        document = next;
        kept.push(edit);
      } catch (error) {
        refused.push(error instanceof Error ? error.message : 'It no longer fits.');
      }
    }
    this.pending = kept;
    this.show(document);
    this.updateStatus();
    [...new Set(refused)].forEach((reason) => this.options.onDropped(reason));
  }

  private confirmInFlight(): void {
    this.confirmed = this.inFlight!.result;
    this.revision = this.inFlight!.base + 1;
    this.settle(this.inFlight!.edits);
    this.inFlight = null;
    this.failures = 0;
    this.scheduleSnapshot();
  }

  /** These edits are decided, one way or the other. */
  private settle(edits: Waiting<D>[]): void {
    this.pending = this.pending.filter((edit) => !edits.includes(edit));
  }

  private show(document: D): void {
    if (document === this.local) return;
    this.local = document;
    if (!this.closed) this.options.onDocument(document);
  }

  // Sending ----------------------------------------------------------------------------

  private schedule(delay: number): void {
    if (this.sending || this.closed || !this.canEdit) return;
    const at = Date.now() + delay;
    if (this.timer) {
      if (this.timer.at <= at) return;
      clearTimeout(this.timer.id);
    }
    this.timer = { at, id: setTimeout(() => void this.send(), delay) };
  }

  private send(): Promise<void> {
    if (this.timer) clearTimeout(this.timer.id);
    this.timer = null;
    this.sending ??= this.sendOnce().finally(() => {
      this.sending = null;
      this.updateStatus();
      if (this.pending.length === 0) return;
      this.schedule(this.failures > 0 ? Math.min(1000 * 2 ** (this.failures - 1), this.options.maxRetryMs ?? 15_000) : 0);
    });
    return this.sending;
  }

  private async sendOnce(): Promise<void> {
    if (this.pending.length === 0 || !this.canEdit) return;
    // After an error the same edit goes out under the same ID: the server may have it already.
    this.inFlight ??= {
      id: this.newId(),
      base: this.revision,
      patch: diff(this.confirmed, this.local),
      edits: this.pending.slice(),
      result: this.local,
    };
    const sent = this.inFlight;
    let result: CommitResult;
    try {
      result = await this.options.transport.commit(sent.base, sent.id, sent.patch);
    } catch (error) {
      this.failed(error, sent);
      return;
    }
    this.failures = 0;
    if (result.status === 'ok') {
      if (this.inFlight !== sent) return; // A live message has confirmed it already.
      if (result.revision === this.revision + 1) return this.confirmInFlight();
      // A reload brought it in as part of the stored document.
      this.inFlight = null;
      this.settle(sent.edits);
      return this.rebase();
    }
    if (this.inFlight === sent) this.inFlight = null;
    if (!this.integrate(result)) {
      try {
        await this.reload();
      } catch (error) {
        this.failed(error, null);
      }
    }
  }

  private failed(error: unknown, sent: typeof this.inFlight): void {
    const kind = error instanceof TransportError ? error.kind : 'network';
    if (kind === 'denied') {
      this.setCanEdit(false);
      this.options.onDenied();
    } else if (kind === 'refused' && sent) {
      this.settle(sent.edits);
      this.inFlight = null;
      this.rebase();
      this.options.onDropped((error as Error).message);
    } else {
      this.failures++;
    }
  }

  private updateStatus(): void {
    const status = !this.hasUnsavedChanges() ? 'synced' : this.failures > 0 ? 'error' : 'syncing';
    if (status === this.status || this.closed) return;
    this.status = status;
    this.options.onStatus(status);
  }

  // Snapshots --------------------------------------------------------------------------

  /** Whoever edited last stores the result once things are quiet, or after many edits. */
  private scheduleSnapshot(): void {
    if (this.closed) return;
    const overdue = this.revision - this.snapshotRevision >= SNAPSHOT_EVERY;
    if (this.snapshotTimer) {
      if (overdue) return;
      clearTimeout(this.snapshotTimer);
    }
    this.snapshotTimer = setTimeout(() => void this.snapshot(), this.options.snapshotDelayMs ?? 1500);
  }

  private async snapshot(): Promise<void> {
    if (this.snapshotTimer) clearTimeout(this.snapshotTimer);
    this.snapshotTimer = null;
    const revision = this.revision;
    if (revision <= this.snapshotRevision || !this.canEdit) return;
    try {
      await this.options.transport.saveSnapshot(revision, this.confirmed);
      this.snapshotRevision = Math.max(this.snapshotRevision, revision);
    } catch {
      // Nothing is lost: the edits are in the log, and the next snapshot covers this one.
    }
  }
}
