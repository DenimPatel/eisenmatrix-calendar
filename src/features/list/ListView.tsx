import { useEffect, useMemo, useRef, useState } from 'react';
import {
  Archive,
  ArchiveRestore,
  ArrowUpDown,
  CheckCircle2,
  ListTodo,
  Plus,
  Search,
  Trash2,
} from 'lucide-react';
import { useItems, useLists } from '@/hooks/useData';
import { useUiStore } from '@/store/useUiStore';
import { Droppable } from '@/features/shell/Droppable';
import { Button } from '@/components/ui/Button';
import { Badge } from '@/components/ui/Badge';
import { Checkbox, Select } from '@/components/ui/Form';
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
import { listRepo } from '@/db/repository';
import { newId } from '@/lib/id';
import { quadrantOf, priorityScore } from '@/domain/eisenhower';
import { ITEM_KIND_LABELS, ITEM_STATUS_LABELS, statusClasses } from '@/lib/labels';
import { formatISODate } from '@/lib/date';
import { cn } from '@/lib/cn';
import type { Item, ItemStatus, List } from '@/types';

type SortKey = 'date' | 'priority' | 'title' | 'created' | 'archived';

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
  const [sortKey, setSortKey] = useState<SortKey>('date');
  const [sortAsc, setSortAsc] = useState(true);
  const [selection, setSelection] = useState<Set<string>>(new Set());
  const [newListName, setNewListName] = useState('');
  const [showArchived, setShowArchived] = useState(false);
  const [hideCompleted, setHideCompleted] = useState(false);
  const [inlineOpen, setInlineOpen] = useState(false);
  const [inlineDraft, setInlineDraft] = useState('');
  const inlineInputRef = useRef<HTMLInputElement>(null);

  const activeListId = filters.listId;

  const filteredAll = useMemo(() => {
    const search = filters.search.toLowerCase();
    let result = items.filter((item) => {
      if (showArchived ? !item.archivedAt : !!item.archivedAt) return false;
      if (activeListId === 'inbox' && item.listId) return false;
      if (activeListId && activeListId !== 'inbox' && item.listId !== activeListId) return false;
      if (filters.kinds.length && !filters.kinds.includes(item.kind)) return false;
      if (filters.statuses.length && !filters.statuses.includes(item.status)) return false;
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
  }, [items, filters, activeListId, sortKey, sortAsc, showArchived]);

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
  }, [activeListId, filters.search, filters.kinds, filters.statuses, filters.tags, showArchived]);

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
      order: lists.length,
      archivedAt: null,
      createdAt: Date.now(),
      updatedAt: Date.now(),
    };
    await listRepo.create(list);
    setNewListName('');
    setFilters({ listId: list.id });
  };

  const allSelected = filtered.length > 0 && filtered.every((i) => selection.has(i.id));

  const hasActiveFilter =
    filters.search.trim() !== '' ||
    filters.kinds.length > 0 ||
    filters.statuses.length > 0 ||
    filters.listId !== null ||
    filters.tags.length > 0;

  const createFirstItem = () =>
    openEditor(createItem({ kind: 'task', start: formatISODate(new Date()) }));

  useEffect(() => {
    if (inlineOpen) inlineInputRef.current?.focus();
  }, [inlineOpen]);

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
            <ListButton
              active={activeListId === list.id}
              onClick={() => setFilters({ listId: list.id })}
              label={list.name}
              progress={progressFor(liveItems.filter((i) => i.listId === list.id))}
            />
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
          <Select
            className="w-auto"
            aria-label="Filter by kind"
            value={filters.kinds.length === 1 ? filters.kinds[0] : 'all'}
            onChange={(e) =>
              setFilters({
                kinds: e.target.value === 'all' ? [] : [e.target.value as Item['kind']],
              })
            }
            options={[
              { value: 'all', label: 'All kinds' },
              ...Object.entries(ITEM_KIND_LABELS).map(([v, l]) => ({ value: v, label: l })),
            ]}
          />
          <Select
            className="w-auto"
            aria-label="Filter by status"
            value={filters.statuses.length === 1 ? filters.statuses[0] : 'all'}
            onChange={(e) =>
              setFilters({
                statuses: e.target.value === 'all' ? [] : [e.target.value as ItemStatus],
              })
            }
            options={[
              { value: 'all', label: 'All statuses' },
              ...Object.entries(ITEM_STATUS_LABELS).map(([v, l]) => ({ value: v, label: l })),
            ]}
          />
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
                      <button
                        type="button"
                        className="block min-w-0 flex-1 text-left"
                        onClick={() => openEditor(item)}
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
                          listId: null,
                          tags: [],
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
    </div>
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
