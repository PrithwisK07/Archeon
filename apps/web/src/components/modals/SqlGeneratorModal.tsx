import { useState } from 'react';
import { slugName, uniqueName } from '@zero-dollar/ir-core';
import { callApi } from '../../lib/api';
import { exportedDesign } from '../../lib/exportedDesign';
import { routineError } from '../../lib/sqlCheck/routines';
import { useArchitectureStore } from '../../store/architectureStore';
import type { CustomSqlSnippet } from '@zero-dollar/ir-core';

const MAX_ATTEMPTS = 3;
const PREFIXES = { TRIGGER: 'trg', FUNCTION: 'fn', STORED_PROCEDURE: 'sp' };

export interface SqlModalState {
  isOpen: boolean;
  entityName: string;
  routineType: CustomSqlSnippet['type'];
}

interface SqlGeneratorModalProps {
  modalState: SqlModalState | null;
  onClose: () => void;
  onChangeState: (next: SqlModalState) => void;
}

export function SqlGeneratorModal({
  modalState,
  onClose,
  onChangeState,
}: SqlGeneratorModalProps) {
  const {
    present: currentIR,
    dispatch,
    addChatMessage,
    setActiveRoutineId,
  } = useArchitectureStore();

  const [sqlPrompt, setSqlPrompt] = useState('');
  const [isGeneratingSql, setIsGeneratingSql] = useState(false);
  const [error, setError] = useState<string | null>(null);

  if (!modalState?.isOpen) return null;

  const existingRoutines = (currentIR.customSql || []).filter(
    (r) => r.targetEntity === modalState.entityName
  );

  const handleGenerateSql = async () => {
    const { routineType: type, entityName } = modalState;
    if (!sqlPrompt.trim() || type === 'RAW_MIGRATION') return;
    setIsGeneratingSql(true);
    setError(null);

    try {
      const name = uniqueName(
        `${PREFIXES[type]}_${slugName(entityName || 'schema')}`,
        (currentIR.customSql ?? []).map((s) => s.name)
      );
      const routine: CustomSqlSnippet = {
        id: crypto.randomUUID(),
        name,
        targetEntity: entityName || undefined,
        type,
        sql: '',
        prompt: sqlPrompt.trim(),
      };
      // PostgreSQL has the last word. Its error goes back to the AI, which may try twice more.
      let problem: string | null = null;
      for (let attempt = 1; attempt <= MAX_ATTEMPTS; attempt++) {
        const { sql } = await callApi<{ sql: string }>('/api/v1/ai/sql', {
          body: {
            ir: exportedDesign(currentIR),
            type,
            name,
            targetEntity: routine.targetEntity,
            prompt: routine.prompt,
            refused: problem ? { sql: routine.sql, error: problem.slice(0, 2000) } : undefined,
          },
        });
        routine.sql = sql;
        problem = await routineError(currentIR, routine);
        if (!problem) break;
      }
      if (problem) {
        setError(`The AI could not write SQL that works. ${problem}`);
        return;
      }

      if (!dispatch({ action: 'ADD_CUSTOM_SQL', payload: routine }, 'SQL routine created.')) return;
      addChatMessage({ role: 'ai', content: `Created ${type.toLowerCase().replace('_', ' ')} \`${name}\`.` });
      setSqlPrompt('');
      onClose();
      setActiveRoutineId(routine.id);
    } catch (error) {
      setError(error instanceof Error ? error.message : 'Failed to generate SQL.');
    } finally {
      setIsGeneratingSql(false);
    }
  };

  return (
    <div
      onClick={onClose}
      className="fixed inset-0 bg-[#050508]/60 backdrop-blur-[3px] z-60 flex items-center justify-center select-none"
    >
      <div
        onClick={(e) => e.stopPropagation()}
        className="w-[min(500px,92vw)] bg-[#14161d] border border-white/[0.09] rounded-2xl shadow-2xl overflow-hidden"
      >
        <div className="px-[18px] py-4 border-b border-white/[0.09] flex items-center">
          <b className="text-[14px]">AI PL/pgSQL Generator</b>
          <span className="text-[11.5px] text-[#565766] ml-2 font-mono">
            {modalState.entityName || 'global'}
          </span>
          <button
            type="button"
            onClick={onClose}
            className="ml-auto w-[26px] h-[26px] rounded-full bg-white/[0.045] border border-white/[0.09] flex items-center justify-center text-[#8a8b9a] hover:text-[#e8e8ee] cursor-pointer"
          >
            ✕
          </button>
        </div>

        <div className="p-[18px] space-y-4">
          {existingRoutines.length > 0 && (
            <div className="space-y-2 max-h-36 overflow-y-auto">
              <label className="block text-[10.5px] font-mono uppercase tracking-wider text-[#8a8b9a]">
                Active Routines on {modalState.entityName} ({existingRoutines.length})
              </label>
              {existingRoutines.map((snippet) => (
                <div
                  key={snippet.id}
                  onClick={() => {
                    onClose();
                    setActiveRoutineId(snippet.id);
                  }}
                  className="p-2.5 rounded-lg bg-[#101219] border border-white/[0.08] hover:border-[#8b7ff0]/40 cursor-pointer transition-colors"
                >
                  <div className="flex items-center justify-between mb-1">
                    <span className="text-[11px] font-mono text-[#8b7ff0] font-semibold">
                      ⚡ {snippet.name}
                    </span>
                    <span className="text-[10px] font-mono text-[#565766]">View SQL →</span>
                  </div>
                  <p className="text-[12px] text-[#e8e8ee]/85 italic">
                    &ldquo;{snippet.prompt}&rdquo;
                  </p>
                </div>
              ))}
            </div>
          )}

          <div className="grid grid-cols-2 gap-3">
            <div>
              <label className="block text-[11px] text-[#8a8b9a] mb-1.5">Routine Type</label>
              <select
                value={modalState.routineType}
                onChange={(e) =>
                  onChangeState({
                    ...modalState,
                    routineType: e.target.value as CustomSqlSnippet['type'],
                  })
                }
                className="w-full bg-[#101219] border border-white/[0.09] rounded-lg px-2.5 py-2 text-[12.5px] font-mono text-[#e8e8ee] outline-none"
              >
                <option value="TRIGGER">Trigger</option>
                <option value="FUNCTION">Function</option>
                <option value="STORED_PROCEDURE">Procedure</option>
              </select>
            </div>

            <div>
              <label className="block text-[11px] text-[#8a8b9a] mb-1.5">Target Table</label>
              <select
                value={modalState.entityName}
                onChange={(e) =>
                  onChangeState({ ...modalState, entityName: e.target.value })
                }
                className="w-full bg-[#101219] border border-white/[0.09] rounded-lg px-2.5 py-2 text-[12.5px] font-mono text-[#e8e8ee] outline-none"
              >
                {currentIR.entities.map((ent) => (
                  <option key={ent.name} value={ent.name}>
                    {ent.name}
                  </option>
                ))}
              </select>
            </div>
          </div>

          <div>
            <label className="block text-[11px] text-[#8a8b9a] mb-1.5">
              Behavioral Description
            </label>
            <textarea
              value={sqlPrompt}
              onChange={(e) => setSqlPrompt(e.target.value)}
              placeholder="e.g. Log every order status change to an audit table after update…"
              className="w-full h-28 bg-[#101219] border border-white/[0.09] focus:border-[#8b7ff0]/50 rounded-lg p-3 text-[12.5px] text-[#e8e8ee] outline-none resize-none"
            />
          </div>

          {error && (
            <p role="alert" className="rounded-lg border border-[#e0708f]/25 bg-[#e0708f]/[0.08] p-2.5 text-[12px] leading-[1.5] text-[#e6a9b9] select-text">
              {error}
            </p>
          )}

          <div className="flex justify-end gap-2">
            <button
              type="button"
              onClick={onClose}
              className="px-3.5 py-2 rounded-[7px] border border-white/[0.09] bg-white/[0.045] text-[12.5px] cursor-pointer"
            >
              Cancel
            </button>
            <button
              type="button"
              onClick={handleGenerateSql}
              disabled={!sqlPrompt.trim() || isGeneratingSql}
              className="px-4 py-2 rounded-[7px] text-[12.5px] font-semibold text-[#1a1206] bg-gradient-to-br from-[#e08a3c] to-[#c9692a] disabled:opacity-50 cursor-pointer"
            >
              {isGeneratingSql ? 'Writing and testing…' : 'Generate Routine'}
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}
