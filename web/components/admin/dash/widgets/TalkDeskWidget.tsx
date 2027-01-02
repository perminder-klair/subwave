'use client';

import { useAdminMutation, useAdminQuery } from '../../../../lib/admin-query';
import { notify, errorMessage } from '../../../../lib/notify';
import { useDash } from '../DashContext';
import { dashKeys, fetchSuggestions } from '../queries';
import { TalkDesk } from '../TalkDesk';
import { SAY_SUGGESTIONS } from '../types';

export function TalkDeskWidget() {
  const { adminFetch, ready, busy, act } = useDash();

  // Hardcoded set until the controller has a generated batch. The GET on mount
  // never calls a model; the refresh button's POST does.
  const suggestionsQuery = useAdminQuery<string[] | null>({
    key: dashKeys.suggestions(), adminFetch, enabled: ready,
    request: fetchSuggestions,
  });

  const refreshSuggestionsMutation = useAdminMutation<{ suggestions?: string[] }, void>({
    adminFetch,
    toastOnError: false,
    request: async (_vars, fetcher) => {
      const response = await fetcher('/generate/say-suggestions', { method: 'POST' });
      const body = await response.json().catch(() => null) as
        | { suggestions?: string[]; error?: string }
        | null;
      if (!response.ok) throw new Error(body?.error || `failed (${response.status})`);
      return body ?? {};
    },
    onDone: (data, _vars, client) => {
      if (Array.isArray(data.suggestions) && data.suggestions.length) {
        client.setQueryData(dashKeys.suggestions(), data.suggestions);
      }
    },
  });

  // Asks the station LLM for a fresh batch; failure leaves the current cards.
  const refreshSuggestions = async () => {
    try {
      await refreshSuggestionsMutation.mutateAsync();
    } catch (e) {
      notify.err(`new prompts: ${errorMessage(e)}`);
    }
  };

  return (
    <TalkDesk
      suggestions={suggestionsQuery.data ?? SAY_SUGGESTIONS}
      refreshing={refreshSuggestionsMutation.isPending}
      onRefresh={() => { void refreshSuggestions(); }}
      busy={!!busy}
      onSend={async line => !!(await act('say', '/dj/say', { ...line }, 'manual voice'))?.ok}
    />
  );
}
