import { createItem } from '@/domain/itemFactory';
import { useUiStore } from '@/store/useUiStore';
import { formatISODate } from '@/lib/date';

/**
 * Consumes the PWA "New task" shortcut URL (`#/today?new=1`, see
 * `src/pwa/manifestMeta.ts`): opens a fresh task editor once, then strips
 * `new=1` from the hash so a refresh or route echo cannot reopen it.
 * HashRouter (`#/<route>?<query>`) puts the query inside the hash.
 */
export const NEW_TASK_PARAM = 'new';

export function parseHashNewTask(hash: string): boolean {
  const query = hash.slice(hash.indexOf('?') + 1);
  if (!query || query === hash) return false;
  return new URLSearchParams(query).get(NEW_TASK_PARAM) === '1';
}

export function stripHashParam(hash: string, param: string): string {
  const q = hash.indexOf('?');
  if (q < 0) return hash;
  const params = new URLSearchParams(hash.slice(q + 1));
  params.delete(param);
  const rest = params.toString();
  return rest ? `${hash.slice(0, q)}?${rest}` : hash.slice(0, q);
}

export function openNewTaskFromHash(
  hash: string = typeof window !== 'undefined' ? window.location.hash : '',
): boolean {
  if (!parseHashNewTask(hash)) return false;
  useUiStore.getState().openEditor(createItem({ kind: 'task', start: formatISODate(new Date()) }));
  if (typeof window !== 'undefined') {
    window.history.replaceState(null, '', stripHashParam(hash, NEW_TASK_PARAM));
  }
  return true;
}
