import { useEffect, useMemo, useRef, useState } from 'react';
import { useDraggable } from '@dnd-kit/core';
import {
  Archive,
  ArchiveRestore,
  ArrowUpDown,
  Check,
  CheckCircle2,
  ListTodo,
  Pencil,
  Plus,
  Search,
  Trash2,
  X,
} from 'lucide-react';
import { useItems, useLists, useSetting } from '@/hooks/useData';
import { useUiStore, type Filters } from '@/store/useUiStore';
import { Droppable } from '@/features/shell/Droppable';
import { Button } from '@/components/ui/Button';
import { Badge } from '@/components/ui/Badge';
import { Checkbox, Select } from '@/components/ui/Form';
import { ConfirmDialog } from '@/components/ui/Dialog';
import { EmptyState } from '@/components/ui/EmptyState';
import { createItem } from '@/domain/itemFactory';
import {
  archiveItems,
  completeItems,
  createItemPersisted,
  deleteItems,
  moveItems,
  restoreItem,
  restoreItems,
  toggleDone,
} from '@/domain/itemActions';
import { listRepo, itemRepo, settingsRepo } from '@/db/repository';
import { newId } from '@/lib/id';
import { quadrantOf, priorityScore } from '@/domain/eisenhower';
import {
  cloneFilters,
  countActiveFilters,
  matchesFilters,
  normalizeSavedFilters,
  upsertSavedFilter,
} from '@/domain/filters';
import { ITEM_KIND_LABELS, ITEM_STATUS_LABELS, PRIORITY_LABELS, statusClasses } from '@/lib/labels';
import { formatISODate, todayKey } from '@/lib/date';
import { cn } from '@/lib/cn';
import type { AppSettings, Item, List } from '@/types';
import { DEFAULT_SETTINGS } from '@/types';

type SortKey = 'date' | 'priority' | 'title' | 'created' | 'archived';
type DimKey = 'kinds' | 'statuses' | 'priorities';
const DIMS: { key: DimKey; label: string; noun: string; labels: Record<string, string> }[] = [
  { key: 'kinds', label: 'Kinds', noun: 'kind', labels: ITEM_KIND_LABELS },
  { key: 'statuses', label: 'Status', noun: 'status', labels: ITEM_STATUS_LABELS },
  { key: 'priorities', label: 'Priority', noun: 'priority', labels: PRIORITY_LABELS },
];
const DATE_PRESETS: { value: Filters['datePreset']; label: string }[] = [
  { value: null, label: 'Any date' },
  { value: 'overdue', label: 'Overdue' },
  { value: 'today', label: 'Today' },
  { value: 'week', label: 'This week' },
  { value: 'nodate', label: 'No date' },
];

/**
 * Shared desktop track template for the header row and every body row so the two grids stay
 * identical. The List track only appears at `xl`; below it, the four fixed tracks leave the
 * Item track too little room.
 */
const TABLE_GRID =
  'md:grid-cols-[2rem_minmax(0,1fr)_5.5rem_6.5rem_6rem] xl:grid-cols-[2rem_minmax(0,1fr)_5.5rem_5.5rem_6.5rem_6rem]';

export function ListView() {
  const items = useItems(true);
  const lists = useLists();
  const openEditor = useUiStore((s) => s.openEditor);
  const filters = useUiStore((s) => s.filters);
  const setFilters = useUiStore((s) => s.setFilters);
  const applyFilters = useUiStore((s) => s.applyFilters);
  const settings = useSetting<AppSettings>('app', DEFAULT_SETTINGS);
  const savedViews = useMemo(
    () => normalizeSavedFilters(settings.savedFilters),
    [settings.savedFilters],
  );
  const [savedName, setSavedName] = useState('');
  const [sortKey, setSortKey] = useState<SortKey>('date');
  const [sortAsc, setSortAsc] = useState(true);
  const [selection, setSelection] = useState<Set<string>>(new Set());
  const [newListName, setNewListName] = useState('');
  const [renamingListId, setRenamingListId] = useState<string | null>(null);
  const [renameDraft, setRenameDraft] = useState('');
  const [renameError, setRenameError] = useState<string | null>(null);
  const [deletingList, setDeletingList] = useState<List | null>(null);
  const renameInputRef = useRef<HTMLInputElement>(null);
  const [showArchived, setShowArchived] = useState(false);
  const [hideCompleted, setHideCompleted] = useState(false);
  const [inlineOpen, setInlineOpen] = useState(false);
  const [inlineDraft, setInlineDraft] = useState('');
  const [tagDraft, setTagDraft] = useState('');
  const inlineInputRef = useRef<HTMLInputElement>(null);

  const activeListId = filters.listId;
  const today = todayKey();

  const filteredAll = useMemo(() => {
    const search = filters.search.toLowerCase();
    let result = items.filter((item) => {
      if (showArchived ? !item.archivedAt : !!item.archivedAt) return false;
      if (activeListId === 'inbox' && item.listId) return false;
      if (activeListId && activeListId !== 'inbox' && item.listId !== activeListId) return false;
      if (!matchesFilters(item, filters, undefined, today)) return false;
      if (
        search &&
        !`${item.title} ${item.notes} ${item.tags.join(' ')}`.toLowerCase().includes(search)
      )
        return false;
      return true;
    });

    result = result.slice().sort((a, b) => {
      let comparison: number;
      if (sortKey === 'date') comparison = (a.start ?? '9999').localeCompare(b.start ?? '9999');
      else if (sortKey === 'priority') comparison = priorityScore(a) - priorityScore(b);
      else if (sortKey === 'title') comparison = a.title.localeCompare(b.title);
      else if (sortKey === 'archived') comparison = (a.archivedAt ?? 0) - (b.archivedAt ?? 0);
      else comparison = a.createdAt - b.createdAt;
      return sortAsc ? comparison : -comparison;
    });
    return result;
  }, [items, filters, activeListId, sortKey, sortAsc, showArchived, today]);

  // Hide-completed is main-view only: archived rows stay visible even when it is on.
  const filtered =
    hideCompleted && !showArchived
      ? filteredAll.filter((i) => i.status === 'todo' || i.status === 'doing')
      : filteredAll;

  const toggleSort = (key: SortKey) => {
    if (sortKey === key) setSortAsc((v) => !v);
    else {
      setSortKey(key);
      setSortAsc(true);
    }
  };

  const sortDirection = (key: SortKey): 'ascending' | 'descending' | 'none' =>
    sortKey === key ? (sortAsc ? 'ascending' : 'descending') : 'none';

  const toggleSelection = (id: string) => {
    setSelection((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  };

  // Any filter change (list, search, kind/status/tags, archived view) drops the selection,
  // so the bulk bar can never act on items hidden by the current filters.
  useEffect(() => {
    setSelection(new Set());
  }, [filters, activeListId, showArchived]);

  // Bulk counts/ops use visible rows only, so a selected done item hidden by hide-completed is not counted.
  const selectedItems = filtered.filter((i) => selection.has(i.id));

  const bulkComplete = async () => {
    await completeItems(selectedItems);
    setSelection(new Set());
  };

  const bulkArchive = async () => {
    await archiveItems(selectedItems);
    setSelection(new Set());
  };

  const bulkRestore = async () => {
    await restoreItems(selectedItems);
    setSelection(new Set());
  };

  const bulkDelete = async () => {
    await deleteItems(selectedItems);
    setSelection(new Set());
  };

  const bulkMove = async (listId: string | null) => {
    await moveItems(selectedItems, listId);
    setSelection(new Set());
  };

  const createList = async () => {
    if (!newListName.trim()) return;
    const list: List = {
      id: newId(),
      name: newListName.trim(),
      kind: 'project',
      color: 'accent',
      icon: 'list',
      order: lists.length ? Math.max(...lists.map((l) => l.order)) + 1 : 0,
      archivedAt: null,
      createdAt: Date.now(),
      updatedAt: Date.now(),
    };
    await listRepo.create(list);
    setNewListName('');
    setFilters({ listId: list.id });
  };

  const startRename = (list: List) => {
    setRenamingListId(list.id);
    setRenameDraft(list.name);
    setRenameError(null);
  };

  const cancelRename = () => {
    setRenamingListId(null);
    setRenameDraft('');
    setRenameError(null);
  };

  const saveRename = async () => {
    if (!renamingListId) return;
    const name = renameDraft.trim();
    const error = !name
      ? 'List name must be non-empty.'
      : name.length > 120
        ? 'List name must be at most 120 characters.'
        : null;
    if (error) return setRenameError(error);
    await listRepo.update(renamingListId, { name });
    cancelRename();
  };

  const deletingItemCount = deletingList
    ? items.filter((i) => i.listId === deletingList.id).length
    : 0;

  const confirmDeleteList = async () => {
    if (!deletingList) return;
    const listId = deletingList.id;
    const affected = items.filter((i) => i.listId === listId);
    if (affected.length)
      await itemRepo.updateMany(affected.map((i) => ({ id: i.id, patch: { listId: null } })));
    await listRepo.remove(listId);
    setDeletingList(null);
    if (filters.listId === listId) setFilters({ listId: null });
  };

  const allSelected = filtered.length > 0 && filtered.every((i) => selection.has(i.id));

  const activeCount = countActiveFilters(filters);
  const hasActiveFilter =
    filters.search.trim() !== '' || filters.listId !== null || activeCount > 0;

  const toggleDim = (key: DimKey, value: string) => {
    const cur = filters[key] as string[];
    setFilters({
      [key]: cur.includes(value) ? cur.filter((v) => v !== value) : [...cur, value],
    } as Partial<Filters>);
  };
  const clearAllFilters = () =>
    setFilters({ kinds: [], statuses: [], priorities: [], tags: [], datePreset: null });
  const addTag = () => {
    const tag = tagDraft.trim().replace(/^#/, '');
    if (!tag || filters.tags.includes(tag)) return;
    setFilters({ tags: [...filters.tags, tag] });
    setTagDraft('');
  };
  const saveCurrentView = async () => {
    const name = savedName.trim();
    if (!name || !hasActiveFilter) return;
    const next = upsertSavedFilter(savedViews, name, cloneFilters(filters));
    await settingsRepo.merge<AppSettings>('app', { savedFilters: next }, DEFAULT_SETTINGS);
    setSavedName('');
  };
  const deleteSavedView = async (id: string) => {
    const next = savedViews.filter((view) => view.id !== id);
    await settingsRepo.merge<AppSettings>('app', { savedFilters: next }, DEFAULT_SETTINGS);
  };
  const chips: { label: string; clear: () => void }[] = [
    ...DIMS.flatMap((d) =>
      (filters[d.key] as string[]).map((v) => ({
        label: d.labels[v] ?? v,
        clear: () => toggleDim(d.key, v),
      })),
    ),
    ...filters.tags.map((t) => ({
      label: `#${t}`,
      clear: () => setFilters({ tags: filters.tags.filter((x) => x !== t) }),
    })),
    ...(filters.datePreset
      ? [
          {
            label:
              DATE_PRESETS.find((p) => p.value === filters.datePreset)?.label ?? filters.datePreset,
            clear: () => setFilters({ datePreset: null }),
          },
        ]
      : []),
  ];

  const createFirstItem = () =>
    openEditor(createItem({ kind: 'task', start: formatISODate(new Date()) }));

  useEffect(() => {
    if (renamingListId) renameInputRef.current?.focus();
    if (inlineOpen) inlineInputRef.current?.focus();
  }, [renamingListId, inlineOpen]);

  const endInline = () => {
    setInlineOpen(false);
    setInlineDraft('');
  };

  const addInlineItem = async () => {
    const title = inlineDraft.trim();
    if (!title) return;
    const listId = activeListId && activeListId !== 'inbox' ? activeListId : null;
    await createItemPersisted(
      createItem({ kind: 'task', title, listId, start: formatISODate(new Date()) }),
    );
    setInlineDraft('');
    inlineInputRef.current?.focus();
  };

  const liveItems = items.filter((i) => !i.archivedAt);
  const archivedCount = items.length - liveItems.length;
  const progressFor = (subset: Item[]) => ({
    open: subset.filter((i) => i.status === 'todo' || i.status === 'doing').length,
    total: subset.length,
  });

  return (
    <div className="grid grid-cols-1 gap-4 lg:grid-cols-[15rem_1fr]">
      <h1 className="text-2xl font-bold text-fg col-span-full">Lists</h1>
      <aside className="card h-fit p-2">
        <div className="px-2 py-1 text-xs font-semibold uppercase tracking-wide text-muted">
          Lists
        </div>
        <ListButton
          active={activeListId === null}
          onClick={() => setFilters({ listId: null })}
          label="All items"
          progress={progressFor(liveItems)}
        />
        <Droppable
          id="list-inbox"
          data={{ dropType: 'list', listId: 'inbox' }}
          className="rounded-lg"
          activeClassName="ring-1 ring-accent"
        >
          <ListButton
            active={activeListId === 'inbox'}
            onClick={() => setFilters({ listId: 'inbox' })}
            label="Inbox"
            progress={progressFor(liveItems.filter((i) => !i.listId))}
          />
        </Droppable>
        {lists.map((list) => (
          <Droppable
            key={list.id}
            id={`list-${list.id}`}
            data={{ dropType: 'list', listId: list.id }}
            className="rounded-lg"
            activeClassName="ring-1 ring-accent"
          >
            {renamingListId === list.id ? (
              <div className="px-1 py-1">
                <div className="flex items-center gap-1">
                  <input
                    ref={renameInputRef}
                    className="input h-8 min-w-0 flex-1 text-sm"
                    aria-label="List name"
                    value={renameDraft}
                    onChange={(e) => {
                      setRenameDraft(e.target.value);
                      setRenameError(null);
                    }}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter') void saveRename();
                      else if (e.key === 'Escape') cancelRename();
                    }}
                  />
                  <Button
                    variant="ghost"
                    size="icon"
                    className="h-8 w-8 shrink-0"
                    aria-label="Save list name"
                    onClick={() => void saveRename()}
                  >
                    <Check size={14} />
                  </Button>
                  <Button
                    variant="ghost"
                    size="icon"
                    className="h-8 w-8 shrink-0"
                    aria-label="Cancel rename"
                    onClick={cancelRename}
                  >
                    <X size={14} />
                  </Button>
                </div>
                {renameError && (
                  <p role="alert" className="mt-1 text-xs text-rose-600 dark:text-rose-400">
                    {renameError}
                  </p>
                )}
              </div>
            ) : (
              <div className="flex items-center gap-1">
                <ListButton
                  active={activeListId === list.id}
                  onClick={() => setFilters({ listId: list.id })}
                  label={list.name}
                  progress={progressFor(liveItems.filter((i) => i.listId === list.id))}
                />
                <Button
                  variant="ghost"
                  size="icon"
                  className="h-8 w-8 shrink-0"
                  aria-label={`Rename list ${list.name}`}
                  onClick={() => startRename(list)}
                >
                  <Pencil size={14} />
                </Button>
                <Button
                  variant="ghost"
                  size="icon"
                  className="h-8 w-8 shrink-0"
                  aria-label={`Delete list ${list.name}`}
                  onClick={() => setDeletingList(list)}
                >
                  <Trash2 size={14} />
                </Button>
              </div>
            )}
          </Droppable>
        ))}
        <div className="mt-2 flex gap-1 px-1">
          <input
            className="input h-8 text-xs"
            placeholder="New list…"
            aria-label="New list name"
            value={newListName}
            onChange={(e) => setNewListName(e.target.value)}
            onKeyDown={(e) => e.key === 'Enter' && void createList()}
          />
          <Button
            variant="ghost"
            size="icon"
            onClick={() => void createList()}
            aria-label="Create list"
          >
            <Plus size={14} />
          </Button>
        </div>
      </aside>

      <div className="card flex min-h-[30rem] flex-col overflow-hidden">
        <div className="flex flex-wrap items-center gap-2 border-b border-border p-3">
          <div className="relative min-w-[12rem] flex-1">
            <Search size={16} className="absolute left-3 top-1/2 -translate-y-1/2 text-muted" />
            <input
              className="input pl-9"
              placeholder="Search items…"
              aria-label="Search items"
              value={filters.search}
              onChange={(e) => setFilters({ search: e.target.value })}
            />
          </div>
          <span className="text-xs text-muted" aria-live="polite">
            {filteredAll.length} of {liveItems.length} items
          </span>
          <label className="flex items-center gap-1.5 text-xs text-muted">
            <Checkbox
              checked={showArchived}
              onChange={(e) => {
                setShowArchived(e.target.checked);
                if (e.target.checked) endInline();
                else if (sortKey === 'archived') {
                  setSortKey('date');
                  setSortAsc(true);
                }
              }}
            />
            Archived
          </label>
          <span className="text-xs text-muted">{archivedCount} archived</span>
          <label className="flex items-center gap-1.5 text-xs text-muted">
            <Checkbox
              checked={hideCompleted}
              onChange={(e) => setHideCompleted(e.target.checked)}
            />
            Hide completed
          </label>
          <Button variant="primary" size="sm" onClick={createFirstItem}>
            <Plus size={14} /> Add
          </Button>
        </div>

        <div className="flex flex-wrap items-center gap-x-4 gap-y-2 border-b border-border px-3 py-2">
          {DIMS.map((dim) => (
            <span key={dim.key} className="flex flex-wrap items-center gap-1">
              <span className="text-xs font-semibold text-muted">{dim.label}</span>
              {Object.entries(dim.labels).map(([value, label]) => {
                const on = (filters[dim.key] as string[]).includes(value);
                return (
                  <button
                    key={value}
                    type="button"
                    aria-pressed={on}
                    aria-label={`Filter by ${dim.noun} ${label}`}
                    onClick={() => toggleDim(dim.key, value)}
                    className={cn(
                      'inline-flex items-center gap-1 rounded-full border px-2 py-0.5 text-xs font-medium',
                      on
                        ? 'border-accent bg-accent text-accent-fg'
                        : 'border-border text-muted hover:text-fg',
                    )}
                  >
                    {label}
                  </button>
                );
              })}
            </span>
          ))}
          <span className="flex items-center gap-1">
            <span className="text-xs font-semibold text-muted">Date</span>
            <span className="flex rounded-lg border border-border p-0.5">
              {DATE_PRESETS.map((p) => (
                <button
                  key={p.label}
                  type="button"
                  aria-pressed={filters.datePreset === p.value}
                  onClick={() => setFilters({ datePreset: p.value })}
                  className={cn(
                    'rounded-md px-2 py-0.5 text-xs font-medium',
                    filters.datePreset === p.value
                      ? 'bg-accent text-accent-fg'
                      : 'text-muted hover:text-fg',
                  )}
                >
                  {p.label}
                </button>
              ))}
            </span>
          </span>
          <input
            className="input h-7 w-28 text-xs"
            placeholder="Tag…"
            aria-label="Filter by tag"
            value={tagDraft}
            onChange={(e) => setTagDraft(e.target.value)}
            onKeyDown={(e) => e.key === 'Enter' && addTag()}
          />
          <Button variant="ghost" size="sm" onClick={addTag}>
            Add tag
          </Button>
        </div>

        {chips.length > 0 && (
          <div className="flex flex-wrap items-center gap-1 border-b border-border px-3 py-2">
            <span className="text-xs text-muted">{chips.length} active filter(s)</span>
            {chips.map((c) => (
              <span
                key={c.label}
                className="inline-flex items-center gap-1 rounded-full border border-accent bg-accent-soft px-2 py-0.5 text-xs"
              >
                {c.label}
                <button
                  type="button"
                  aria-label={`Clear filter ${c.label}`}
                  onClick={c.clear}
                  className="font-bold text-accent"
                >
                  ×
                </button>
              </span>
            ))}
            <Button variant="ghost" size="sm" onClick={clearAllFilters}>
              Clear all
            </Button>
          </div>
        )}

        <div className="flex flex-wrap items-center gap-2 border-b border-border px-3 py-2">
          <span className="text-xs font-semibold text-muted">Saved views</span>
          {savedViews.map((view) => (
            <span
              key={view.id}
              className="inline-flex items-center gap-1 rounded-full border border-border px-2 py-0.5 text-xs"
            >
              <button
                type="button"
                aria-label={`Apply saved view ${view.name}`}
                onClick={() => applyFilters(cloneFilters(view.filters))}
                className="font-medium text-fg"
              >
                {view.name}
              </button>
              <button
                type="button"
                aria-label={`Delete saved view ${view.name}`}
                onClick={() => void deleteSavedView(view.id)}
                className="font-bold text-muted hover:text-fg"
              >
                ×
              </button>
            </span>
          ))}
          <input
            className="input h-7 w-36 text-xs"
            placeholder="View name…"
            aria-label="Saved view name"
            value={savedName}
            onChange={(e) => setSavedName(e.target.value)}
            onKeyDown={(e) => e.key === 'Enter' && void saveCurrentView()}
          />
          <Button
            variant="ghost"
            size="sm"
            disabled={!savedName.trim() || !hasActiveFilter}
            onClick={() => void saveCurrentView()}
          >
            Save current
          </Button>
          <span className="text-xs text-muted">Saving with an existing name overwrites it.</span>
        </div>

        {selectedItems.length > 0 && (
          <div className="flex flex-wrap items-center gap-2 border-b border-border bg-accent-soft px-3 py-2 text-sm">
            <span className="font-medium text-accent">{selectedItems.length} selected</span>
            <Button variant="ghost" size="sm" onClick={() => void bulkComplete()}>
              <CheckCircle2 size={14} /> Complete
            </Button>
            {showArchived ? (
              <Button variant="ghost" size="sm" onClick={() => void bulkRestore()}>
                <ArchiveRestore size={14} /> Restore
              </Button>
            ) : (
              <Button variant="ghost" size="sm" onClick={() => void bulkArchive()}>
                <Archive size={14} /> Archive
              </Button>
            )}
            <Button variant="ghost" size="sm" onClick={() => void bulkDelete()}>
              <Trash2 size={14} /> Delete
            </Button>
            <Select
              className="ml-auto w-auto"
              aria-label="Move selected to list"
              value=""
              onChange={(e) =>
                e.target.value !== '' &&
                void bulkMove(e.target.value === 'inbox' ? null : e.target.value)
              }
              options={[
                { value: '', label: 'Move to…' },
                { value: 'inbox', label: 'Inbox' },
                ...lists.map((l) => ({ value: l.id, label: l.name })),
              ]}
            />
            <Button variant="ghost" size="sm" onClick={() => setSelection(new Set())}>
              Clear
            </Button>
          </div>
        )}

        <div role="table" aria-label="Items" className="flex min-h-0 flex-1 flex-col">
          <div role="rowgroup">
            <div
              role="row"
              className={cn(
                'hidden grid-cols-1 gap-3 border-b border-border bg-elevated px-3 py-2 text-[11px] font-semibold uppercase tracking-wide text-muted md:grid',
                TABLE_GRID,
              )}
            >
              <span role="columnheader" aria-label="Select">
                <Checkbox
                  checked={allSelected}
                  onChange={() =>
                    setSelection(allSelected ? new Set() : new Set(filtered.map((i) => i.id)))
                  }
                  aria-label="Select all"
                />
              </span>
              <div
                role="columnheader"
                aria-sort={sortDirection('title')}
                className="flex min-w-0 items-center"
              >
                <button
                  type="button"
                  className="flex items-center gap-1 text-left"
                  onClick={() => toggleSort('title')}
                >
                  Item <ArrowUpDown size={12} />
                </button>
              </div>
              <span role="columnheader" className="hidden xl:block">
                List
              </span>
              <div
                role="columnheader"
                aria-sort={sortDirection('priority')}
                className="flex items-center"
              >
                <button
                  type="button"
                  className="flex items-center gap-1"
                  onClick={() => toggleSort('priority')}
                >
                  Priority <ArrowUpDown size={12} />
                </button>
              </div>
              <span role="columnheader">Status</span>
              <div
                role="columnheader"
                aria-sort={sortDirection(showArchived ? 'archived' : 'date')}
                className="flex items-center"
              >
                <button
                  type="button"
                  className="flex items-center gap-1"
                  onClick={() => toggleSort(showArchived ? 'archived' : 'date')}
                >
                  {showArchived ? 'Archived' : 'Date'} <ArrowUpDown size={12} />
                </button>
              </div>
            </div>
          </div>

          <div className="flex-1 overflow-y-auto">
            <div role="rowgroup">
              {filtered.map((item) => {
                const list = lists.find((l) => l.id === item.listId);
                const quadrant = quadrantOf(item);
                return (
                  <div
                    key={item.id}
                    role="row"
                    className={cn(
                      'grid grid-cols-1 items-center gap-2 border-b border-border px-3 py-2 hover:bg-elevated md:gap-3',
                      TABLE_GRID,
                    )}
                  >
                    <span role="cell" className="flex items-center">
                      <Checkbox
                        checked={selection.has(item.id)}
                        onChange={() => toggleSelection(item.id)}
                        aria-label={`Select ${item.title}`}
                      />
                    </span>
                    <div role="cell" className="flex min-w-0 items-center gap-1">
                      <button
                        type="button"
                        aria-label={
                          item.status === 'done'
                            ? `Mark ${item.title || 'Untitled'} not done`
                            : `Mark ${item.title || 'Untitled'} done`
                        }
                        aria-pressed={item.status === 'done'}
                        onClick={() => void toggleDone(item)}
                        className={cn(
                          'flex h-11 w-11 shrink-0 items-center justify-center rounded-full motion-safe:transition-colors',
                          item.status === 'done' ? 'text-accent' : 'text-muted hover:text-accent',
                        )}
                      >
                        <CheckCircle2 size={20} />
                      </button>
                      <ListRowTitle item={item} onOpen={() => openEditor(item)} />
                    </div>
                    <span role="cell" className="hidden truncate text-xs text-muted xl:block">
                      {list?.name ?? '—'}
                    </span>
                    <span role="cell" className="flex items-center gap-1">
                      <Badge
                        tone={quadrant === 'q1' ? 'danger' : quadrant === 'q2' ? 'accent' : 'muted'}
                      >
                        {quadrant.toUpperCase()}
                      </Badge>
                    </span>
                    <span role="cell" className="flex items-center">
                      <span
                        className={cn(
                          'whitespace-nowrap rounded-full border px-2 py-0.5 text-[10px] font-medium',
                          statusClasses(item.status),
                        )}
                      >
                        {ITEM_STATUS_LABELS[item.status]}
                      </span>
                    </span>
                    <span
                      role="cell"
                      className={cn(
                        'truncate whitespace-nowrap text-xs text-muted',
                        showArchived && 'flex flex-wrap items-center gap-1',
                      )}
                    >
                      {showArchived ? (
                        <>
                          <span>
                            {item.archivedAt
                              ? `Archived ${formatISODate(new Date(item.archivedAt))}`
                              : 'Archived'}
                          </span>
                          <Button
                            variant="ghost"
                            size="sm"
                            aria-label={`Restore ${item.title || 'Untitled'}`}
                            onClick={() => void restoreItem(item)}
                          >
                            <ArchiveRestore size={14} /> Restore
                          </Button>
                        </>
                      ) : (
                        (item.start?.slice(0, 10) ?? '')
                      )}
                    </span>
                  </div>
                );
              })}
            </div>
            {filtered.length === 0 &&
              (!showArchived && hideCompleted && filteredAll.length > 0 ? (
                <EmptyState
                  className="m-4"
                  icon={<CheckCircle2 size={20} />}
                  title="All completed items hidden"
                  description="Everything matching is done or cancelled."
                  action={
                    <Button variant="outline" size="sm" onClick={() => setHideCompleted(false)}>
                      Show completed
                    </Button>
                  }
                />
              ) : showArchived && !hasActiveFilter ? (
                <EmptyState
                  className="m-4"
                  icon={<Archive size={20} />}
                  title="Nothing archived"
                  description="Archived items will appear here."
                  action={
                    <Button variant="outline" size="sm" onClick={() => setShowArchived(false)}>
                      Show live items
                    </Button>
                  }
                />
              ) : hasActiveFilter ? (
                <EmptyState
                  className="m-4"
                  icon={<Search size={20} />}
                  title="No items match"
                  description="Adjust filters or add a new item."
                  action={
                    <Button
                      variant="outline"
                      size="sm"
                      onClick={() =>
                        setFilters({
                          search: '',
                          kinds: [],
                          statuses: [],
                          priorities: [],
                          listId: null,
                          tags: [],
                          datePreset: null,
                        })
                      }
                    >
                      Reset filters
                    </Button>
                  }
                />
              ) : (
                <EmptyState
                  className="m-4"
                  icon={<ListTodo size={20} />}
                  title="No items yet"
                  description="Add your first task, event or note to get started."
                  action={
                    <Button variant="outline" size="sm" onClick={createFirstItem}>
                      <Plus size={14} /> Add item
                    </Button>
                  }
                />
              ))}
          </div>
        </div>
        {!showArchived && (
          <div
            className="border-t border-border p-3"
            onBlur={(e) => {
              if (!(e.relatedTarget instanceof Node) || !e.currentTarget.contains(e.relatedTarget))
                endInline();
            }}
          >
            {inlineOpen ? (
              <div className="flex gap-2">
                <input
                  ref={inlineInputRef}
                  className="input"
                  aria-label="Add item inline"
                  placeholder="Add item and press Enter…"
                  value={inlineDraft}
                  onChange={(e) => setInlineDraft(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter') void addInlineItem();
                    else if (e.key === 'Escape') endInline();
                  }}
                />
                <Button variant="primary" size="sm" onClick={() => void addInlineItem()}>
                  <Plus size={14} /> Add
                </Button>
              </div>
            ) : (
              <Button variant="ghost" size="sm" onClick={() => setInlineOpen(true)}>
                <Plus size={14} /> Add item inline
              </Button>
            )}
          </div>
        )}
      </div>
      <ConfirmDialog
        open={deletingList !== null}
        title={deletingList ? `Delete list “${deletingList.name}”?` : 'Delete list?'}
        message={`“${deletingList?.name ?? ''}” will be deleted. Its ${deletingItemCount} item${deletingItemCount === 1 ? '' : 's'} will move to the Inbox.`}
        confirmLabel="Delete list"
        danger
        onConfirm={() => void confirmDeleteList()}
        onCancel={() => setDeletingList(null)}
      />
    </div>
  );
}

// Row title (#114 Part B): the title button is the drag activator (Part A chip pattern) so a
// row can be dropped on a sidebar list (AppShell `list:` case) to move it. Archived rows are
// never draggable; the checkbox/done/Restore controls keep their own handlers untouched.
function ListRowTitle({ item, onOpen }: { item: Item; onOpen: () => void }) {
  const { attributes, listeners, setNodeRef, transform, isDragging } = useDraggable({
    id: item.id,
    data: { dragType: 'item', item, occurrenceKey: null },
    disabled: !!item.archivedAt,
  });
  const style = transform
    ? { transform: `translate3d(${transform.x}px, ${transform.y}px, 0)` }
    : undefined;
  return (
    <button
      ref={setNodeRef}
      type="button"
      className="block min-w-0 flex-1 text-left"
      onClick={() => {
        if (!isDragging) onOpen();
      }}
      // dnd-kit emits role/tabindex even when disabled, so archived rows get no activator props at all.
      {...(item.archivedAt ? {} : listeners)}
      {...(item.archivedAt ? {} : attributes)}
      style={style}
    >
      <div
        className={cn(
          'truncate text-sm font-medium text-fg',
          item.status === 'done' && 'text-muted line-through',
        )}
      >
        {item.title || 'Untitled'}
      </div>
      <div className="flex items-center gap-1.5 text-[11px] text-muted">
        <Badge tone="muted" className="px-1 py-0 text-[10px]">
          {ITEM_KIND_LABELS[item.kind]}
        </Badge>
        {item.tags.slice(0, 2).map((tag) => (
          <span key={tag}>#{tag}</span>
        ))}
      </div>
    </button>
  );
}

function ListButton({
  active,
  onClick,
  label,
  progress,
}: {
  active: boolean;
  onClick: () => void;
  label: string;
  progress: { open: number; total: number };
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      aria-label={`${label}: ${progress.open} open of ${progress.total} total`}
      className={cn(
        'flex w-full items-center justify-between rounded-lg px-2 py-1.5 text-sm',
        active ? 'bg-accent-soft text-accent' : 'text-fg hover:bg-elevated',
      )}
    >
      <span className="truncate">{label}</span>
      <span className="text-xs text-muted">
        {progress.open}/{progress.total}
      </span>
    </button>
  );
}
