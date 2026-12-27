'use client';

import { useParams } from 'next/navigation';
import dynamic from 'next/dynamic';
import { LoadingScreen, MessageScreen } from '../../../components/FullScreen';
import { useProjectSession } from '../../../hooks/useProjectSession';

const DynamicCanvas = dynamic(() => import('../../../components/canvas/Canvas'), {
  ssr: false,
  loading: () => <LoadingScreen label="Mounting schema.graph…" />,
});

export default function EditorPage() {
  const { id } = useParams<{ id: string }>();
  const { state, retry } = useProjectSession(id);

  if (state.phase === 'loading') return <LoadingScreen label="Hydrating workspace state…" />;
  if (state.phase === 'error') {
    return (
      <MessageScreen
        title={state.kind === 'no-access' ? 'You can’t open this project' : 'Project could not be loaded'}
        message={state.message}
        onRetry={state.kind === 'failed' ? retry : undefined}
      />
    );
  }
  return <DynamicCanvas />;
}
