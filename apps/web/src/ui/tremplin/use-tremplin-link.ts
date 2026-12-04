'use client';

import { useCallback, useEffect, useState } from 'react';
import { api } from '@/lib/api';
import { errorMessage, isUnavailable, type TremplinLink, type TremplinLinkResponse } from './format';

export type TremplinLinkState =
  | { status: 'loading' }
  | { status: 'unavailable' }
  | { status: 'error'; message: string }
  | { status: 'ready'; link: TremplinLink | null };

/** Loads the per-candidate Tremplin link. A 404 (route not deployed) is "unavailable", not a crash. */
export function useTremplinLink(candidateId: string) {
  const [state, setState] = useState<TremplinLinkState>({ status: 'loading' });
  const path = `/candidates/${candidateId}/tremplin`;

  const reload = useCallback(async () => {
    try {
      const r = await api<TremplinLinkResponse>(path);
      setState({ status: 'ready', link: r.link ?? null });
    } catch (e) {
      setState(
        isUnavailable(e)
          ? { status: 'unavailable' }
          : { status: 'error', message: errorMessage(e, 'Could not load the Tremplin link.') },
      );
    }
  }, [path]);

  useEffect(() => {
    setState({ status: 'loading' });
    void reload();
  }, [reload]);

  return { state, reload, setLink: (link: TremplinLink | null) => setState({ status: 'ready', link }) };
}
