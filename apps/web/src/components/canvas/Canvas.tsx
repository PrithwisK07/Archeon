'use client';

import { useState, useMemo, useCallback, useEffect } from 'react';
import { useParams } from 'next/navigation';
import ReactFlow, {
  Background,
  BackgroundVariant,
  useReactFlow,
  Connection,
  ReactFlowProvider,
  type Node,
} from 'reactflow';
// @ts-ignore
import 'reactflow/dist/style.css';
import { useArchitectureStore } from '../../store/architectureStore';
import { useLiveStore } from '../../store/liveStore';
import { liveChannel } from '../../lib/collab/liveChannel';
import type { UINodeData } from '../../lib/reactFlowAdapter';
import { connectColumns } from '../../lib/connectColumns';
import { newTableAction } from '../../lib/newTable';
import { ReactFlowAdapter } from '../../lib/reactFlowAdapter';
import { useCanvasShortcuts } from '../../hooks/useCanvasShortcuts';
import { useAiArchitect } from '../../hooks/useAiArchitect';
import { LiveCursors } from '../collab/LiveCursors';
import { ShareDialog } from '../collab/ShareDialog';
import { EntityNode } from './EntityNode';
import { RelationEdge } from './RelationEdge';
import { StudioTopbar } from './StudioTopbar';
import { SchemaExplorer } from './SchemaExplorer';
import { Toolbar } from './Toolbar';
import { StickyNotesLayer } from './StickyNotesLayer';
import { ChatConsole } from './ChatConsole';
import { EditorPanel } from '../editor/EditorPanel';
import { TableDataView } from '../views/TableDataView';
import { ApiPlaygroundView } from '../views/ApiPlaygroundView';
import { SqlRoutineView } from '../views/SqlRoutineView';
import { SqlGeneratorModal, SqlModalState } from '../modals/SqlGeneratorModal';
import { GitHubExportModal } from '../modals/GitHubExportModal';

const nodeTypes = { entityNode: EntityNode };
const edgeTypes = { relationEdge: RelationEdge };

const positionsOf = (dragged: Node<UINodeData>[]) =>
  Object.fromEntries(dragged.map((node) => [node.data.entity.id!, node.position]));

function CanvasInner() {
  const { id: projectId } = useParams<{ id: string }>();
  const {
    present: currentIR,
    nodes,
    onNodesChange,
    dispatch,
    isCopilotOpen,
    setIsCopilotOpen,
    closeInspector,
    activeRoutineId,
    setActiveRoutineId,
    activeTableName,
    setActiveTableName,
    isApiPlaygroundOpen,
    canvasMode,
    toastMessage,
    canEdit,
    moveTables,
    showToast,
  } = useArchitectureStore();

  const { setCenter, getNode, screenToFlowPosition, getZoom } = useReactFlow();
  const [isShareOpen, setIsShareOpen] = useState(false);

  // Attach custom hooks
  useCanvasShortcuts();
  const { submitPrompt, isGenerating } = useAiArchitect();

  const [isCodeOpen, setIsCodeOpen] = useState(false);
  const [isExporting, setIsExporting] = useState(false);
  const [isExportModalOpen, setIsExportModalOpen] = useState(false);
  const [sqlModal, setSqlModal] = useState<SqlModalState | null>(null);

  useEffect(() => {
    const handleOpenSql = (e: any) => {
      if (!useArchitectureStore.getState().canEdit) return;
      setSqlModal({
        isOpen: true,
        entityName: e.detail?.entityName || currentIR.entities[0]?.name || '',
        routineType: e.detail?.defaultType || 'TRIGGER',
      });
    };
    window.addEventListener('open-sql-assistant', handleOpenSql);
    return () => window.removeEventListener('open-sql-assistant', handleOpenSql);
  }, [currentIR.entities]);

  const edges = useMemo(() => ReactFlowAdapter.generateEdges(currentIR), [currentIR]);

  const isValidConnection = useCallback(
    (connection: Connection) => {
      if (!connection.source || !connection.target) return false;
      if (connection.source === connection.target && connection.sourceHandle === connection.targetHandle) return false;
      return !edges.some(
        (e) =>
          e.source === connection.source &&
          e.target === connection.target &&
          e.sourceHandle === connection.sourceHandle &&
          e.targetHandle === connection.targetHandle
      );
    },
    [edges]
  );

  const onConnect = useCallback(
    (params: Connection) => {
      if (!params.source || !params.target) return;
      const sourceField = params.sourceHandle?.replace(/^source-/, '');
      const targetField = params.targetHandle?.replace(/^target-/, '');
      dispatch(
        connectColumns(currentIR, params.source, sourceField, params.target, targetField),
        'Relationship connected.'
      );
    },
    [currentIR, dispatch]
  );

  const handleAddTable = () => {
    dispatch((ir) => [newTableAction(ir)], 'New table added. Describe its fields to Copilot to fill it in.');
  };

  const handleJumpToGraphNode = (tableName: string) => {
    setActiveTableName(null);
    setActiveRoutineId(null);
    setTimeout(() => {
      const node = getNode(tableName);
      if (node) {
        setCenter(node.position.x + 120, node.position.y + 100, { zoom: 1.05, duration: 400 });
      }
    }, 60);
  };

  // Others see which table is selected here, and where the pointer is.
  const selectedId = nodes.find((node) => node.selected)?.data.entity.id ?? null;
  useEffect(() => liveChannel()?.setPresence({ selected: selectedId }), [selectedId]);
  useEffect(() => liveChannel()?.setPresence({ asking: isGenerating }), [isGenerating]);

  const isCanvasShown = !isApiPlaygroundOpen && !activeTableName && !activeRoutineId && !isCodeOpen;
  useEffect(() => {
    if (!isCanvasShown) liveChannel()?.setCursor(null);
  }, [isCanvasShown]);

  const handleFindPerson = (clientId: string) => {
    const { cursors, peers } = useLiveStore.getState();
    const table = nodes.find((node) => node.data.entity.id === peers[clientId]?.selected);
    const at = cursors[clientId] ?? table?.position;
    if (!at) return showToast('They are not on the canvas right now.');
    setIsCodeOpen(false);
    setActiveTableName(null);
    setActiveRoutineId(null);
    setTimeout(() => setCenter(at.x, at.y, { zoom: getZoom(), duration: 400 }), 60);
  };

  const activeRoutine = activeRoutineId ? currentIR.customSql?.find((r) => r.id === activeRoutineId) || null : null;
  const activeTableEntity = activeTableName ? currentIR.entities.find((e) => e.name === activeTableName) || null : null;

  return (
    <div className="flex flex-col h-screen w-screen bg-[#0b0c10] text-[#e8e8ee] overflow-hidden select-none">
      <StudioTopbar
        isCodeOpen={isCodeOpen}
        onToggleCode={() => {
          const next = !isCodeOpen;
          setIsCodeOpen(next);
          if (next) {
            setIsCopilotOpen(false);
            closeInspector();
          }
        }}
        onToggleCopilot={() => {
          const next = !isCopilotOpen;
          setIsCopilotOpen(next);
          if (next) setIsCodeOpen(false);
        }}
        onExportGitHub={() => setIsExportModalOpen(true)}
        isExporting={isExporting}
        onShare={() => setIsShareOpen(true)}
        onFindPerson={handleFindPerson}
      />

      <div className="relative flex-1 flex overflow-hidden w-full">
        <SchemaExplorer />

        <div className="relative flex-1 min-w-0 h-full overflow-hidden bg-[#0b0c10]">
          {isApiPlaygroundOpen ? (
            <ApiPlaygroundView />
          ) : activeTableEntity ? (
            <TableDataView entity={activeTableEntity} onJumpToGraph={handleJumpToGraphNode} />
          ) : activeRoutine ? (
            <SqlRoutineView routine={activeRoutine} onJumpToTable={handleJumpToGraphNode} />
          ) : (
            <div
              className="absolute inset-0"
              onPointerMove={(e) => liveChannel()?.setCursor(screenToFlowPosition({ x: e.clientX, y: e.clientY }))}
              onPointerLeave={() => liveChannel()?.setCursor(null)}
            >
              <Toolbar />
              <ReactFlow
                nodes={nodes}
                edges={edges}
                onNodesChange={onNodesChange}
                onConnect={onConnect}
                onNodeDrag={(_, __, dragged) => liveChannel()?.setDrag(positionsOf(dragged))}
                onNodeDragStop={(_, __, dragged) => {
                  liveChannel()?.setDrag(null);
                  try {
                    moveTables(positionsOf(dragged));
                  } catch (error) {
                    showToast(error instanceof Error ? error.message : 'The table could not be moved.');
                  }
                }}
                nodesConnectable={canEdit}
                isValidConnection={isValidConnection}
                onPaneClick={() => closeInspector()}
                nodeTypes={nodeTypes}
                edgeTypes={edgeTypes}
                panOnDrag={canvasMode === 'pan'}
                nodesDraggable={canEdit && canvasMode === 'select'}
                elementsSelectable={canvasMode === 'select'}
                deleteKeyCode={null}
                fitView
                fitViewOptions={{ maxZoom: 1, padding: 0.2 }}
                proOptions={{ hideAttribution: true }}
                minZoom={0.35}
                maxZoom={1.8}
                className={`bg-[#0b0c10] ${
                  canvasMode === 'select' ? '[&_.react-flow__pane]:!cursor-default' : '[&_.react-flow__pane]:!cursor-grab active:[&_.react-flow__pane]:!cursor-grabbing'
                }`}
              >
                <Background variant={BackgroundVariant.Dots} gap={26} size={2.25} color="rgba(255, 255, 255, 0.09)" />
              </ReactFlow>
              <StickyNotesLayer onAddTable={handleAddTable} />
              <LiveCursors />
            </div>
          )}

          <ChatConsole onSumbit={submitPrompt} isThinking={isGenerating} />
          {isCodeOpen && <EditorPanel onClose={() => setIsCodeOpen(false)} />}
        </div>
      </div>

      {isShareOpen && <ShareDialog projectId={projectId} onClose={() => setIsShareOpen(false)} />}
      <SqlGeneratorModal modalState={sqlModal} onClose={() => setSqlModal(null)} onChangeState={setSqlModal} />
      <GitHubExportModal isOpen={isExportModalOpen} onClose={() => setIsExportModalOpen(false)} isExporting={isExporting} setIsExporting={setIsExporting} />

      <div className={`fixed bottom-6 left-1/2 -translate-x-1/2 z-80 bg-[#14161d] border border-[#e08a3c]/35 rounded-[10px] px-4 py-[11px] text-[12.5px] flex items-center gap-[9px] shadow-[0_20px_45px_-15px_rgba(0,0,0,0.6)] transition-all duration-200 pointer-events-none ${toastMessage ? 'opacity-100 translate-y-0' : 'opacity-0 translate-y-5'}`}>
        <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" className="w-[15px] h-[15px] text-[#8fbf6b] flex-none"><path d="M20 6L9 17l-5-5" /></svg>
        <span>{toastMessage}</span>
      </div>
    </div>
  );
}

export default function Canvas() {
  return (
    <ReactFlowProvider>
      <CanvasInner />
    </ReactFlowProvider>
  );
}
