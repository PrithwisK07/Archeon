import { useCallback, useState } from 'react';
import { useReactFlow } from 'reactflow';
import { applyActions, type LLMResponse } from '@zero-dollar/ir-core';
import { callApi } from '../lib/api';
import { exportedDesign } from '../lib/exportedDesign';
import { liveChannel } from '../lib/collab/liveChannel';
import { carryRows } from '../lib/sampleData';
import { changedParts, changedTableIds, removedParts } from '../lib/schemaDiff';
import { withDesign } from '../store/projectDocument';
import { signMessage } from '../store/slices/createProjectSlice';
import { useArchitectureStore } from '../store/architectureStore';

const HISTORY_MESSAGES = 12;
const HISTORY_CHARACTERS = 2000;
const ROLES = { user: 'user', ai: 'assistant', warn: 'refused' } as const;

export function useAiArchitect() {
  const [isGenerating, setIsGenerating] = useState(false);
  const { fitView } = useReactFlow();

  const submitPrompt = useCallback(
    async (text: string) => {
      const prompt = text.trim();
      if (!prompt || isGenerating) return;
      const { present, nodes, chatHistory, addChatMessage, canEdit } = useArchitectureStore.getState();
      if (!canEdit) return;
      setIsGenerating(true);
      addChatMessage({ role: 'user', content: prompt });

      try {
        const plan = await callApi<LLMResponse>('/api/v1/ai/generate', {
          body: {
            ir: exportedDesign(present),
            prompt,
            selectedTable: nodes.find((node) => node.selected)?.id,
            history: chatHistory.slice(-HISTORY_MESSAGES).map((message) => ({
              role: ROLES[message.role],
              // With several people, "make that one unique too" depends on who said what.
              content: `${message.role === 'user' && message.author ? `${message.author.name}: ` : ''}${message.content}`.slice(0, HISTORY_CHARACTERS),
            })),
          },
        });

        // The user may have edited meanwhile, so the plan is checked again against what is there now.
        const latest = useArchitectureStore.getState();
        const removed = removedParts(latest.present, applyActions(latest.present, plan.actions).ir);
        if (removed.length > 0 && !window.confirm(`The AI wants to delete:\n\n${removed.join('\n')}\n\nContinue?`)) {
          addChatMessage({ role: 'warn', content: `You declined deleting ${removed.join(', ')}. Nothing was changed.` });
          return;
        }
        // The change and the message about it are one edit: if the change can't be kept because
        // someone else was first, nobody is told that it was applied.
        latest.change((document) => {
          const { ir, notes } = applyActions(document.ir, plan.actions);
          const next = plan.actions.length > 0 ? withDesign(document, carryRows(ir)) : document;
          const changes = changedParts(document.ir, next.ir);
          const applied = changes.length > 0 ? `**Applied:** ${changes.join('; ')}` : plan.actions.length > 0 && '**Applied:** nothing needed to change';
          const content = [plan.reasoning, applied, notes.map((note) => `- ${note}`).join('\n')].filter(Boolean).join('\n\n');
          return { ...next, chat: [...next.chat, signMessage({ role: 'ai', content }, latest.me)] };
        }, { undoable: plan.actions.length > 0 });
        liveChannel()?.markCopilotChanges(changedTableIds(latest.present, useArchitectureStore.getState().present));
        if (plan.actions.length > 0) setTimeout(() => fitView({ padding: 0.2, duration: 600 }), 100);
      } catch (error) {
        addChatMessage({ role: 'warn', content: error instanceof Error ? error.message : 'Something went wrong. Nothing was changed.' });
      } finally {
        setIsGenerating(false);
      }
    },
    [isGenerating, fitView]
  );

  return { isGenerating, submitPrompt };
}
