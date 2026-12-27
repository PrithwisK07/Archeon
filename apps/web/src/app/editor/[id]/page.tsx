'use client';

import { useState } from 'react';
import Link from 'next/link';
import { useParams } from 'next/navigation';
import dynamic from 'next/dynamic';
import { useProjectPersistence } from '../../../hooks/useProjectPersistence';
import { useArchitectureStore } from '../../../store/architectureStore';

function ArcheonLoadingScreen({ label }: { label: string }) {
  return (
    <div className="w-screen h-screen bg-[#0b0c10] text-[#e8e8ee] flex flex-col items-center justify-center gap-4 relative overflow-hidden select-none">
      <div
        className="absolute inset-0 pointer-events-none"
        style={{
          backgroundImage: 'radial-gradient(rgba(255,255,255,0.09) 1.4px, transparent 1.4px)',
          backgroundSize: '26px 26px',
        }}
      />
      <div className="relative z-10 flex flex-col items-center gap-3.5 bg-[#14161d] border border-white/[0.09] px-7 py-6 rounded-2xl shadow-[0_20px_50px_-15px_rgba(0,0,0,0.7)]">
        <div className="relative flex items-center justify-center">
          <div className="w-10 h-10 rounded-full border-2 border-[#e08a3c]/25 border-t-[#e08a3c] animate-spin" />
          <svg viewBox="0 0 24 24" fill="none" className="w-4 h-4 absolute">
            <path d="M4 12 L12 4 L20 12 L12 20 Z" stroke="#e08a3c" strokeWidth="1.8" />
            <circle cx="12" cy="12" r="2.3" fill="#e08a3c" />
          </svg>
        </div>
        <div className="flex flex-col items-center gap-1">
          <span className="text-[13px] font-semibold tracking-[0.2px]">Archeon Studio</span>
          <span className="text-[11px] text-[#8a8b9a] font-mono">{label}</span>
        </div>
      </div>
    </div>
  );
}

const DynamicCanvas = dynamic(() => import('../../../components/canvas/Canvas'), {
  ssr: false,
  loading: () => <ArcheonLoadingScreen label="Mounting schema.graph…" />,
});

function EditorMessage({ title, message, onRetry }: { title: string; message: string; onRetry?: () => void }) {
  return (
    <div className="w-screen h-screen bg-[#0b0c10] text-[#e8e8ee] flex items-center justify-center p-6">
      <div role="alert" className="max-w-md bg-[#14161d] border border-white/[0.09] rounded-2xl px-6 py-5 space-y-3">
        <h1 className="text-[15px] font-semibold">{title}</h1>
        <p className="text-[12.5px] leading-relaxed text-[#8a8b9a]">{message}</p>
        <div className="flex gap-2 pt-1">
          {onRetry && (
            <button
              type="button"
              onClick={onRetry}
              className="px-3 py-1.5 rounded-lg bg-[#e08a3c] text-[#1a1206] text-[12px] font-semibold cursor-pointer"
            >
              Try again
            </button>
          )}
          <Link
            href="/dashboard"
            className="px-3 py-1.5 rounded-lg border border-white/[0.09] text-[12px] text-[#e8e8ee]"
          >
            Back to workspaces
          </Link>
        </div>
      </div>
    </div>
  );
}

function ConflictBanner({ onReload, onKeepMine }: { onReload: () => void; onKeepMine: () => Promise<void> }) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  return (
    <div
      role="alert"
      className="fixed top-[62px] left-1/2 -translate-x-1/2 z-90 max-w-[min(620px,92vw)] bg-[#14161d] border border-[#e0708f]/40 rounded-xl px-4 py-3 shadow-2xl text-[#e8e8ee]"
    >
      <p className="text-[12.5px] font-semibold">This project was changed in another tab or device</p>
      <p className="mt-1 text-[12px] text-[#8a8b9a]">
        Your latest edits are not saved. Choose which version to keep; the other one is replaced.
      </p>
      {error && <p className="mt-1 text-[12px] text-[#e0708f]">{error}</p>}
      <div className="mt-2.5 flex gap-2">
        <button
          type="button"
          disabled={busy}
          onClick={onReload}
          className="px-3 py-1.5 rounded-lg border border-white/[0.14] text-[12px] disabled:opacity-50 cursor-pointer"
        >
          Load the saved version
        </button>
        <button
          type="button"
          disabled={busy}
          onClick={async () => {
            setBusy(true);
            setError(null);
            try {
              await onKeepMine();
            } catch (err) {
              setError(err instanceof Error ? err.message : 'Could not save.');
            } finally {
              setBusy(false);
            }
          }}
          className="px-3 py-1.5 rounded-lg bg-[#e08a3c] text-[#1a1206] text-[12px] font-semibold disabled:opacity-50 cursor-pointer"
        >
          Keep my version
        </button>
      </div>
    </div>
  );
}

export default function EditorPage() {
  const { id } = useParams<{ id: string }>();
  const { state, reload, keepMine } = useProjectPersistence(id);
  const syncStatus = useArchitectureStore((s) => s.syncStatus);

  if (state.phase === 'loading') return <ArcheonLoadingScreen label="Hydrating workspace state…" />;
  if (state.phase === 'error') {
    return (
      <EditorMessage
        title={state.kind === 'not-found' ? 'Project not found' : 'Project could not be loaded'}
        message={state.message}
        onRetry={state.kind === 'failed' ? reload : undefined}
      />
    );
  }
  return (
    <>
      <DynamicCanvas />
      {syncStatus === 'conflict' && <ConflictBanner onReload={reload} onKeepMine={keepMine} />}
    </>
  );
}
