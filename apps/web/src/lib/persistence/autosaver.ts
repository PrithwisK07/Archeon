export type SaveStatus = 'synced' | 'syncing' | 'error' | 'conflict';

export type SaveResult =
  | { ok: true; revision: number }
  /** The stored project is newer than the one this tab loaded, or is no longer writable. */
  | { ok: false; conflict: true }
  | { ok: false; conflict?: false };

export interface AutosaverOptions<T extends object> {
  revision: number;
  /** The current state. Compared field by field, by reference. */
  read: () => T;
  save: (snapshot: T, revision: number) => Promise<SaveResult>;
  onStatus: (status: SaveStatus) => void;
  delayMs?: number;
  maxRetryMs?: number;
}

/**
 * Saves the latest state, one request at a time.
 *
 * "Unsaved" is never a flag that something could clear by mistake. It is always the
 * answer to: does the current state differ from the last state the server confirmed?
 */
export class Autosaver<T extends object> {
  private confirmed: T;
  private revision: number;
  private timer: ReturnType<typeof setTimeout> | null = null;
  private inFlight: Promise<void> | null = null;
  private failures = 0;
  private status: SaveStatus = 'synced';
  private halted: 'conflict' | 'disposed' | null = null;

  private read: () => T;

  constructor(private readonly options: AutosaverOptions<T>) {
    this.read = options.read;
    this.confirmed = options.read();
    this.revision = options.revision;
  }

  /** Call after any state change. Cheap when nothing that is saved has changed. */
  notify(): void {
    if (this.halted) return;
    if (!this.hasUnsavedChanges()) {
      if (!this.inFlight) this.setStatus('synced');
      return;
    }
    if (this.failures === 0) this.setStatus('syncing');
    if (!this.inFlight) this.schedule(this.options.delayMs ?? 1000);
  }

  hasUnsavedChanges(): boolean {
    const now = this.read();
    return (Object.keys(now) as (keyof T)[]).some((key) => now[key] !== this.confirmed[key]);
  }

  /** Saves until everything is confirmed or a save fails. Resolves to whether it all saved. */
  async flush(): Promise<boolean> {
    for (;;) {
      if (this.inFlight) await this.inFlight;
      if (!this.hasUnsavedChanges()) return true;
      if (this.halted) return false;
      const failuresBefore = this.failures;
      await this.start();
      if (this.failures > failuresBefore || this.halted === 'conflict') return false;
    }
  }

  /** Resolves a conflict in favour of this tab, on top of the given stored revision. */
  overwrite(revision: number): Promise<boolean> {
    if (this.halted === 'conflict') this.halted = null;
    this.revision = revision;
    this.setStatus('syncing');
    return this.flush();
  }

  /** Points the saver at a frozen copy, so a final flush cannot read someone else's state. */
  setSource(read: () => T): void {
    this.read = read;
  }

  dispose(): void {
    this.clearTimer();
    this.halted = 'disposed';
  }

  /** Reports changes only: status often lives in the store whose updates call `notify`. */
  private setStatus(status: SaveStatus): void {
    if (this.status === status) return;
    this.status = status;
    this.options.onStatus(status);
  }

  private schedule(delay: number): void {
    this.clearTimer();
    this.timer = setTimeout(() => void this.start(), delay);
  }

  private clearTimer(): void {
    if (this.timer) clearTimeout(this.timer);
    this.timer = null;
  }

  private start(): Promise<void> {
    this.clearTimer();
    this.inFlight ??= this.run().finally(() => {
      this.inFlight = null;
      if (this.halted) return;
      if (this.failures > 0) {
        this.schedule(Math.min(2000 * 2 ** (this.failures - 1), this.options.maxRetryMs ?? 30_000));
      } else {
        // Picks up edits made while the request was in flight.
        this.notify();
      }
    });
    return this.inFlight;
  }

  private async run(): Promise<void> {
    const snapshot = this.read();
    let result: SaveResult;
    try {
      result = await this.options.save(snapshot, this.revision);
    } catch {
      result = { ok: false };
    }
    if (result.ok) {
      this.confirmed = snapshot;
      this.revision = result.revision;
      this.failures = 0;
    } else if (result.conflict) {
      if (this.halted !== 'disposed') this.halted = 'conflict';
      this.setStatus('conflict');
    } else {
      this.failures++;
      this.setStatus('error');
    }
  }
}
