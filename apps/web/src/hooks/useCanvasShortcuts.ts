import { useEffect } from 'react';
import { useArchitectureStore } from '../store/architectureStore';

/** React Flow ignores keys from inside `.nokey` too. Code editors need it: they are not plain inputs. */
const TYPING = 'input, textarea, select, [contenteditable], .nokey';

export function useCanvasShortcuts() {
  const { undo, redo, setCanvasMode } = useArchitectureStore();

  useEffect(() => {
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.target instanceof Element && e.target.closest(TYPING)) return;

      if (e.metaKey || e.ctrlKey) {
        if (e.key.toLowerCase() !== 'z') return;
        e.preventDefault();
        if (e.shiftKey) redo();
        else undo();
      } else if (e.key === 'v') {
        setCanvasMode('select');
      } else if (e.key === 'h') {
        setCanvasMode('pan');
      }
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [undo, redo, setCanvasMode]);
}
