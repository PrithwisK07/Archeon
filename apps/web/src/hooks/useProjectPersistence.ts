import { useCallback, useEffect, useRef, useState } from 'react';
import { Autosaver } from '../lib/persistence/autosaver';
import {
  loadProject,
  ProjectLoadError,
  saveProject,
  type ProjectSnapshot,
} from '../lib/persistence/projects';
import { useArchitectureStore } from '../store/architectureStore';

/** Saves still running after their editor closed. Reopening a project waits for its own. */
const closingSaves = new Map<string, Promise<unknown>>();

function readSnapshot(): ProjectSnapshot {
  const { present, chatHistory, exportedRepoUrl, customFiles } = useArchitectureStore.getState();
  return {
    ir_state: present,
    chat_history: chatHistory,
    exported_repo_url: exportedRepoUrl,
    custom_files: customFiles,
  };
}

export type PersistenceState =
  | { phase: 'loading' }
  | { phase: 'ready' }
  | { phase: 'error'; kind: ProjectLoadError['kind']; message: string };

/** Loads a project into the store and keeps it saved for as long as the editor is open. */
export function useProjectPersistence(projectId: string) {
  const [state, setState] = useState<PersistenceState>({ phase: 'loading' });
  const [loadCount, setLoadCount] = useState(0);
  const saverRef = useRef<Autosaver<ProjectSnapshot> | null>(null);

  useEffect(() => {
    let active = true;
    let saver: Autosaver<ProjectSnapshot> | null = null;
    let unsubscribe = () => {};

    const warnIfUnsaved = (event: BeforeUnloadEvent) => {
      if (saver?.hasUnsavedChanges()) event.preventDefault();
    };
    const saveWhenHidden = () => {
      if (document.visibilityState === 'hidden') void saver?.flush();
    };

    setState({ phase: 'loading' });
    void (async () => {
      try {
        await closingSaves.get(projectId);
        const { revision, ...project } = await loadProject(projectId);
        if (!active) return;

        const store = useArchitectureStore.getState();
        store.loadProjectState(project);
        saver = new Autosaver<ProjectSnapshot>({
          revision,
          read: readSnapshot,
          save: (snapshot, rev) => saveProject(projectId, snapshot, rev),
          onStatus: (status) => active && store.setSyncStatus(status),
        });
        saverRef.current = saver;
        unsubscribe = useArchitectureStore.subscribe(() => saver?.notify());
        window.addEventListener('beforeunload', warnIfUnsaved);
        document.addEventListener('visibilitychange', saveWhenHidden);
        setState({ phase: 'ready' });
      } catch (error) {
        if (!active) return;
        const known = error instanceof ProjectLoadError;
        setState({
          phase: 'error',
          kind: known ? error.kind : 'failed',
          message: known ? error.message : 'Could not load this project. Check your connection.',
        });
      }
    })();

    return () => {
      active = false;
      unsubscribe();
      window.removeEventListener('beforeunload', warnIfUnsaved);
      document.removeEventListener('visibilitychange', saveWhenHidden);
      saverRef.current = null;
      if (!saver) return;

      // The store is about to be reused by another project, so freeze this one's state.
      const closing = saver;
      const finalState = readSnapshot();
      closing.setSource(() => finalState);
      const done = closing.flush().finally(() => {
        closing.dispose();
        if (closingSaves.get(projectId) === done) closingSaves.delete(projectId);
      });
      closingSaves.set(projectId, done);
    };
  }, [projectId, loadCount]);

  /** Discards this tab's unsaved edits and loads what is stored. */
  const reload = useCallback(() => {
    saverRef.current?.dispose();
    setLoadCount((n) => n + 1);
  }, []);

  /** Replaces the stored version with this tab's. */
  const keepMine = useCallback(async () => {
    const { revision } = await loadProject(projectId);
    await saverRef.current?.overwrite(revision);
  }, [projectId]);

  return { state, reload, keepMine };
}
