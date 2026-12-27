import type { Monaco } from '@monaco-editor/react';
import { commonEnds } from './collab/patch';

/** The packages are not installed in the browser, so these errors would be wrong: unknown module, unknown Node global. */
const IGNORED_DIAGNOSTICS = [2307, 2503, 2580, 2591];

/** Settings shared by every code editor. */
export function setupMonaco(monaco: Monaco): void {
  const { typescriptDefaults, ScriptTarget, ModuleKind, ModuleResolutionKind } = monaco.languages.typescript;
  typescriptDefaults.setEagerModelSync(true);
  typescriptDefaults.setCompilerOptions({
    target: ScriptTarget.ES2020,
    lib: ['es2022', 'dom'],
    module: ModuleKind.CommonJS,
    moduleResolution: ModuleResolutionKind.NodeJs,
    allowNonTsExtensions: true,
    esModuleInterop: true,
    strict: true,
    noImplicitAny: false, // Everything from an unknown module is `any`.
    baseUrl: '.',
  });
  typescriptDefaults.setDiagnosticsOptions({ diagnosticCodesToIgnore: IGNORED_DIAGNOSTICS });

  monaco.editor.defineTheme('nexus-dark', {
    base: 'vs-dark',
    inherit: true,
    rules: [
      { token: 'comment', foreground: '565766', fontStyle: 'italic' },
      { token: 'keyword', foreground: '8b7ff0' },
      { token: 'string', foreground: '8fbf6b' },
      { token: 'number', foreground: 'e08a3c' },
      { token: 'type', foreground: '3fc6d8' },
    ],
    colors: {
      'editor.background': '#0b0c10',
      'editor.foreground': '#e8e8ee',
      'editorLineNumber.foreground': '#565766',
      'editorLineNumber.activeForeground': '#8a8b9a',
      'editor.lineHighlightBackground': '#14161d80',
      'editor.selectionBackground': '#8b7ff033',
      'editorGutter.background': '#0b0c10',
    },
  });
}

type Position = { lineNumber: number; column: number };
interface CodeEditor {
  getPosition(): Position | null;
  getValue(): string;
  getModel(): { getOffsetAt(position: Position): number } | null;
  executeEdits(source: string, edits: { range: object; text: string; forceMoveMarkers: boolean }[]): void;
}

const cursor = (editor: CodeEditor): Position => editor.getPosition() ?? { lineNumber: 1, column: 1 };

export function textAroundCursor(editor: CodeEditor): { before: string; after: string } {
  // Offsets count characters as the model stores them, so line endings are taken from there too.
  const text = editor.getValue();
  const offset = editor.getModel()?.getOffsetAt(cursor(editor)) ?? 0;
  return { before: text.slice(0, offset), after: text.slice(offset) };
}

export function insertAtCursor(editor: CodeEditor, text: string): void {
  const { lineNumber, column } = cursor(editor);
  const range = { startLineNumber: lineNumber, startColumn: column, endLineNumber: lineNumber, endColumn: column };
  editor.executeEdits('ai-inline', [{ range, text, forceMoveMarkers: true }]);
}

interface TextModel {
  getValue(): string;
  getPositionAt(offset: number): Position;
  applyEdits(edits: { range: object; text: string }[]): unknown;
}

/** Brings a model to `text` by changing only what differs, so the cursor and scroll position stay. */
export function replaceText(model: TextModel, text: string): void {
  const current = model.getValue();
  if (current === text) return;
  const { start, end } = commonEnds(current.length, text.length, (i, j) => current[i] === text[j]);
  const [from, to] = [model.getPositionAt(start), model.getPositionAt(current.length - end)];
  const range = { startLineNumber: from.lineNumber, startColumn: from.column, endLineNumber: to.lineNumber, endColumn: to.column };
  model.applyEdits([{ range, text: text.slice(start, text.length - end) }]);
}
