import { useState, useRef, useMemo, useEffect } from 'react';
import Editor, { type Monaco } from '@monaco-editor/react';
import { generateProject, isEditableFile } from '@zero-dollar/compiler';
import { validateIR } from '@zero-dollar/ir-core';
import { useArchitectureStore } from '../../store/architectureStore';
import { buildFileTree, fileLanguage, type TreeNode } from '../../lib/fileTree';
import { exportedDesign } from '../../lib/exportedDesign';
import { liveChannel } from '../../lib/collab/liveChannel';
import { insertAtCursor, replaceText, setupMonaco, textAroundCursor } from '../../lib/monaco';
import { useRemoteCarets } from '../../hooks/useRemoteCarets';
import { callApi } from '../../lib/api';

interface EditorPanelProps {
  onClose: () => void;
}

const FIRST_FILE = 'prisma/schema.prisma';

export function EditorPanel({ onClose }: EditorPanelProps) {
  const {
    customFiles,
    present,
    projectName,
    updateCustomFile,
    resetCustomFile,
    showToast,
    canEdit,
  } = useArchitectureStore();

  const issues = useMemo(() => validateIR(present), [present]);
  const files = useMemo(
    () => (issues.length > 0 ? {} : generateProject(present, { name: projectName, customFiles })),
    [present, projectName, customFiles, issues]
  );
  const treeNodes = useMemo(() => buildFileTree(Object.keys(files)), [files]);

  const [openTabs, setOpenTabs] = useState<string[]>([FIRST_FILE, 'src/access.ts', 'README.md']);
  const [activeFile, setActiveFile] = useState<string>(FIRST_FILE);
  const fileContent = files[activeFile] ?? '';
  const isEditable = isEditableFile(activeFile);
  const canType = isEditable && canEdit;
  const isEdited = isEditable && activeFile in customFiles;

  const [expandedFolders, setExpandedFolders] = useState<Record<string, boolean>>({
    prisma: true,
    src: true,
    'src/routes': true,
    'src/handlers': true,
  });

  const [showAIPrompt, setShowAIPrompt] = useState(false);
  const [aiPromptText, setAiPromptText] = useState('');
  const [isGenerating, setIsGenerating] = useState(false);
  const editorRef = useRef<any>(null);
  const [monaco, setMonaco] = useState<Monaco | null>(null);
  /** What each open file said before the edit that is being made. */
  const lastText = useRef(new Map<string, string>());
  const isReceiving = useRef(false);
  useRemoteCarets(monaco, editorRef.current, activeFile);
  useEffect(() => () => liveChannel()?.setCaret(null), []);

  // A rename or a deletion can take an open file away.
  useEffect(() => {
    if (issues.length > 0) return;
    setOpenTabs((tabs) => {
      const existing = tabs.filter((tab) => tab in files);
      if (existing.length === tabs.length) return tabs;
      return existing.length > 0 ? existing : [FIRST_FILE];
    });
    if (!(activeFile in files)) setActiveFile(FIRST_FILE);
  }, [files, activeFile, issues]);

  useEffect(() => setShowAIPrompt(false), [activeFile]);

  // Every file is loaded, so imports between them resolve.
  useEffect(() => {
    if (!monaco) return;
    const uris = new Set<string>();
    for (const [path, content] of Object.entries(files)) {
      const uri = monaco.Uri.parse(`file:///${path}`);
      uris.add(uri.toString());
      const model = monaco.editor.getModel(uri) ?? monaco.editor.createModel(content, fileLanguage(path).monaco, uri);
      // While someone types, this can run for a text that is already one key old.
      const latest = useArchitectureStore.getState().customFiles[path] ?? content;
      isReceiving.current = true;
      replaceText(model, latest);
      isReceiving.current = false;
      lastText.current.set(path, latest);
    }
    for (const model of monaco.editor.getModels()) {
      if (!uris.has(model.uri.toString()) && !model.isAttachedToEditor()) model.dispose();
    }
  }, [monaco, files, activeFile]);

  const handleSelectFile = (path: string) => {
    if (!openTabs.includes(path)) {
      setOpenTabs((prev) => [...prev, path]);
    }
    setActiveFile(path);
  };

  const handleCloseTab = (e: React.MouseEvent, path: string) => {
    e.stopPropagation();
    const nextTabs = openTabs.filter((t) => t !== path);
    setOpenTabs(nextTabs);
    if (activeFile === path && nextTabs.length > 0) {
      setActiveFile(nextTabs[nextTabs.length - 1]);
    }
  };

  const toggleFolder = (folderPath: string) => {
    setExpandedFolders((prev) => ({ ...prev, [folderPath]: !prev[folderPath] }));
  };

  const handleEditorDidMount = (editor: any, monaco: Monaco) => {
    editorRef.current = editor;
    editor.onDidChangeCursorPosition(() => {
      const model = editor.getModel();
      if (model) liveChannel()?.setCaret({ path: model.uri.path.slice(1), offset: model.getOffsetAt(editor.getPosition()) });
    });
    setMonaco(monaco);
    monaco.editor.setTheme('nexus-dark');

    editor.addCommand(monaco.KeyMod.CtrlCmd | monaco.KeyCode.KeyK, () => {
      setShowAIPrompt((prev) => !prev);
    });
  };

  const handleInlineGenerate = async () => {
    if (!aiPromptText.trim() || !editorRef.current || !canType) return;
    setIsGenerating(true);

    try {
      const state = useArchitectureStore.getState();
      const editor = editorRef.current;
      const { code } = await callApi<{ code: string }>('/api/v1/ai/inline', {
        body: { ir: exportedDesign(present), prompt: aiPromptText, path: activeFile, ...textAroundCursor(editor) },
      });
      insertAtCursor(editor, code);
      setShowAIPrompt(false);
      
      // Log success to chat history for shared memory
      state.addChatMessage({ role: 'user', content: `Inline edit in ${activeFile}: ${aiPromptText}` });
      state.addChatMessage({ role: 'ai', content: `Injected code modifications into ${activeFile}.` });

      setAiPromptText('');
      showToast('Inline code injected');
    } catch (error) {
      showToast(error instanceof Error ? error.message : 'Failed to generate code.');
    } finally {
      setIsGenerating(false);
    }
  };

  const renderTreeNodes = (nodes: TreeNode[], depth = 0) =>
    nodes.map((node) => {
      if (node.isFolder) {
        const isOpen = !!expandedFolders[node.path];
        return (
          <div key={node.path}>
            <button
              type="button"
              onClick={() => toggleFolder(node.path)}
              style={{ paddingLeft: `${12 + depth * 14}px` }}
              className="w-full flex items-center gap-1.5 py-[5px] pr-2.5 text-[12px] font-mono text-[#8a8b9a] hover:text-[#e8e8ee] hover:bg-white/[0.03] transition-colors cursor-pointer"
            >
              <svg
                viewBox="0 0 24 24"
                fill="none"
                stroke="currentColor"
                strokeWidth="2"
                className={`w-2.5 h-2.5 text-[#565766] transition-transform duration-150 flex-none ${
                  isOpen ? 'rotate-90' : 'rotate-0'
                }`}
              >
                <path d="M9 6l6 6-6 6" />
              </svg>
              <svg
                viewBox="0 0 24 24"
                fill="none"
                stroke="currentColor"
                strokeWidth="1.7"
                className="w-3.5 h-3.5 text-[#8a8b9a] flex-none"
              >
                <path d="M3 7v11a2 2 0 0 0 2 2h14a2 2 0 0 0 2-2V9a2 2 0 0 0-2-2h-6l-2-2H5a2 2 0 0 0-2 2z" />
              </svg>
              <span className="truncate">{node.name}</span>
            </button>
            {isOpen && <div>{renderTreeNodes(node.children, depth + 1)}</div>}
          </div>
        );
      }

      const isSelected = activeFile === node.path;
      const iconColor = isSelected
        ? 'text-[#e08a3c]'
        : node.name.endsWith('.ts')
        ? 'text-[#3fc6d8]'
        : node.name.endsWith('.json')
        ? 'text-[#8fbf6b]'
        : 'text-[#8b7ff0]';

      return (
        <button
          key={node.path}
          type="button"
          onClick={() => handleSelectFile(node.path)}
          style={{ paddingLeft: `${24 + depth * 14}px` }}
          className={`w-full flex items-center gap-2 py-[5px] pr-2.5 text-[12px] font-mono transition-colors cursor-pointer ${
            isSelected
              ? 'bg-[#e08a3c]/15 text-[#e08a3c] rounded-md'
              : 'text-[#e8e8ee]/85 hover:bg-white/[0.04] hover:text-[#e8e8ee]'
          }`}
        >
          <svg
            viewBox="0 0 24 24"
            fill="none"
            stroke="currentColor"
            strokeWidth="1.7"
            className={`w-3.5 h-3.5 flex-none ${iconColor}`}
          >
            <path d="M6 4h9l5 5v11H6z" />
            <path d="M14 4v5h5" />
          </svg>
          <span className="truncate">{node.name}</span>
        </button>
      );
    });

  const projectHeaderTitle = `${(projectName || 'acme-commerce')
    .toUpperCase()
    .replace(/[^A-Z0-9]+/g, '-')}-API`;

  const { monaco: monacoLang, label: statusLabel } = fileLanguage(activeFile);
  const lineCount = fileContent.split('\n').length;

  return (
    <section className="nokey absolute top-0 right-0 w-[min(880px,calc(100vw-56px))] h-full border-l border-white/[0.09] bg-[#0b0c10] flex z-35 shadow-[-24px_0_60px_rgba(0,0,0,0.8)] select-none">
      {/* Left File Tree Sidebar */}
      <div className="w-[224px] border-r border-white/[0.09] bg-[#101219] flex flex-col h-full flex-none">
        <div className="px-3.5 py-3 text-[10.5px] font-mono font-semibold text-[#565766] uppercase tracking-[0.6px] truncate">
          {projectHeaderTitle}
        </div>
        <div className="flex-1 overflow-y-auto px-1.5 pb-4 space-y-0.5">
          {renderTreeNodes(treeNodes)}
        </div>
      </div>

      {/* Right Code Editor Pane */}
      <div className="flex-1 flex flex-col h-full min-w-0 bg-[#0b0c10]">
        <div className="h-[38px] bg-[#101219] border-b border-white/[0.09] flex items-center min-w-0">
          <div
            onWheel={(e) => {
              if (e.deltaY !== 0) e.currentTarget.scrollLeft += e.deltaY;
            }}
            className="flex-1 h-full flex items-center overflow-x-auto"
          >
            {openTabs.map((tabPath) => {
              const tabName = tabPath.split('/').pop() || tabPath;
              const isActive = activeFile === tabPath;
              return (
                <div
                  key={tabPath}
                  onClick={() => setActiveFile(tabPath)}
                  className={`group/tab h-full flex items-center gap-2 px-4 border-r border-white/[0.07] text-[12px] font-mono cursor-pointer transition-colors shrink-0 ${
                    isActive
                      ? 'bg-[#0b0c10] text-[#e8e8ee] font-medium'
                      : 'bg-transparent text-[#8a8b9a] hover:text-[#e8e8ee] hover:bg-white/[0.02]'
                  }`}
                >
                  <span>{tabName}</span>
                  {openTabs.length > 1 && (
                    <button
                      type="button"
                      onClick={(e) => handleCloseTab(e, tabPath)}
                      className="w-3.5 h-3.5 rounded hover:bg-white/10 text-[#565766] hover:text-[#e8e8ee] opacity-0 group-hover/tab:opacity-100 flex items-center justify-center text-[10px] cursor-pointer"
                    >
                      ✕
                    </button>
                  )}
                </div>
              );
            })}
          </div>

          <div className="flex items-center gap-2 px-3 shrink-0 border-l border-white/[0.07] h-full bg-[#101219]">
            <button
              type="button"
              disabled={!canType}
              onClick={() => setShowAIPrompt((prev) => !prev)}
              title={isEditable ? 'Inline AI Code Generator (Cmd+K)' : 'This file is generated'}
              className="disabled:opacity-40 disabled:pointer-events-none px-2 py-0.5 rounded bg-white/[0.04] hover:bg-[#8b7ff0]/15 border border-white/[0.08] hover:border-[#8b7ff0]/40 text-[10.5px] font-mono text-[#8a8b9a] hover:text-[#8b7ff0] transition-colors cursor-pointer"
            >
              <span>⌘ </span>
              <span className="font-semibold text-[12px]">K</span>
            </button>
            <button
              type="button"
              onClick={onClose}
              title="Close Code Editor"
              className="w-6 h-6 rounded-full text-[#8a8b9a] hover:text-[#e8e8ee] hover:bg-white/[0.06] flex items-center justify-center text-xs cursor-pointer"
            >
              ✕
            </button>
          </div>
        </div>

        <div className="flex-1 relative overflow-hidden bg-[#0b0c10]">
          {showAIPrompt && canType && (
            <div className="absolute top-3 left-1/2 -translate-x-1/2 w-[88%] max-w-md bg-[#14161d] border border-[#8b7ff0]/50 rounded-xl p-3 shadow-2xl z-20 flex flex-col gap-2">
              <input
                autoFocus
                value={aiPromptText}
                onChange={(e) => setAiPromptText(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter' && !e.shiftKey) {
                    e.preventDefault();
                    handleInlineGenerate();
                  }
                  if (e.key === 'Escape') setShowAIPrompt(false);
                }}
                placeholder="Ask AI to generate a function or query at cursor…"
                className="w-full bg-transparent text-[#e8e8ee] text-[12.5px] outline-none placeholder:text-[#565766]"
              />
              <div className="flex justify-between items-center pt-2 border-t border-white/[0.09]">
                <span className="text-[10px] font-mono text-[#565766]">Esc to close</span>
                <button
                  type="button"
                  onClick={handleInlineGenerate}
                  disabled={isGenerating || !aiPromptText.trim()}
                  className="px-3 py-1 rounded-[6px] bg-[#8b7ff0] text-[#0e0a1f] font-semibold text-[11.5px] disabled:opacity-50 cursor-pointer"
                >
                  {isGenerating ? 'Generating…' : 'Insert ↵'}
                </button>
              </div>
            </div>
          )}

          {issues.length > 0 ? (
            <div role="alert" className="p-6 text-[12.5px] leading-6 text-[#c9cad1] overflow-y-auto h-full select-text">
              <p className="font-semibold text-[#e0708f]">Fix these problems in the design to see its code:</p>
              <ul className="mt-2 list-disc pl-5">
                {issues.map((issue, index) => <li key={index}>{issue.message}</li>)}
              </ul>
            </div>
          ) : <Editor
            height="100%"
            path={`file:///${activeFile}`}
            language={monacoLang}
            theme="nexus-dark"
            defaultValue={fileContent}
            beforeMount={setupMonaco}
            onMount={handleEditorDidMount}
            onChange={(value = '') => {
              const original = lastText.current.get(activeFile) ?? fileContent;
              if (isReceiving.current || !canType || value === original) return;
              lastText.current.set(activeFile, value);
              updateCustomFile(activeFile, value, original);
            }}
            options={{
              readOnly: !canType,
              // Tests type-check the generated files with the real packages, which the browser does not have.
              renderValidationDecorations: isEditable ? 'on' : 'off',
              readOnlyMessage: { value: isEditable ? 'You can view this project, but not change it.' : 'Archeon generates this file. Change the design, or edit src/routes, src/handlers, src/access.ts or src/extensions.ts.' },
              minimap: { enabled: false },
              fontSize: 12.5,
              lineHeight: 21,
              fontFamily: "'JetBrains Mono', monospace",
              padding: { top: 18, bottom: 18 },
              scrollBeyondLastLine: false,
              renderLineHighlight: 'none',
              overviewRulerLanes: 0,
              overviewRulerBorder: false,
              hideCursorInOverviewRuler: true,
              scrollbar: {
                vertical: 'hidden',
                horizontal: 'hidden',
                verticalScrollbarSize: 0,
                horizontalScrollbarSize: 0,
              },
            }}
          />}
        </div>

        <div className="h-[28px] px-4 border-t border-white/[0.09] bg-[#0b0c10] flex items-center justify-between text-[11px] font-mono text-[#565766]">
          <span className="truncate">{activeFile}</span>
          <div className="flex items-center gap-3 shrink-0">
            <span className={isEditable ? 'text-[#8fbf6b]' : undefined}>
              {isEdited ? 'Edited' : canType ? 'Editable' : isEditable ? 'View only' : 'Generated, read-only'}
            </span>
            {isEdited && canEdit && (
              <button
                type="button"
                onClick={() => {
                  if (window.confirm(`Discard your changes to ${activeFile}?`)) resetCustomFile(activeFile);
                }}
                className="underline hover:text-[#e8e8ee] cursor-pointer"
              >
                Reset
              </button>
            )}
            <span>{statusLabel}</span>
            <span>UTF-8</span>
            <span>{lineCount} lines</span>
          </div>
        </div>
      </div>
    </section>
  );
}
