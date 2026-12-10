import { useMemo, useState } from 'react';
import { ChevronDown, ChevronRight, Plus } from 'lucide-react';
import { useItems, useSetting } from '@/hooks/useData';
import { settingsRepo } from '@/db/repository';
import { DEFAULT_SETTINGS, type AppSettings } from '@/types/settings';
import { useUiStore } from '@/store/useUiStore';
import {
  QUADRANT_IDS,
  QUADRANTS,
  itemsInQuadrant,
  priorityScore,
  quadrantOf,
} from '@/domain/eisenhower';
import { Droppable } from '@/features/shell/Droppable';
import { ItemCard } from '@/features/item/ItemCard';
import { Button } from '@/components/ui/Button';
import { Checkbox } from '@/components/ui/Form';
import { createItem } from '@/domain/itemFactory';
import { setPriority } from '@/domain/itemActions';
import { cn } from '@/lib/cn';
import type { QuadrantId } from '@/domain/eisenhower';
import type { Item } from '@/types';
import { nextOccurrence } from '@/domain/recurrence';
import {
  calendarDaysBetween,
  formatDisplayDate,
  parseLocalDate,
  relativeDayLabel,
} from '@/lib/date';

const QUADRANT_TEXT: Record<QuadrantId, string> = {
  q1: 'text-q1',
  q2: 'text-q2',
  q3: 'text-q3',
  q4: 'text-q4',
};

const QUADRANT_CARD_LIMIT = 5;

type MatrixSort = 'priority' | 'due' | 'updated';

interface DueInfo {
  /** Comparable epoch-ms timestamp; null = undated. */
  time: number | null;
  /** Calendar-day offset from today; negative = overdue. */
  days: number | null;
  label: string | null;
  overdue: boolean;
}

function dueInfoFor(item: Item, today: Date): DueInfo {
  let raw: string | null = item.dueAt ?? item.start;
  if (item.recurrence) raw = nextOccurrence(item, today)?.start ?? null;
  const parsed = parseLocalDate(raw);
  if (!parsed) return { time: null, days: null, label: null, overdue: false };
  const days = calendarDaysBetween(today, parsed);
  return {
    time: parsed.getTime(),
    days,
    label: `${formatDisplayDate(parsed, 'MMM d')} · ${relativeDayLabel(parsed, today)}`,
    overdue: days < 0,
  };
}

export function MatrixView() {
  const items = useItems();
  const openEditor = useUiStore((s) => s.openEditor);
  const settings = useSetting<AppSettings>('app', DEFAULT_SETTINGS);
  const hideDone = settings.matrixHideDone ?? DEFAULT_SETTINGS.matrixHideDone;
  const [collapsedQuadrants, setCollapsedQuadrants] = useState<
    Partial<Record<QuadrantId, boolean>>
  >({});
  const [showAllQuadrants, setShowAllQuadrants] = useState<Partial<Record<QuadrantId, boolean>>>(
    {},
  );
  const [sort, setSort] = useState<MatrixSort>('priority');
  const today = useMemo(() => new Date(), []);

  const dueById = useMemo(() => {
    const map = new Map<string, DueInfo>();
    for (const item of items) map.set(item.id, dueInfoFor(item, today));
    return map;
  }, [items, today]);

  const matrixItems = useMemo(() => {
    const filtered = items
      .filter((i) => ['task', 'event', 'bill'].includes(i.kind))
      .filter((i) => (hideDone ? i.status !== 'done' && i.status !== 'cancelled' : true));
    if (sort === 'due') {
      return filtered.sort((a, b) => {
        const da = dueById.get(a.id);
        const db = dueById.get(b.id);
        if (da?.time == null && db?.time == null)
          return priorityScore(b) - priorityScore(a) || b.updatedAt - a.updatedAt;
        if (da?.time == null) return 1;
        if (db?.time == null) return -1;
        return (
          da.time - db.time || priorityScore(b) - priorityScore(a) || b.updatedAt - a.updatedAt
        );
      });
    }
    if (sort === 'updated') {
      return filtered.sort(
        (a, b) => b.updatedAt - a.updatedAt || priorityScore(b) - priorityScore(a),
      );
    }
    return filtered.sort(
      (a, b) => priorityScore(b) - priorityScore(a) || b.updatedAt - a.updatedAt,
    );
  }, [items, hideDone, sort, dueById]);

  const addToQuadrant = (quadrant: QuadrantId) => {
    const meta = QUADRANTS[quadrant];
    openEditor(createItem({ kind: 'task', urgency: meta.urgency, importance: meta.importance }));
  };

  const quadrantOptions = QUADRANT_IDS.map((qid) => ({
    value: qid,
    label: QUADRANTS[qid].title,
  }));

  return (
    <div className="space-y-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div>
          <h1 className="text-2xl font-bold text-fg">Eisenhower Matrix</h1>
          <p className="text-sm text-muted">
            Drag items between quadrants, or use “Move to quadrant” on a card, to reprioritise.
          </p>
        </div>
        <div className="flex items-center gap-2">
          <label className="flex items-center gap-2 text-sm text-muted">
            Sort by
            <select
              aria-label="Sort matrix items"
              value={sort}
              onChange={(e) => setSort(e.target.value as MatrixSort)}
              className="input h-8 w-auto appearance-none rounded-md border-border bg-surface py-0 pl-2 pr-6 text-sm text-fg focus:border-transparent focus:outline-none focus:ring-2 focus:ring-accent"
            >
              <option value="priority">Priority</option>
              <option value="due">Due date</option>
              <option value="updated">Recently updated</option>
            </select>
          </label>
          <label className="flex items-center gap-2 text-sm text-muted">
            <Checkbox
              checked={hideDone}
              onChange={(e) => {
                void settingsRepo
                  .merge<AppSettings>('app', { matrixHideDone: e.target.checked }, DEFAULT_SETTINGS)
                  .catch(() => undefined);
              }}
            />
            Hide completed
          </label>
        </div>
      </div>

      <div className="grid grid-cols-1 gap-3 md:grid-cols-2">
        {QUADRANT_IDS.map((id) => {
          const meta = QUADRANTS[id];
          const quadrantItems = itemsInQuadrant(matrixItems, id);
          const isCollapsed = collapsedQuadrants[id] ?? false;
          const showAll = showAllQuadrants[id] ?? false;
          const visibleItems = showAll
            ? quadrantItems
            : quadrantItems.slice(0, QUADRANT_CARD_LIMIT);
          return (
            <Droppable
              key={id}
              id={id}
              data={{ dropType: 'quadrant', quadrantId: id }}
              disabled={isCollapsed}
              className={cn('card flex flex-col overflow-hidden', !isCollapsed && 'min-h-[16rem]')}
              activeClassName={cn('ring-2 ring-inset ring-accent')}
            >
              <div className="flex items-center justify-between border-b border-border bg-elevated px-3 py-2">
                <button
                  type="button"
                  aria-expanded={!isCollapsed}
                  aria-label={`${isCollapsed ? 'Expand' : 'Collapse'} ${meta.title} quadrant`}
                  className="flex min-w-0 items-center gap-2 text-left"
                  onClick={() => setCollapsedQuadrants((prev) => ({ ...prev, [id]: !isCollapsed }))}
                >
                  {isCollapsed ? (
                    <ChevronRight size={16} className="shrink-0 text-muted" />
                  ) : (
                    <ChevronDown size={16} className="shrink-0 text-muted" />
                  )}
                  <span className="min-w-0">
                    <h2
                      className={cn('text-sm font-bold uppercase tracking-wide', QUADRANT_TEXT[id])}
                    >
                      {meta.title}
                    </h2>
                    <span className="block truncate text-[11px] text-muted">{meta.subtitle}</span>
                  </span>
                </button>
                <span className="rounded-full bg-surface px-2 py-0.5 text-xs font-bold text-muted">
                  {quadrantItems.length}
                </span>
              </div>
              {!isCollapsed && (
                <>
                  <div className="flex-1 space-y-2 overflow-y-auto p-3">
                    {visibleItems.map((item) => (
                      <ItemCard
                        key={item.id}
                        item={item}
                        status={item.status}
                        due={dueById.get(item.id)?.label ?? null}
                        overdue={dueById.get(item.id)?.overdue ?? false}
                        quadrantSelect={{
                          currentQuadrantId: quadrantOf(item),
                          idPrefix: item.id,
                          options: quadrantOptions,
                          onChange: (quadrantId) => {
                            const meta = QUADRANTS[quadrantId as QuadrantId];
                            if (!meta) return;
                            void setPriority(item, meta.urgency, meta.importance);
                          },
                        }}
                        onEdit={(it) => openEditor(it)}
                      />
                    ))}
                    {quadrantItems.length === 0 && (
                      <p className="py-6 text-center text-xs italic text-muted">Drop items here</p>
                    )}
                    {quadrantItems.length > QUADRANT_CARD_LIMIT && (
                      <button
                        type="button"
                        aria-expanded={showAll}
                        onClick={() => setShowAllQuadrants((prev) => ({ ...prev, [id]: !showAll }))}
                        className="mt-1 text-xs font-medium text-accent hover:underline"
                      >
                        {showAll
                          ? 'Show less'
                          : `+${quadrantItems.length - QUADRANT_CARD_LIMIT} more`}
                      </button>
                    )}
                  </div>
                  <div className="border-t border-border p-2">
                    <Button
                      variant="ghost"
                      size="sm"
                      className="w-full border border-dashed border-border"
                      onClick={() => addToQuadrant(id)}
                    >
                      <Plus size={14} /> Add
                    </Button>
                  </div>
                </>
              )}
            </Droppable>
          );
        })}
      </div>
    </div>
  );
}
