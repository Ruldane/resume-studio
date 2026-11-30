'use client';

import { documentHash } from '@resume-studio/documents';
import type { AnyDocument } from '@resume-studio/domain';
import { create } from 'zustand';
import { ApiError, api } from '@/lib/api';

export type SaveState = 'saved' | 'dirty' | 'saving' | 'error' | 'conflict' | 'offline';

interface EditorState {
  documentId: string;
  doc: AnyDocument;
  revision: number;
  savedHash: string;
  status: 'draft' | 'approved' | 'archived';
  save: SaveState;
  saveError: string | null;
  lastSavedAt: number | null;
  past: AnyDocument[];
  future: AnyDocument[];
  selectedId: string | null;
  /** Bumped after each successful save so the preview refetches. */
  savedTick: number;
  init(p: { documentId: string; doc: AnyDocument; revision: number; status: EditorState['status'] }): void;
  /** Apply a pure edit. `coalesceKey` merges consecutive keystrokes on the same field into one undo step. */
  apply(fn: (d: AnyDocument) => AnyDocument, coalesceKey?: string): string | null;
  undo(): void;
  redo(): void;
  select(id: string | null): void;
  flush(): Promise<void>;
  replaceFromServer(doc: AnyDocument, revision: number, status?: EditorState['status']): void;
}

const draftKey = (id: string) => `rs-draft-${id}`;
let timer: ReturnType<typeof setTimeout> | undefined;
let lastCoalesce: { key: string; at: number } | null = null;
let inflight: Promise<void> | null = null;

export const useEditor = create<EditorState>((set, get) => ({
  documentId: '',
  doc: null as unknown as AnyDocument,
  revision: 0,
  savedHash: '',
  status: 'draft',
  save: 'saved',
  saveError: null,
  lastSavedAt: null,
  past: [],
  future: [],
  selectedId: null,
  savedTick: 0,

  init({ documentId, doc, revision, status }) {
    set({
      documentId,
      doc,
      revision,
      status,
      savedHash: documentHash(doc),
      save: 'saved',
      saveError: null,
      past: [],
      future: [],
      selectedId: null,
      lastSavedAt: null,
    });
  },

  apply(fn, coalesceKey) {
    const { doc, past } = get();
    let next: AnyDocument;
    try {
      next = fn(doc);
    } catch (e) {
      return (e as Error).message || 'That change is not allowed.';
    }
    const now = Date.now();
    const coalesce = coalesceKey && lastCoalesce?.key === coalesceKey && now - lastCoalesce.at < 1200;
    lastCoalesce = coalesceKey ? { key: coalesceKey, at: now } : null;
    set({
      doc: next,
      past: coalesce ? past : [...past.slice(-99), doc],
      future: [],
      save: 'dirty',
      saveError: null,
    });
    try {
      localStorage.setItem(
        draftKey(get().documentId),
        JSON.stringify({ revision: get().revision, doc: next, at: now }),
      );
    } catch {}
    schedule();
    return null;
  },

  undo() {
    const { past, doc, future } = get();
    const prev = past.at(-1);
    if (!prev) return;
    lastCoalesce = null;
    set({ doc: prev, past: past.slice(0, -1), future: [doc, ...future], save: 'dirty' });
    schedule();
  },

  redo() {
    const { past, doc, future } = get();
    const next = future[0];
    if (!next) return;
    lastCoalesce = null;
    set({ doc: next, past: [...past, doc], future: future.slice(1), save: 'dirty' });
    schedule();
  },

  select(id) {
    set({ selectedId: id });
  },

  async flush() {
    if (timer) clearTimeout(timer);
    if (inflight) await inflight;
    const s = get();
    const hash = documentHash(s.doc);
    if (hash === s.savedHash) {
      if (s.save === 'dirty') set({ save: 'saved' });
      return;
    }
    if (s.save === 'conflict') return;
    set({ save: 'saving' });
    const sentDoc = s.doc;
    inflight = (async () => {
      try {
        const r = await api<{ draftRevision: number; status: EditorState['status'] }>(
          `/documents/${s.documentId}`,
          {
            method: 'PATCH',
            body: { content: sentDoc, revision: s.revision },
          },
        );
        const stillSame = get().doc === sentDoc;
        set({
          revision: r.draftRevision,
          status: r.status,
          savedHash: hash,
          save: stillSame ? 'saved' : 'dirty',
          lastSavedAt: Date.now(),
          savedTick: get().savedTick + 1,
        });
        if (stillSame) {
          try {
            localStorage.removeItem(draftKey(s.documentId));
          } catch {}
        } else schedule();
      } catch (e) {
        if (e instanceof ApiError && e.code === 'stale_revision') {
          set({
            save: 'conflict',
            saveError: 'This document was changed elsewhere. Your edits are kept locally.',
          });
        } else if (e instanceof ApiError && e.code === 'offline') {
          set({ save: 'offline', saveError: e.message });
          timer = setTimeout(() => void get().flush(), 5000);
        } else {
          set({ save: 'error', saveError: e instanceof ApiError ? e.message : 'Could not save.' });
        }
      } finally {
        inflight = null;
      }
    })();
    await inflight;
  },

  replaceFromServer(doc, revision, status) {
    set({
      doc,
      revision,
      savedHash: documentHash(doc),
      save: 'saved',
      saveError: null,
      past: [],
      future: [],
      ...(status && { status }),
      savedTick: get().savedTick + 1,
    });
    try {
      localStorage.removeItem(draftKey(get().documentId));
    } catch {}
  },
}));

function schedule() {
  if (timer) clearTimeout(timer);
  timer = setTimeout(() => void useEditor.getState().flush(), 900);
}

export function readLocalDraft(
  documentId: string,
): { revision: number; doc: AnyDocument; at: number } | null {
  try {
    const raw = localStorage.getItem(draftKey(documentId));
    return raw ? JSON.parse(raw) : null;
  } catch {
    return null;
  }
}

export function discardLocalDraft(documentId: string) {
  try {
    localStorage.removeItem(draftKey(documentId));
  } catch {}
}
