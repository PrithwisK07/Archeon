import ReactMarkdown from 'react-markdown';
import remarkGfm from 'remark-gfm';
import { useState, useRef, useEffect, useMemo } from 'react';
import { findRequiredCycles, validateIR } from '@zero-dollar/ir-core';
import { NameBadge } from '../collab/NameBadge';
import { useAskingPeople } from '../../hooks/usePeople';
import { useArchitectureStore } from '../../store/architectureStore';

export interface CopilotDrawerProps {
  onSubmit: (prompt: string) => Promise<void>;
  isThinking: boolean;
}

export function CopilotDrawer({ onSubmit, isThinking }: CopilotDrawerProps) {
  const [input, setInput] = useState('');
  const { present, chatHistory, isCopilotOpen, setIsCopilotOpen, me, people, canEdit } = useArchitectureStore();
  const asking = useAskingPeople();
  const isShared = people.length > 1;
  const copilotBodyRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (isCopilotOpen && copilotBodyRef.current) {
      copilotBodyRef.current.scrollTo({
        top: copilotBodyRef.current.scrollHeight,
        behavior: 'smooth',
      });
    }
  }, [chatHistory, isCopilotOpen, isThinking, asking.length]);

  const handleSend = () => {
    const trimmed = input.trim();
    if (!trimmed || isThinking) return;
    setInput('');
    onSubmit(trimmed);
  };

  const [firstProblem, ...otherProblems] = useMemo(
    () => [
      ...validateIR(present).map((issue) => issue.message),
      ...findRequiredCycles(present).map(
        (cycle) => `${[...cycle, cycle[0]].join(' → ')} require each other, so no first row can be added.`
      ),
    ],
    [present]
  );
  const tableCount = present.entities.length;
  const relationCount = present.relations.length;
  const statusFieldCandidate = present.entities
    .flatMap((e) => e.fields.map((f) => ({ entity: e.name, field: f })))
    .find(
      (item) =>
        (item.field.name === 'status' || item.field.name === 'role') &&
        item.field.defaultValue === undefined
    );

  return (
    <div
      className={`absolute top-0 right-0 w-[450px] h-full z-30 bg-[#14161d] border-l border-white/[0.09] flex flex-col transition-transform duration-250 ease-[cubic-bezier(0.2,0.8,0.2,1)] ${
        isCopilotOpen
          ? 'translate-x-0 pointer-events-auto'
          : 'translate-x-full pointer-events-none'
      }`}
    >
      <div className="px-4 py-3.5 border-b border-white/[0.09] flex items-center gap-[9px]">
        <svg
          viewBox="0 0 24 24"
          fill="none"
          stroke="currentColor"
          strokeWidth="1.6"
          className="w-4 h-4 text-[#8b7ff0]"
        >
          <path d="M12 3v3M12 18v3M3 12h3M18 12h3M6 6l2 2M16 16l2 2M18 6l-2 2M8 16l-2 2" />
          <circle cx="12" cy="12" r="3.5" />
        </svg>
        <b className="text-[13px] font-semibold">Copilot</b>
        <span className="text-[11px] text-[#565766] ml-auto">
          {isThinking || asking.length > 0 ? 'synthesizing patch…' : 'watching your graph'}
        </span>
        <button
          type="button"
          onClick={() => setIsCopilotOpen(false)}
          className="w-6 h-6 rounded-full text-[#8a8b9a] hover:text-[#e8e8ee] hover:bg-white/[0.05] flex items-center justify-center text-xs cursor-pointer"
        >
          ✕
        </button>
      </div>

      <div
        ref={copilotBodyRef}
        className="flex-1 overflow-y-auto px-4 py-3.5 flex flex-col gap-3"
      >
        <div className="text-[12.5px] leading-[1.5] max-w-[92%] px-[11px] py-[9px] rounded-[10px] bg-[#8b7ff0]/10 border border-[#8b7ff0]/20 self-start">
          <b className="text-[#8b7ff0]">Copilot</b>
          <br />
          Scanned schema.graph — {tableCount} {tableCount === 1 ? 'table' : 'tables'},{' '}
          {relationCount} {relationCount === 1 ? 'relationship' : 'relationships'}.{' '}
          {firstProblem
            ? `${firstProblem}${otherProblems.length > 0 ? ` (and ${otherProblems.length} more)` : ''}`
            : 'No problems found.'}
        </div>

        {statusFieldCandidate && (
          <div className="text-[12.5px] leading-[1.5] max-w-[92%] px-[11px] py-[9px] rounded-[10px] bg-[#e08a3c]/[0.08] border border-[#e08a3c]/25 self-start">
            <b className="text-[#e08a3c]">Heads up</b>
            <br />
            <code className="font-mono text-[11.5px]">
              {statusFieldCandidate.entity}.{statusFieldCandidate.field.name}
            </code>{' '}
            has no default constraint. Ask me to set a default or constrain it!
          </div>
        )}

        {chatHistory.map((msg) => (
          <div
            key={msg.id}
            className={`text-[12.5px] leading-[1.5] max-w-[92%] px-[11px] py-[9px] rounded-[10px] break-words ${
              msg.role === 'user'
                ? `bg-white/[0.045] border border-white/[0.09] text-[#e8e8ee] ${!msg.author || msg.author.id === me?.id ? 'self-end' : 'self-start'}`
                : msg.role === 'warn'
                ? 'bg-[#e08a3c]/[0.08] border border-[#e08a3c]/25 self-start'
                : 'bg-[#8b7ff0]/10 border border-[#8b7ff0]/20 self-start'
            }`}
          >
            <span className="flex items-center gap-1.5">
              {msg.role !== 'user' && (
                <b className={msg.role === 'warn' ? 'text-[#e08a3c]' : 'text-[#8b7ff0]'}>
                  {msg.role === 'warn' ? 'Heads up' : 'Copilot'}
                </b>
              )}
              {msg.role === 'user' && !(isShared && msg.author) && <b className="text-[#8a8b9a]">You</b>}
              {isShared && msg.author && (
                <>
                  {msg.role !== 'user' && <span className="text-[11px] text-[#8a8b9a]">to</span>}
                  <NameBadge person={msg.author}>{msg.author.id === me?.id && ' (you)'}</NameBadge>
                </>
              )}
            </span>
            <div className="mt-1.5 max-w-none text-[12.5px] leading-[1.55] text-[#dedee7] [&>*:first-child]:mt-0 [&>*:last-child]:mb-0">
              <ReactMarkdown
                remarkPlugins={[remarkGfm]}
                components={{
                  h1: ({ children }) => (
                    <h1 className="mt-4 mb-2 text-[16px] font-semibold leading-tight text-[#f1efff]">
                      {children}
                    </h1>
                  ),
                  h2: ({ children }) => (
                    <h2 className="mt-4 mb-2 text-[14px] font-semibold leading-tight text-[#f1efff]">
                      {children}
                    </h2>
                  ),
                  h3: ({ children }) => (
                    <h3 className="mt-3 mb-1.5 text-[13px] font-semibold text-[#f1efff]">
                      {children}
                    </h3>
                  ),
                  p: ({ children }) => <p className="my-2">{children}</p>,
                  ul: ({ children }) => (
                    <ul className="my-2 list-disc space-y-1 pl-5">{children}</ul>
                  ),
                  ol: ({ children }) => (
                    <ol className="my-2 list-decimal space-y-1 pl-5">{children}</ol>
                  ),
                  li: ({ children }) => <li className="pl-1">{children}</li>,
                  strong: ({ children }) => (
                    <strong className="font-semibold text-[#f1efff]">{children}</strong>
                  ),
                  a: ({ children, href }) => (
                    <a
                      href={href}
                      target="_blank"
                      rel="noreferrer"
                      className="text-[#aaa2ff] underline decoration-[#8b7ff0]/50 underline-offset-2 hover:text-[#c0baff]"
                    >
                      {children}
                    </a>
                  ),
                  blockquote: ({ children }) => (
                    <blockquote className="my-2 border-l-2 border-[#8b7ff0]/60 pl-3 text-[#aaaab8]">
                      {children}
                    </blockquote>
                  ),
                  code: ({ children, className }) => (
                    <code
                      className={
                        className
                          ? 'font-mono text-[11px] text-[#c5bfff]'
                          : 'rounded bg-white/[0.07] px-1 py-0.5 font-mono text-[11px] text-[#c5bfff]'
                      }
                    >
                      {children}
                    </code>
                  ),
                  pre: ({ children }) => (
                    <pre className="my-2 max-w-full overflow-x-auto rounded-lg border border-white/[0.09] bg-[#0b0c10] p-3 text-[11px] leading-[1.55]">
                      {children}
                    </pre>
                  ),
                  hr: () => <hr className="my-3 border-white/[0.09]" />,
                  table: ({ children }) => (
                    <div className="my-2 max-w-full overflow-x-auto">
                      <table className="w-full border-collapse text-left text-[11px]">{children}</table>
                    </div>
                  ),
                  th: ({ children }) => (
                    <th className="border border-white/[0.1] bg-white/[0.05] px-2 py-1.5 font-semibold text-[#f1efff]">
                      {children}
                    </th>
                  ),
                  td: ({ children }) => (
                    <td className="border border-white/[0.1] px-2 py-1.5 align-top text-[#c8c8d2]">
                      {children}
                    </td>
                  ),
                }}
              >
                {msg.content}
              </ReactMarkdown>
            </div>
          </div>
        ))}

        {asking.map((person) => (
          <div
            key={person.id}
            role="status"
            className="flex items-center gap-2 self-start rounded-[10px] border border-[#8b7ff0]/20 bg-[#8b7ff0]/10 px-[11px] py-[9px] text-[12.5px] text-[#8a8b9a]"
          >
            <span className="h-3 w-3 flex-none animate-spin rounded-full border-2 border-[#8b7ff0] border-t-transparent" />
            <NameBadge person={person} /> is asking Copilot…
          </div>
        ))}

        {isThinking && (
          <div className="text-[12.5px] leading-[1.5] max-w-[92%] px-[11px] py-[9px] rounded-[10px] bg-[#8b7ff0]/10 border border-[#8b7ff0]/20 self-start flex items-center gap-2 text-[#8a8b9a]">
            <div className="w-3 h-3 border-2 border-[#8b7ff0] border-t-transparent rounded-full animate-spin" />
            Applying topological changes…
          </div>
        )}
      </div>

      <div className="border-t border-white/[0.09] p-2.5 flex gap-2">
        <input
          type="text"
          value={input}
          onChange={(e) => setInput(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Enter') {
              e.preventDefault();
              handleSend();
            }
          }}
          disabled={isThinking || !canEdit}
          placeholder={canEdit ? 'Ask copilot to change the schema…' : 'You have view-only access'}
          className="flex-1 h-[44px] bg-[#101219] border border-white/[0.09] focus:border-[#8b7ff0]/50 rounded-lg px-2.5 py-3 text-[#e8e8ee] text-[12.5px] outline-none disabled:opacity-50"
        />
        <button
          type="button"
          onClick={handleSend}
          disabled={!input.trim() || isThinking}
          className="w-[34px] rounded-lg bg-[#8b7ff0] hover:brightness-110 disabled:opacity-40 flex items-center justify-center shrink-0 cursor-pointer"
        >
          <svg
            viewBox="0 0 24 24"
            fill="none"
            stroke="#0e0a1f"
            strokeWidth="2"
            className="w-[15px] h-[15px]"
          >
            <path d="M4 12l16-7-6 16-2-7-8-2z" />
          </svg>
        </button>
      </div>
    </div>
  );
}
