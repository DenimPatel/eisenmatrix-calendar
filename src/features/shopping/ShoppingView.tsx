import { useMemo, useRef, useState } from 'react';
import { Minus, Plus, ShoppingCart, Trash2 } from 'lucide-react';
import { useItems, useLists } from '@/hooks/useData';
import { useUiStore } from '@/store/useUiStore';
import { Button } from '@/components/ui/Button';
import { Dialog } from '@/components/ui/Dialog';
import { EmptyState } from '@/components/ui/EmptyState';
import { Checkbox, Field, Select } from '@/components/ui/Form';
import { createItem } from '@/domain/itemFactory';
import {
  addShoppingItem,
  adjustShoppingQuantity,
  deleteItems,
  patchItem,
} from '@/domain/itemActions';
import { listRepo } from '@/db/repository';
import { newId } from '@/lib/id';
import { cn } from '@/lib/cn';
import { isKind } from '@/lib/itemValidation';
import type { Item, ShoppingItem } from '@/types';

export function ShoppingView() {
  const items = useItems();
  const lists = useLists();
  const openEditor = useUiStore((s) => s.openEditor);
  const [activeListId, setActiveListId] = useState<string>('all');
  const [draft, setDraft] = useState('');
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

  const grouped = useMemo(() => {
    const map = new Map<string, ShoppingItem[]>();
    for (const item of shoppingItems) {
      const aisle = item.data.aisle || 'Uncategorised';
      const list = map.get(aisle) ?? [];
      list.push(item);
      map.set(aisle, list);
    }
    return [...map.entries()].sort((a, b) => a[0].localeCompare(b[0]));
  }, [shoppingItems]);

  const estimatedTotal = shoppingItems.reduce((sum, item) => {
    const data = item.data;
    return sum + (data.purchased ? 0 : (data.estPrice ?? 0) * (data.quantity || 1));
  }, 0);
  const purchasedCount = shoppingItems.filter((i) => i.data.purchased).length;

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
    const title = draft.trim();
    if (!title) return;
    const listId =
      activeListId !== 'all' ? activeListId : (shoppingLists[0]?.id ?? (await ensureDefaultList()));
    await addShoppingItem(createItem({ kind: 'shopping', title, listId }));
    setDraft('');
  };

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
            {purchasedCount}/{shoppingItems.length} purchased · est. {estimatedTotal.toFixed(2)}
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

      <div className="card flex gap-2 p-3">
        <input
          className="input"
          aria-label="Add shopping item"
          placeholder="Add item and press Enter (e.g. milk 2L)"
          value={draft}
          onChange={(e) => setDraft(e.target.value)}
          onKeyDown={(e) => e.key === 'Enter' && void addItem()}
        />
        <Button variant="primary" onClick={() => void addItem()}>
          <Plus size={14} /> Add
        </Button>
      </div>

      {shoppingItems.length === 0 ? (
        <EmptyState
          icon={<ShoppingCart size={20} />}
          title="Your list is empty"
          description="Add groceries with quantity and aisle, or use quick add with #groceries."
        />
      ) : (
        <div className="grid grid-cols-1 gap-4 md:grid-cols-2 xl:grid-cols-3">
          {grouped.map(([aisle, aisleItems]) => (
            <section key={aisle} className="card p-3">
              <h2 className="mb-2 text-xs font-semibold uppercase tracking-wide text-muted">
                {aisle}
              </h2>
              <div className="space-y-1">
                {aisleItems.map((item) => {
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
