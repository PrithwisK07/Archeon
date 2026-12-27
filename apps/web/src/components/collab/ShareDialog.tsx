import { useCallback, useEffect, useState } from 'react';
import { useRouter } from 'next/navigation';
import { getAccess, getShareLinks, setMemberRole, setShareLink, type LinkRole } from '../../lib/collab/projectApi';
import { personColor, initials } from '../../lib/collab/personColor';
import { useOnlinePeople } from '../../hooks/usePeople';
import { useArchitectureStore } from '../../store/architectureStore';

const LINKS: { role: LinkRole; title: string; description: string }[] = [
  { role: 'viewer', title: 'View link', description: 'Can see the project and everyone’s cursors, live.' },
  { role: 'editor', title: 'Edit link', description: 'Can also change the design, code and data, and use Copilot.' },
];
const buttonClass =
  'rounded-lg border border-white/[0.12] px-2.5 py-1.5 text-[12px] font-medium text-[#e8e8ee] transition-colors hover:bg-white/[0.06] disabled:opacity-50 cursor-pointer';

const linkUrl = (token: string) => `${window.location.origin}/join/${token}`;

export function ShareDialog({ projectId, onClose }: { projectId: string; onClose: () => void }) {
  const { people, me, setAccess, showToast } = useArchitectureStore();
  const online = new Set(useOnlinePeople().map((o) => o.person.id));
  const router = useRouter();
  const isOwner = me?.role === 'owner';
  const [links, setLinks] = useState<Partial<Record<LinkRole, string>> | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [copied, setCopied] = useState<LinkRole | null>(null);

  const attempt = useCallback(async (action: () => Promise<void>) => {
    setBusy(true);
    setError(null);
    try {
      await action();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'That did not work. Please try again.');
    } finally {
      setBusy(false);
    }
  }, []);

  useEffect(() => {
    if (isOwner) void attempt(async () => setLinks(await getShareLinks(projectId)));
  }, [isOwner, projectId, attempt]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => e.key === 'Escape' && onClose();
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onClose]);

  const changeLink = (role: LinkRole, action: 'on' | 'off' | 'new') =>
    attempt(async () => {
      const token = await setShareLink(projectId, role, action);
      setLinks((current) => ({ ...current, [role]: token ?? undefined }));
    });

  const copy = (role: LinkRole, token: string) =>
    attempt(async () => {
      try {
        await navigator.clipboard.writeText(linkUrl(token));
      } catch {
        throw new Error('Your browser did not allow copying. Select the link and copy it yourself.');
      }
      setCopied(role);
      setTimeout(() => setCopied(null), 1800);
    });

  const changeMember = (userId: string, role: LinkRole | null) =>
    attempt(async () => {
      await setMemberRole(projectId, userId, role);
      if (userId === me?.id) return router.push('/dashboard');
      const access = await getAccess(projectId);
      if (access && me) setAccess(access.people, me);
    });

  return (
    <div onClick={onClose} className="fixed inset-0 z-100 flex items-center justify-center bg-[#050508]/60 p-4 backdrop-blur-[3px]">
      <div
        role="dialog"
        aria-modal="true"
        aria-label="Share this project"
        onClick={(e) => e.stopPropagation()}
        className="flex max-h-[88vh] w-[min(500px,94vw)] flex-col overflow-hidden rounded-2xl border border-white/[0.09] bg-[#14161d] text-[#e8e8ee] shadow-2xl"
      >
        <div className="flex items-center border-b border-white/[0.09] px-[18px] py-4">
          <h2 className="text-[14px] font-semibold">Share this project</h2>
          <button type="button" onClick={onClose} aria-label="Close" className="ml-auto text-[#8a8b9a] hover:text-[#e8e8ee] cursor-pointer">
            ✕
          </button>
        </div>

        <div className="space-y-4 overflow-y-auto p-[18px]">
          {isOwner && (
            <div className="space-y-2.5">
              {LINKS.map(({ role, title, description }) => {
                const token = links?.[role];
                return (
                  <div key={role} className="rounded-xl border border-white/[0.09] bg-white/[0.02] p-3">
                    <div className="flex items-start gap-3">
                      <div className="min-w-0 flex-1">
                        <p className="text-[12.5px] font-medium">{title}</p>
                        <p className="mt-0.5 text-[11.5px] leading-[1.5] text-[#8a8b9a]">{description}</p>
                      </div>
                      <button
                        type="button"
                        role="switch"
                        aria-checked={Boolean(token)}
                        aria-label={title}
                        disabled={busy || !links}
                        onClick={() => void changeLink(role, token ? 'off' : 'on')}
                        className={`relative mt-0.5 h-5 w-9 flex-none rounded-full transition-colors disabled:opacity-50 cursor-pointer ${token ? 'bg-[#e08a3c]' : 'bg-white/[0.14]'}`}
                      >
                        <span className={`absolute left-0.5 top-0.5 h-4 w-4 rounded-full bg-white transition-transform ${token ? 'translate-x-4' : ''}`} />
                      </button>
                    </div>
                    {token && (
                      <div className="mt-2.5 flex gap-2">
                        <input
                          readOnly
                          aria-label={`${title} address`}
                          value={linkUrl(token)}
                          onFocus={(e) => e.currentTarget.select()}
                          className="min-w-0 flex-1 truncate rounded-lg border border-white/[0.09] bg-[#0b0c10] px-2.5 py-1.5 font-mono text-[11px] text-[#c9cad1] outline-none"
                        />
                        <button type="button" disabled={busy} onClick={() => void copy(role, token)} className={buttonClass}>
                          {copied === role ? 'Copied' : 'Copy'}
                        </button>
                        <button
                          type="button"
                          disabled={busy}
                          onClick={() => {
                            if (window.confirm('Replace this link? The old one stops working. People who already joined keep their access.')) {
                              void changeLink(role, 'new');
                            }
                          }}
                          className={buttonClass}
                        >
                          Replace
                        </button>
                      </div>
                    )}
                  </div>
                );
              })}
              <p className="text-[11px] leading-[1.5] text-[#6d6e7d]">
                People sign in before they join. Turning a link off keeps out new people; remove members below.
              </p>
            </div>
          )}

          <ul className="space-y-0.5" aria-label="People with access">
            {people.map((person) => (
              <li key={person.id} className="flex items-center gap-2.5 rounded-lg px-1 py-1.5">
                <span
                  className="flex h-7 w-7 flex-none items-center justify-center rounded-full text-[10.5px] font-bold text-[#12131a]"
                  style={{ backgroundColor: personColor(person.color) }}
                >
                  {initials(person.name)}
                </span>
                <span className="min-w-0 flex-1 truncate text-[12.5px]">
                  {person.name}
                  {person.id === me?.id && <span className="text-[#8a8b9a]"> (you)</span>}
                  {online.has(person.id) && <span className="ml-2 text-[11px] text-[#8fbf6b]">online</span>}
                </span>
                {isOwner && person.role !== 'owner' ? (
                  <>
                    <select
                      aria-label={`Access for ${person.name}`}
                      value={person.role}
                      disabled={busy}
                      onChange={(e) => void changeMember(person.id, e.target.value as LinkRole)}
                      className="rounded-lg border border-white/[0.12] bg-[#0b0c10] px-2 py-1 text-[12px] outline-none cursor-pointer"
                    >
                      <option value="viewer">Can view</option>
                      <option value="editor">Can edit</option>
                    </select>
                    <button
                      type="button"
                      disabled={busy}
                      onClick={() => window.confirm(`Remove ${person.name} from this project?`) && void changeMember(person.id, null)}
                      className="text-[12px] text-[#e0708f] hover:underline disabled:opacity-50 cursor-pointer"
                    >
                      Remove
                    </button>
                  </>
                ) : person.id === me?.id && person.role !== 'owner' ? (
                  <button
                    type="button"
                    disabled={busy}
                    onClick={() => window.confirm('Leave this project? You need a new link to come back.') && void changeMember(person.id, null)}
                    className="text-[12px] text-[#e0708f] hover:underline disabled:opacity-50 cursor-pointer"
                  >
                    Leave
                  </button>
                ) : (
                  <span className="text-[12px] text-[#8a8b9a]">{{ owner: 'Owner', editor: 'Can edit', viewer: 'Can view' }[person.role]}</span>
                )}
              </li>
            ))}
          </ul>
          {!isOwner && <p className="text-[11.5px] text-[#8a8b9a]">Only the owner can create links and change access.</p>}
          {error && (
            <p role="alert" className="text-[12px] text-[#e0708f]">
              {error}
            </p>
          )}
        </div>
      </div>
    </div>
  );
}
