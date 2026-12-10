import { useMemo, useRef, useState } from 'react';
import { ChevronDown, Minus, Plus, RotateCcw, Search, ShoppingCart, Trash2, X } from 'lucide-react';
import { useItems, useLists } from '@/hooks/useData';
import { useUiStore } from '@/store/useUiStore';
import { Button } from '@/components/ui/Button';
import { Dialog } from '@/components/ui/Dialog';
import { EmptyState } from '@/components/ui/EmptyState';
import { Checkbox, Field, Select } from '@/components/ui/Form';
import { createItem } from '@/domain/itemFactory';
import {
  addShoppingBatch,
  addShoppingItem,
  adjustShoppingQuantity,
  createItemPersisted,
  deleteItems,
  patchItem,
} from '@/domain/itemActions';
import { parseShoppingLines } from '@/domain/quickadd';
import { listRepo } from '@/db/repository';
import { newId } from '@/lib/id';
import { cn } from '@/lib/cn';
import { isKind } from '@/lib/itemValidation';
import { UNCATEGORISED_AISLE, compareAisles } from '@/lib/labels';
import type { Item, ShoppingItem } from '@/types';

export function ShoppingView() {
  const items = useItems();
  const lists = useLists();
  const openEditor = useUiStore((s) => s.openEditor);
  const [activeListId, setActiveListId] = useState<string>('all');
  const [draft, setDraft] = useState('');
  const [search, setSearch] = useState('');
  const [expandedPurchased, setExpandedPurchased] = useState<ReadonlySet<string>>(new Set());
  const [listDialogOpen, setListDialogOpen] = useState(false);
  const [newListName, setNewListName] = useState('');
  const listInputRef = useRef<HTMLInputElement>(null);

  const shoppingLists = useMemo(() => lists.filter((l) => l.kind === 'shopping'), [lists]);

  const shoppingItems = useMemo(
    () =>
      items
        .filter(isKind('shopping'))
        .filter((i) => !i.archivedAt)
        .filter((i) => activeListId === 'all' || i.listId === activeListId),
    [items, activeListId],
  );

  const query = search.trim().toLowerCase();
  const visibleItems = useMemo(() => {
    if (!query) return shoppingItems;
    return shoppingItems.filter(
      (i) =>
        i.title.toLowerCase().includes(query) ||
        (i.data.aisle || UNCATEGORISED_AISLE).toLowerCase().includes(query),
    );
  }, [shoppingItems, query]);

  const grouped = useMemo(() => {
    const map = new Map<string, { open: ShoppingItem[]; purchased: ShoppingItem[] }>();
    for (const item of visibleItems) {
      const aisle = item.data.aisle || UNCATEGORISED_AISLE;
      const bucket = map.get(aisle) ?? { open: [], purchased: [] };
      (item.data.purchased ? bucket.purchased : bucket.open).push(item);
      map.set(aisle, bucket);
    }
    return [...map.entries()].sort((a, b) => compareAisles(a[0], b[0]));
  }, [visibleItems]);

  const estimatedTotal = shoppingItems.reduce((sum, item) => {
    const data = item.data;
    return sum + (data.purchased ? 0 : (data.estPrice ?? 0) * (data.quantity || 1));
  }, 0);
  const purchasedCount = shoppingItems.filter((i) => i.data.purchased).length;
  const visiblePurchased = visibleItems.filter((i) => i.data.purchased).length;

  const togglePurchased = async (item: Item) => {
    if (item.kind !== 'shopping') return;
    await patchItem(
      item.id,
      { data: { ...item.data, purchased: !item.data.purchased } },
      {
        silent: true,
        trackHistory: false,
        undoToast: item.data.purchased
          ? `Unpurchased “${item.title}”`
          : `Purchased “${item.title}”`,
      },
    );
  };

  const addItem = async () => {
    const { items: parsedItems, failures } = parseShoppingLines(draft);
    if (!parsedItems.length && !failures.length) return;
    const listId =
      activeListId !== 'all' ? activeListId : (shoppingLists[0]?.id ?? (await ensureDefaultList()));
    if (failures.length) {
      const detail = failures.map((f) => `Line ${f.line}: “${f.raw}”`).join(', ');
      useUiStore
        .getState()
        .pushToast({ message: `Couldn’t add ${detail} — fix or remove it`, tone: 'error' });
      return;
    }
    if (parsedItems.length === 1) {
      const line = parsedItems[0];
      await addShoppingItem(
        createItem({
          kind: 'shopping',
          title: line.title,
          listId,
          tags: line.tags,
          data: {
            quantity: line.quantity,
            ...(line.unit ? { unit: line.unit } : {}),
            purchased: false,
          },
        }),
      );
    } else await addShoppingBatch(parsedItems, listId);
    setDraft('');
  };

  const draftPreview = useMemo(() => parseShoppingLines(draft), [draft]);

  const ensureDefaultList = async (): Promise<string | null> => {
    const existing = shoppingLists[0];
    if (existing) return existing.id;
    const id = newId();
    await listRepo.create({
      id,
      name: 'Groceries',
      kind: 'shopping',
      color: 'accent',
      icon: 'cart',
      order: lists.length,
      archivedAt: null,
      createdAt: Date.now(),
      updatedAt: Date.now(),
    });
    return id;
  };

  /** Add-again: fresh unpurchased copy, qty preserved (direct persist bypasses #153 merge). */
  const addAgain = async (item: ShoppingItem) =>
    createItemPersisted(
      createItem({
        kind: 'shopping',
        title: item.title,
        listId: item.listId,
        data: {
          ...item.data,
          quantity: Number.isFinite(item.data.quantity) ? item.data.quantity : 1,
          purchased: false,
        },
      }),
    );

  const togglePurchasedSection = (aisle: string) =>
    setExpandedPurchased((prev) => {
      const next = new Set(prev);
      if (next.has(aisle)) next.delete(aisle);
      else next.add(aisle);
      return next;
    });

  const clearPurchased = async () => {
    const purchased = shoppingItems.filter((i) => i.data.purchased);
    await deleteItems(purchased);
  };

  const openListDialog = () => {
    setNewListName('');
    setListDialogOpen(true);
  };

  const addList = async () => {
    const name = newListName.trim();
    if (!name) return;
    const id = newId();
    await listRepo.create({
      id,
      name,
      kind: 'shopping',
      color: 'accent',
      icon: 'cart',
      order: lists.length,
      archivedAt: null,
      createdAt: Date.now(),
      updatedAt: Date.now(),
    });
    setActiveListId(id);
    setNewListName('');
    setListDialogOpen(false);
  };

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div>
          <h1 className="text-2xl font-bold text-fg">Shopping</h1>
          <p className="text-sm text-muted">
            {query
              ? `${visiblePurchased}/${visibleItems.length} purchased · ${shoppingItems.length} total · est. ${estimatedTotal.toFixed(2)}`
              : `${purchasedCount}/${shoppingItems.length} purchased · est. ${estimatedTotal.toFixed(2)}`}
          </p>
        </div>
        <div className="flex items-center gap-2">
          <Select
            className="w-auto"
            aria-label="Filter by list"
            value={activeListId}
            onChange={(e) => setActiveListId(e.target.value)}
            options={[
              { value: 'all', label: 'All lists' },
              ...shoppingLists.map((l) => ({ value: l.id, label: l.name })),
            ]}
          />
          <Button variant="outline" size="sm" onClick={openListDialog}>
            <Plus size={14} /> List
          </Button>
          <Button
            variant="ghost"
            size="sm"
            onClick={() => void clearPurchased()}
            disabled={!purchasedCount}
          >
            <Trash2 size={14} /> Clear purchased
          </Button>
        </div>
      </div>

      <div className="relative flex-1">
        <Search size={16} className="absolute left-3 top-1/2 -translate-y-1/2 text-muted" />
        <input
          className="input pl-9 pr-9"
          aria-label="Search shopping items"
          placeholder="Search by title or aisle…"
          value={search}
          onChange={(e) => setSearch(e.target.value)}
        />
        {search && (
          <button
            type="button"
            aria-label="Clear search"
            onClick={() => setSearch('')}
            className="absolute right-2 top-1/2 -translate-y-1/2 p-1 text-muted hover:text-fg"
          >
            <X size={14} />
          </button>
        )}
      </div>

      <div className="card space-y-2 p-3">
        <div className="flex items-start gap-2">
          <textarea
            rows={3}
            className="input flex-1 resize-y"
            aria-label="Add shopping item"
            placeholder="Add item and press Enter (e.g. milk 2L) — one item per line"
            value={draft}
            onChange={(e) => setDraft(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) {
                e.preventDefault();
                void addItem();
              }
            }}
          />
          <Button
            variant="primary"
            onClick={() => void addItem()}
            disabled={!draft.trim() || draftPreview.failures.length > 0}
          >
            <Plus size={14} />{' '}
            {draft.trim()
              ? `Add ${draftPreview.count} item${draftPreview.count === 1 ? '' : 's'}`
              : 'Add'}
          </Button>
        </div>
        {draft.trim() && (
          <p className="text-xs text-muted" role="status">
            {draftPreview.count} item{draftPreview.count === 1 ? '' : 's'} ready
            {draftPreview.failures.length
              ? ` · ${draftPreview.failures.length} line${draftPreview.failures.length === 1 ? '' : 's'} to fix: ${draftPreview.failures.map((f) => `Line ${f.line} “${f.raw}”`).join(', ')}`
              : ''}
          </p>
        )}
      </div>

      {shoppingItems.length === 0 ? (
        <EmptyState
          icon={<ShoppingCart size={20} />}
          title="Your list is empty"
          description="Add groceries with quantity and aisle, or use quick add with #groceries."
        />
      ) : (
        <div className="grid grid-cols-1 gap-4 md:grid-cols-2 xl:grid-cols-3">
          {grouped.map(([aisle, { open, purchased }]) => (
            <section key={aisle} className="card p-3">
              <h2 className="mb-2 text-xs font-semibold uppercase tracking-wide text-muted">
                {aisle}
              </h2>
              <div className="space-y-1">
                {open.map((item) => {
                  const data = item.data;
                  const qty = Number.isFinite(data.quantity) ? data.quantity : 1;
                  return (
                    <div key={item.id} className="flex items-center gap-2 rounded-lg px-1 py-1.5">
                      <Checkbox
                        checked={data.purchased}
                        onChange={() => void togglePurchased(item)}
                        aria-label={`Mark ${item.title} purchased`}
                      />
                      <button
                        type="button"
                        onClick={() => openEditor(item)}
                        className={cn(
                          'min-w-0 flex-1 truncate py-0.5 text-left text-sm',
                          data.purchased ? 'text-muted line-through' : 'text-fg',
                        )}
                      >
                        {item.title}
                      </button>
                      <div className="flex shrink-0 items-center gap-1">
                        <Button
                          variant="outline"
                          size="icon"
                          className="h-11 w-11"
                          aria-label={`Decrease quantity of ${item.title} by 1`}
                          disabled={qty <= 0}
                          onClick={() => void adjustShoppingQuantity(item.id, -1)}
                        >
                          <Minus size={16} />
                        </Button>
                        <span className="min-w-8 text-center text-sm text-fg">
                          {qty}
                          {data.unit ? ` ${data.unit}` : ''}
                        </span>
                        <Button
                          variant="outline"
                          size="icon"
                          className="h-11 w-11"
                          aria-label={`Increase quantity of ${item.title} by 1`}
                          onClick={() => void adjustShoppingQuantity(item.id, 1)}
                        >
                          <Plus size={16} />
                        </Button>
                      </div>
                      {data.estPrice != null && (
                        <span className="text-xs text-muted">${data.estPrice.toFixed(2)}</span>
                      )}
                    </div>
                  );
                })}
              </div>
              {purchased.length > 0 && (
                <div className="mt-2 border-t border-border pt-2">
                  <button
                    type="button"
                    aria-expanded={expandedPurchased.has(aisle)}
                    aria-label={`Purchased in ${aisle} (${purchased.length})`}
                    onClick={() => togglePurchasedSection(aisle)}
                    className="flex w-full items-center gap-1 text-left text-xs font-semibold uppercase tracking-wide text-muted"
                  >
                    <ChevronDown
                      size={14}
                      className={cn(
                        'shrink-0 transition-transform',
                        expandedPurchased.has(aisle) && 'rotate-180',
                      )}
                    />
                    Purchased ({purchased.length})
                  </button>
                  {expandedPurchased.has(aisle) && (
                    <>
                      <div className="mt-1 space-y-1">
                        {purchased.map((item) => (
                          <div key={item.id} className="flex items-center gap-2 px-1 py-1 text-sm">
                            <Checkbox
                              checked={item.data.purchased}
                              onChange={() => void togglePurchased(item)}
                              aria-label={`Mark ${item.title} purchased`}
                            />
                            <span className="min-w-0 flex-1 truncate text-muted line-through">
                              {item.title}
                            </span>
                            <span className="shrink-0 text-xs text-muted">
                              ×{Number.isFinite(item.data.quantity) ? item.data.quantity : 1}
                            </span>
                            <Button
                              variant="ghost"
                              size="sm"
                              aria-label={`Add again ${item.title}`}
                              onClick={() => void addAgain(item)}
                            >
                              <RotateCcw size={14} /> Add again
                            </Button>
                          </div>
                        ))}
                      </div>
                      <div className="mt-1 flex justify-end">
                        <Button
                          variant="ghost"
                          size="sm"
                          onClick={() => void clearPurchased()}
                          disabled={!purchasedCount}
                        >
                          <Trash2 size={14} /> Clear purchased
                        </Button>
                      </div>
                    </>
                  )}
                </div>
              )}
            </section>
          ))}
        </div>
      )}

      <Dialog
        open={listDialogOpen}
        onClose={() => setListDialogOpen(false)}
        title="New shopping list"
        size="sm"
        initialFocusRef={listInputRef}
        footer={
          <div className="flex justify-end gap-2">
            <Button variant="ghost" onClick={() => setListDialogOpen(false)}>
              Cancel
            </Button>
            <Button variant="primary" disabled={!newListName.trim()} onClick={() => void addList()}>
              Create
            </Button>
          </div>
        }
      >
        <Field label="List name">
          <input
            ref={listInputRef}
            className="input"
            value={newListName}
            onChange={(e) => setNewListName(e.target.value)}
            onKeyDown={(e) => e.key === 'Enter' && void addList()}
            placeholder="Groceries"
          />
        </Field>
      </Dialog>
    </div>
  );
}
