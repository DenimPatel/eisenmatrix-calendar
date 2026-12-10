import { useMemo, useState } from 'react';
import { Copy, Pin, Plus, Search, StickyNote, X } from 'lucide-react';
import { useItems } from '@/hooks/useData';
import { useUiStore } from '@/store/useUiStore';
import { Button } from '@/components/ui/Button';
import { EmptyState } from '@/components/ui/EmptyState';
import { createItem } from '@/domain/itemFactory';
import { cloneItem, createItemPersisted, patchItem } from '@/domain/itemActions';
import { splitNoteDraft } from '@/domain/quickadd';
import { cn } from '@/lib/cn';
import { isKind } from '@/lib/itemValidation';
import type { Item, NoteItem } from '@/types';

export function NotesView() {
  const items = useItems();
  const openEditor = useUiStore((s) => s.openEditor);
  const [draft, setDraft] = useState('');
  const [query, setQuery] = useState('');
  const [activeTag, setActiveTag] = useState<string | null>(null);

  const notes = useMemo(
    () =>
      items
        .filter(isKind('note'))
        .filter((i) => !i.archivedAt)
        .sort((a, b) => b.updatedAt - a.updatedAt),
    [items],
  );

  const allTags = useMemo(
    () => [...new Set(notes.flatMap((n) => n.tags))].sort((a, b) => a.localeCompare(b)),
    [notes],
  );

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    return notes.filter((n) => {
      if (activeTag && !n.tags.some((t) => t.toLowerCase() === activeTag.toLowerCase())) {
        return false;
      }
      if (!q) return true;
      return (
        n.title.toLowerCase().includes(q) ||
        n.notes.toLowerCase().includes(q) ||
        n.tags.some((t) => t.toLowerCase().includes(q))
      );
    });
  }, [notes, query, activeTag]);

  const isFiltering = query.trim() !== '' || activeTag !== null;
  const clearFilters = () => {
    setQuery('');
    setActiveTag(null);
  };
  const selectTag = (tag: string) =>
    setActiveTag((prev) => (prev?.toLowerCase() === tag.toLowerCase() ? null : tag));

  const pinned = filtered.filter((n) => n.data.pinned);
  const rest = filtered.filter((n) => !n.data.pinned);

  const addNote = async () => {
    const text = draft.trim();
    if (!text) return;
    await createItemPersisted(createItem({ kind: 'note', ...splitNoteDraft(text) }));
    setDraft('');
  };

  const togglePin = async (note: Item) => {
    if (note.kind !== 'note') return;
    await patchItem(
      note.id,
      { data: { ...note.data, pinned: !note.data.pinned } },
      { silent: true, trackHistory: false },
    );
  };

  // Notes carry no children, so the card copy excludes them (#183).
  const duplicateNote = async (note: Item) => {
    const clone = await cloneItem(note, { includeDescendants: false });
    openEditor(clone);
  };

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="text-2xl font-bold text-fg">Notes</h1>
          <p className="text-sm text-muted">Quick capture and reference.</p>
        </div>
      </div>

      <div className="card space-y-2 p-3">
        <textarea
          className="input min-h-[72px]"
          aria-label="New note"
          placeholder="Jot something down… (first line becomes the title)"
          value={draft}
          onChange={(e) => setDraft(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) void addNote();
          }}
        />
        <div className="flex justify-end">
          <Button
            variant="primary"
            size="sm"
            className="whitespace-nowrap"
            onClick={() => void addNote()}
            disabled={!draft.trim()}
          >
            <Plus size={14} /> Add note
          </Button>
        </div>
      </div>

      {notes.length > 0 && (
        <div className="space-y-2">
          <div className="relative">
            <Search
              size={16}
              className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-muted"
            />
            <input
              type="search"
              className="input pl-9"
              placeholder="Search notes…"
              aria-label="Search notes"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
            />
          </div>
          <div className="flex flex-wrap items-center gap-1.5">
            {allTags.length > 0 && (
              <div className="flex flex-wrap gap-1.5" role="group" aria-label="Filter by tag">
                {allTags.map((tag) => (
                  <TagChip
                    key={tag}
                    tag={tag}
                    active={activeTag?.toLowerCase() === tag.toLowerCase()}
                    onSelect={selectTag}
                  />
                ))}
              </div>
            )}
            {isFiltering && (
              <Button variant="ghost" size="sm" onClick={clearFilters}>
                <X size={14} /> Clear filters
              </Button>
            )}
          </div>
        </div>
      )}

      {notes.length === 0 ? (
        <EmptyState
          icon={<StickyNote size={20} />}
          title="No notes yet"
          description="Capture a thought above, or pin important notes to the top."
        />
      ) : filtered.length === 0 ? (
        <EmptyState
          icon={<Search size={20} />}
          title="No matching notes"
          description="No notes match your search or filters. Try different words, or clear the filters to see every note."
          action={
            <Button variant="outline" size="sm" onClick={clearFilters}>
              <X size={14} /> Clear filters
            </Button>
          }
        />
      ) : (
        <div className="space-y-4">
          {pinned.length > 0 && (
            <section>
              <h2 className="mb-2 text-xs font-semibold uppercase tracking-wide text-muted">
                Pinned
              </h2>
              <NoteGrid
                notes={pinned}
                onOpen={openEditor}
                onPin={togglePin}
                onDuplicate={duplicateNote}
                activeTag={activeTag}
                onSelectTag={selectTag}
              />
            </section>
          )}
          {rest.length > 0 && (
            <section>
              <h2 className="mb-2 text-xs font-semibold uppercase tracking-wide text-muted">
                All notes
              </h2>
              <NoteGrid
                notes={rest}
                onOpen={openEditor}
                onPin={togglePin}
                onDuplicate={duplicateNote}
                activeTag={activeTag}
                onSelectTag={selectTag}
              />
            </section>
          )}
        </div>
      )}
    </div>
  );
}

function TagChip({
  tag,
  active,
  onSelect,
}: {
  tag: string;
  active: boolean;
  onSelect: (tag: string) => void;
}) {
  return (
    <button
      type="button"
      onClick={() => onSelect(tag)}
      aria-label={`Filter by tag ${tag}`}
      aria-pressed={active}
      className={cn(
        'rounded-full border px-2.5 py-1 text-[11px] font-medium transition-colors focus-visible:ring-2 focus-visible:ring-accent',
        active
          ? 'border-accent bg-accent text-accent-fg'
          : 'border-border bg-surface text-muted hover:bg-elevated hover:text-fg',
      )}
    >
      #{tag}
    </button>
  );
}

function NoteGrid({
  notes,
  onOpen,
  onPin,
  onDuplicate,
  activeTag,
  onSelectTag,
}: {
  notes: NoteItem[];
  onOpen: (item: Item) => void;
  onPin: (item: Item) => void;
  onDuplicate: (item: Item) => void;
  activeTag: string | null;
  onSelectTag: (tag: string) => void;
}) {
  return (
    <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-3">
      {notes.map((note) => (
        <div key={note.id} className="card group flex flex-col p-3">
          <div className="flex items-start justify-between gap-2">
            <button
              type="button"
              onClick={() => onOpen(note)}
              className="min-w-0 flex-1 py-0.5 text-left text-sm font-semibold text-fg hover:text-accent"
            >
              {note.title || 'Untitled note'}
            </button>
            <div className="flex shrink-0 items-center">
              <button
                type="button"
                onClick={() => onDuplicate(note)}
                aria-label={`Duplicate note ${note.title || 'Untitled note'}`}
                title="Duplicate note (children are not copied)"
                className="flex h-11 w-11 items-center justify-center rounded text-muted hover:text-accent focus-visible:ring-2 focus-visible:ring-accent"
              >
                <Copy size={14} />
              </button>
              <button
                type="button"
                onClick={() => onPin(note)}
                aria-label="Toggle pin"
                aria-pressed={note.data.pinned}
                className={cn(
                  'flex h-11 w-11 shrink-0 items-center justify-center rounded text-muted hover:text-accent focus-visible:ring-2 focus-visible:ring-accent',
                  note.data.pinned && 'text-accent',
                )}
              >
                <Pin size={14} />
              </button>
            </div>
          </div>
          {note.notes && (
            <p className="mt-1 line-clamp-4 whitespace-pre-wrap text-xs text-muted">{note.notes}</p>
          )}
          {note.tags.length > 0 && (
            <div className="mt-2 flex flex-wrap gap-1">
              {note.tags.map((tag) => (
                <TagChip
                  key={tag}
                  tag={tag}
                  active={activeTag?.toLowerCase() === tag.toLowerCase()}
                  onSelect={onSelectTag}
                />
              ))}
            </div>
          )}
        </div>
      ))}
    </div>
  );
}
