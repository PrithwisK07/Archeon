import { useCallback, useEffect, useState } from 'react';
import { getSupabase } from '../lib/supabase/client';
import { LiveChannel, setLiveChannel } from '../lib/collab/liveChannel';
import { getAccess, openProject, projectTransport, type ProjectAccess } from '../lib/collab/projectApi';
import { SyncEngine } from '../lib/collab/syncEngine';
import { useArchitectureStore } from '../store/architectureStore';
import { useLiveStore } from '../store/liveStore';
import type { ProjectDocument } from '../store/projectDocument';
import type { Person } from '../store/types';

const POLL_MS = 2500;
/** With a live connection, asking is only a safety net for a message that got lost. */
const POLL_LIVE_MS = 15_000;

/** Saves still running after their editor closed. Reopening a project waits for its own. */
const closingSaves = new Map<string, Promise<unknown>>();

export type SessionState =
  | { phase: 'loading' }
  | { phase: 'ready' }
  | { phase: 'error'; kind: 'no-access' | 'failed'; message: string };

const NO_ACCESS: SessionState = {
  phase: 'error',
  kind: 'no-access',
  message: 'It does not exist, or you do not have access to it. Ask the owner for a share link.',
};

/** Opens a project, keeps it in step with everyone else on it, and saves what is left on closing. */
export function useProjectSession(projectId: string) {
  const [state, setState] = useState<SessionState>({ phase: 'loading' });
  const [attempt, setAttempt] = useState(0);

  useEffect(() => {
    let active = true;
    let engine: SyncEngine<ProjectDocument> | null = null;
    let live: LiveChannel | null = null;
    let version = 0;
    let pollTimer: ReturnType<typeof setTimeout> | undefined;
    const store = useArchitectureStore.getState;

    const applyAccess = (access: ProjectAccess, userId: string) => {
      const me = access.people.find((p: Person) => p.id === userId)!;
      const before = store().me;
      store().setAccess(access.people, me);
      engine?.setCanEdit(me.role !== 'viewer');
      if (before?.id === me.id && before.role !== me.role) {
        store().showToast(me.role === 'viewer' ? 'The owner changed your access to view only.' : 'You can now edit this project.');
      }
      if (live && access.version !== version) {
        version = access.version;
        void live.connect(version);
      }
    };

    const refreshAccess = async (userId: string) => {
      try {
        const access = await getAccess(projectId);
        if (!active) return;
        if (access) applyAccess(access, userId);
        else {
          engine?.setCanEdit(false);
          setState(NO_ACCESS);
        }
      } catch {
        // No connection. The next poll tries again.
      }
    };

    const start = async () => {
      await closingSaves.get(projectId);
      const [{ data }, project] = await Promise.all([getSupabase().auth.getSession(), openProject(projectId)]);
      const userId = data.session?.user.id;
      if (!active) return;
      if (!project || !userId) return setState(NO_ACCESS);

      const session = new SyncEngine<ProjectDocument>(project, {
        transport: projectTransport(projectId),
        canEdit: project.access.role !== 'viewer',
        onDocument: (document) => active && store().showDocument(document),
        onStatus: (status) => active && store().setSyncStatus(status),
        onDropped: (reason) => active && store().showToast(`Your change was not applied, because someone else was first. ${reason}`),
        onDenied: () => void refreshAccess(userId),
      });
      engine = session;
      version = project.access.version;
      applyAccess(project.access, userId);
      store().startSession(session, project.name);

      live = new LiveChannel(projectId, userId, {
        onChange: (change) => session.receive(change),
        onAccess: () => void refreshAccess(userId),
        onConnected: () => void session.catchUp(),
      });
      setLiveChannel(live);
      void live.connect(version);

      const poll = async () => {
        if (document.visibilityState === 'visible') {
          await session.catchUp();
          // Without a live connection, nobody tells us about changed access either.
          if (active && !useLiveStore.getState().connected) await refreshAccess(userId);
        }
        if (active) pollTimer = setTimeout(poll, useLiveStore.getState().connected ? POLL_LIVE_MS : POLL_MS);
      };
      pollTimer = setTimeout(poll, POLL_MS);
      setState({ phase: 'ready' });
    };

    const warnIfUnsaved = (event: BeforeUnloadEvent) => {
      if (engine?.hasUnsavedChanges()) event.preventDefault();
    };
    const onVisibility = () => void (document.visibilityState === 'hidden' ? engine?.flush() : engine?.catchUp());

    setState({ phase: 'loading' });
    start().catch((error) => {
      if (!active) return;
      setState({
        phase: 'error',
        kind: 'failed',
        message: error instanceof Error ? error.message : 'Could not load this project. Check your connection.',
      });
    });
    window.addEventListener('beforeunload', warnIfUnsaved);
    document.addEventListener('visibilitychange', onVisibility);

    return () => {
      active = false;
      clearTimeout(pollTimer);
      window.removeEventListener('beforeunload', warnIfUnsaved);
      document.removeEventListener('visibilitychange', onVisibility);
      live?.dispose();
      setLiveChannel(null);
      if (!engine) return;
      const done = engine.close().finally(() => {
        if (closingSaves.get(projectId) === done) closingSaves.delete(projectId);
      });
      closingSaves.set(projectId, done);
    };
  }, [projectId, attempt]);

  const retry = useCallback(() => setAttempt((n) => n + 1), []);
  return { state, retry };
}
