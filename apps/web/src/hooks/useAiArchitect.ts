import { useCallback, useState } from 'react';
import { useReactFlow } from 'reactflow';
import { applyActions, type LLMResponse } from '@zero-dollar/ir-core';
import { callApi } from '../lib/api';
import { exportedDesign } from '../lib/exportedDesign';
import { changedParts, removedParts } from '../lib/schemaDiff';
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
      const { present, nodes, chatHistory, addChatMessage } = useArchitectureStore.getState();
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
              content: message.content.slice(0, HISTORY_CHARACTERS),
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
        const notes = latest.applySchema(plan.actions);
        const changes = changedParts(latest.present, useArchitectureStore.getState().present);
        const applied = changes.length > 0 ? `**Applied:** ${changes.join('; ')}` : plan.actions.length > 0 && '**Applied:** nothing needed to change';
        addChatMessage({
          role: 'ai',
          content: [plan.reasoning, applied, notes.map((note) => `- ${note}`).join('\n')].filter(Boolean).join('\n\n'),
        });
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
