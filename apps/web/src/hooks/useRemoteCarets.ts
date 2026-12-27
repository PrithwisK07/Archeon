import { useEffect } from 'react';
import type { Monaco } from '@monaco-editor/react';
import { personColor } from '../lib/collab/personColor';
import { useLiveStore } from '../store/liveStore';
import { usePersonById } from './usePeople';

/** Shows where others are typing in this file, with their names. */
export function useRemoteCarets(monaco: Monaco | null, editor: any, path: string): void {
  const carets = useLiveStore((s) => s.carets);
  const peers = useLiveStore((s) => s.peers);
  const personById = usePersonById();

  useEffect(() => {
    const model = editor?.getModel();
    if (!monaco || !model) return;
    const widgets = Object.entries(carets).flatMap(([clientId, caret]) => {
      const person = peers[clientId] && personById(peers[clientId].userId);
      if (!person || caret.path !== path) return [];
      const color = personColor(person.color);
      const node = document.createElement('div');
      node.className = 'pointer-events-none relative h-[21px] w-0 border-l-2';
      node.style.borderColor = color;
      const label = document.createElement('span');
      label.className = 'absolute -top-[13px] left-[-2px] whitespace-nowrap rounded-[4px] px-1 text-[10px] font-semibold leading-[14px] text-[#12131a]';
      label.style.backgroundColor = color;
      label.textContent = person.name;
      node.append(label);
      return [{
        getId: () => `caret-${clientId}`,
        getDomNode: () => node,
        getPosition: () => ({
          position: model.getPositionAt(caret.offset),
          preference: [monaco.editor.ContentWidgetPositionPreference.EXACT],
        }),
      }];
    });
    widgets.forEach((widget) => editor.addContentWidget(widget));
    return () => widgets.forEach((widget) => editor.removeContentWidget(widget));
  }, [monaco, editor, path, carets, peers, personById]);
}
