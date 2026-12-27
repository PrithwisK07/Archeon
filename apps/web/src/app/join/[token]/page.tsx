'use client';

import { useEffect, useState } from 'react';
import { useParams, useRouter } from 'next/navigation';
import { LoadingScreen, MessageScreen } from '../../../components/FullScreen';
import { joinProject } from '../../../lib/collab/projectApi';

/** Where share links lead. The middleware has already asked for sign-in. */
export default function JoinPage() {
  const { token } = useParams<{ token: string }>();
  const router = useRouter();
  const [problem, setProblem] = useState<{ message: string; canRetry: boolean } | null>(null);
  const [attempt, setAttempt] = useState(0);

  useEffect(() => {
    let active = true;
    setProblem(null);
    joinProject(token)
      .then((projectId) => {
        if (!active) return;
        if (projectId) router.replace(`/editor/${projectId}`);
        else setProblem({ message: 'The owner turned this link off or replaced it. Ask them for a new one.', canRetry: false });
      })
      .catch((error) => active && setProblem({ message: error instanceof Error ? error.message : 'Could not join.', canRetry: true }));
    return () => {
      active = false;
    };
  }, [token, router, attempt]);

  if (!problem) return <LoadingScreen label="Joining project…" />;
  return (
    <MessageScreen
      title="This link does not work"
      message={problem.message}
      onRetry={problem.canRetry ? () => setAttempt((n) => n + 1) : undefined}
    />
  );
}
