import { useMemo } from 'react';
import { useShallow } from 'zustand/react/shallow';
import { useArchitectureStore } from '../store/architectureStore';
import { useLiveStore } from '../store/liveStore';
import type { Person } from '../store/types';

/** Finds the person behind a user ID. */
export function usePersonById(): (userId: string) => Person | undefined {
  const people = useArchitectureStore((s) => s.people);
  return useMemo(() => {
    const byId = new Map(people.map((p) => [p.id, p]));
    return (id: string) => byId.get(id);
  }, [people]);
}

/** The others who are here now, once each, with one of their open tabs. */
export function useOnlinePeople(): { person: Person; clientId: string }[] {
  const people = useArchitectureStore((s) => s.people);
  const me = useArchitectureStore((s) => s.me);
  const peers = useLiveStore((s) => s.peers);
  return useMemo(() => {
    const tabs = Object.values(peers);
    return people.flatMap((person) => {
      const tab = person.id !== me?.id && tabs.find((t) => t.userId === person.id);
      return tab ? [{ person, clientId: tab.clientId }] : [];
    });
  }, [people, me, peers]);
}

/** The others who are waiting for Copilot. */
export function useAskingPeople(): Person[] {
  const personById = usePersonById();
  const ids = useLiveStore(useShallow((s) => [...new Set(Object.values(s.peers).filter((p) => p.asking).map((p) => p.userId))]));
  return ids.flatMap((id) => personById(id) ?? []);
}
