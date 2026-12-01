'use client';

import * as Dialog from '@radix-ui/react-dialog';
import { Command } from 'cmdk';
import { FileText, Search, UserRound } from 'lucide-react';
import { useRouter } from 'next/navigation';
import { useEffect, useState } from 'react';
import { api } from '@/lib/api';
import { enabledNav, resolveNav } from '@/lib/nav';
import { type CandidateOption, setCandidateCookie } from './candidate-switcher';

interface DocItem {
  id: string;
  title: string;
  kind: string;
  candidateId: string;
}

export function CommandPalette({
  candidates,
  currentCandidateId = null,
}: {
  candidates: CandidateOption[];
  currentCandidateId?: string | null;
}) {
  const router = useRouter();
  const [open, setOpen] = useState(false);
  const [docs, setDocs] = useState<DocItem[]>([]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'k') {
        e.preventDefault();
        setOpen((o) => !o);
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);

  useEffect(() => {
    if (!open) return;
    api<{ items: DocItem[] }>('/documents')
      .then((r) => setDocs(r.items))
      .catch(() => setDocs([]));
  }, [open]);

  const go = (href: string) => {
    setOpen(false);
    router.push(href);
  };
  const nameOf = (id: string) => candidates.find((c) => c.id === id)?.name ?? '';
  const itemCls =
    'flex items-center gap-2.5 rounded-sm px-2.5 py-2 text-sm cursor-pointer data-[selected=true]:bg-accent-soft aria-selected:bg-accent-soft';

  return (
    <Dialog.Root open={open} onOpenChange={setOpen}>
      <Dialog.Trigger asChild>
        <button
          type="button"
          className="btn btn-outline btn-sm gap-2 hidden md:inline-flex"
          aria-keyshortcuts="Control+K Meta+K"
        >
          <Search size={15} aria-hidden />
          <span className="text-muted font-normal">Search or jump</span>
          <span className="kbd">Ctrl K</span>
        </button>
      </Dialog.Trigger>
      <Dialog.Portal>
        <Dialog.Overlay className="fixed inset-0 z-40 bg-ink/25" />
        <Dialog.Content className="fixed left-1/2 top-[12vh] z-50 w-[min(640px,calc(100vw-32px))] -translate-x-1/2 sheet shadow-[var(--shadow-paper)] rise">
          <Dialog.Title className="sr-only">Command palette</Dialog.Title>
          <Dialog.Description className="sr-only">
            Navigate, switch candidate or open a document.
          </Dialog.Description>
          <Command label="Command palette" loop>
            <div className="flex items-center gap-2 border-b hairline px-3">
              <Search size={16} className="text-muted" aria-hidden />
              <Command.Input
                placeholder="Go to, candidate or document…"
                className="h-12 w-full bg-transparent text-[15px] outline-none placeholder:text-muted"
              />
            </div>
            <Command.List className="max-h-[50vh] overflow-auto p-1.5 scroll-quiet">
              <Command.Empty className="px-3 py-6 text-sm text-muted">Nothing matches.</Command.Empty>
              <Command.Group
                heading="Go to"
                className="[&_[cmdk-group-heading]]:eyebrow [&_[cmdk-group-heading]]:px-2.5 [&_[cmdk-group-heading]]:py-1.5"
              >
                {resolveNav(enabledNav(), currentCandidateId).map((n) => {
                  const Icon = n.icon;
                  return (
                    <Command.Item
                      key={n.href}
                      value={`go ${n.label}`}
                      onSelect={() => go(n.href)}
                      className={itemCls}
                    >
                      <Icon size={16} className="text-muted" aria-hidden /> {n.label}
                    </Command.Item>
                  );
                })}
              </Command.Group>
              <Command.Group
                heading="Switch candidate"
                className="[&_[cmdk-group-heading]]:eyebrow [&_[cmdk-group-heading]]:px-2.5 [&_[cmdk-group-heading]]:py-1.5"
              >
                {candidates.map((c) => (
                  <Command.Item
                    key={c.id}
                    value={`candidate ${c.name} ${c.id}`}
                    onSelect={() => {
                      setCandidateCookie(c.id);
                      setOpen(false);
                      router.refresh();
                    }}
                    className={itemCls}
                  >
                    <UserRound size={16} className="text-muted" aria-hidden /> {c.name}
                  </Command.Item>
                ))}
              </Command.Group>
              {docs.length > 0 && (
                <Command.Group
                  heading="Documents"
                  className="[&_[cmdk-group-heading]]:eyebrow [&_[cmdk-group-heading]]:px-2.5 [&_[cmdk-group-heading]]:py-1.5"
                >
                  {docs.map((d) => (
                    <Command.Item
                      key={d.id}
                      value={`doc ${d.title} ${nameOf(d.candidateId)} ${d.id}`}
                      onSelect={() => go(`/documents/${d.id}`)}
                      className={itemCls}
                    >
                      <FileText size={16} className="text-muted" aria-hidden />
                      <span className="truncate">{d.title}</span>
                      <span className="ml-auto text-xs text-muted truncate">{nameOf(d.candidateId)}</span>
                    </Command.Item>
                  ))}
                </Command.Group>
              )}
            </Command.List>
          </Command>
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
}
