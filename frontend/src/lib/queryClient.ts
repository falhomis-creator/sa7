// TanStack Query defaults for the whole app.
import { QueryClient } from '@tanstack/react-query';
import { ApiError } from './api';

export function makeQueryClient(): QueryClient {
  return new QueryClient({
    defaultOptions: {
      queries: {
        staleTime: 60_000, // the catalogue changes at most every 15 minutes
        gcTime: 10 * 60_000,
        refetchOnWindowFocus: false, // phones switch apps often; the 15-minute sync is the rhythm
        // Retry the network or a busy server twice; a 404 or a validation error never.
        retry: (count, err) => count < 2 && err instanceof ApiError && err.retryable,
        retryDelay: (n) => Math.min(1000 * 2 ** n, 4000),
      },
      mutations: { retry: false },
    },
  });
}
