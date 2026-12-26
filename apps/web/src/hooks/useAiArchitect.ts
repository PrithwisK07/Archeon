import { useState, useCallback } from 'react';
import { useReactFlow } from 'reactflow';
import type { MasterAction } from '@zero-dollar/ir-core';
import { callApi } from '../lib/api';
import { useArchitectureStore } from '../store/architectureStore';
import { ContextOrchestrator } from '../lib/contextOrchestrator';


export function useAiArchitect() {
  const [isGenerating, setIsGenerating] = useState(false);
  const { fitView } = useReactFlow();
  
  const { nodes, applySchema, addChatMessage } = useArchitectureStore();
  

  const submitPrompt = useCallback(
    async (promptText: string) => {
      if (!promptText.trim() || isGenerating) return;
      setIsGenerating(true);
      addChatMessage({ role: 'user', content: promptText });

      try {
        const state = useArchitectureStore.getState();
        const currentPresent = state.present;
        const selectedNode = nodes.find((n) => n.selected);
        
        const contextMap = ContextOrchestrator.buildAIPayload(
          currentPresent,
          promptText,
          selectedNode?.id
        );

        // Extract history and format errors as system context for the LLM
        const recentHistory = state.chatHistory.slice(-12).map((msg) => ({
          role: msg.role === 'ai' ? 'assistant' : 'user',
          content: msg.role === 'warn' 
            ? `[SYSTEM ERROR FROM PREVIOUS ACTION]: ${msg.content}` 
            : msg.content
        }));

        const data = await callApi<{ reasoning: string; actions: MasterAction[] }>(
          '/api/v1/ai/generate',
          { body: { prompt: promptText, contextMap, history: recentHistory, isVisionTask: false } }
        );

        // Applied to the latest state, and announced only once it has worked.
        const notes = applySchema(data.actions);
        addChatMessage({ role: 'ai', content: [data.reasoning, ...notes.map((n) => `- ${n}`)].join('\n') });

        setTimeout(() => fitView({ padding: 0.2, duration: 600 }), 100);
      } catch (err: any) {
        const errorMessage = err.message || 'Unknown internal conflict';
        
        // Log the EXACT hard check error to the chat so the AI can read it next time
        addChatMessage({ 
          role: 'warn', 
          content: `Action rejected by constraints: ${errorMessage}` 
        });
      } finally {
        setIsGenerating(false);
      }
    },
    [isGenerating, nodes, applySchema, addChatMessage, fitView]
  );

  return {
    isGenerating,
    submitPrompt,
  };
}