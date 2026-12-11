import React from 'react';
import { useDraggable } from '@dnd-kit/core';
import { Clock, Repeat } from 'lucide-react';
import type { Item, ItemStatus } from '@/types';
import { cn } from '@/lib/cn';
import { Badge } from '@/components/ui/Badge';
import { KIND_META } from './kindMeta';
import { ITEM_STATUS_LABELS } from '@/lib/labels';
import { describeRecurrence } from '@/domain/quickadd';
import { resolveOccurrenceStatus, resolveOccurrenceTitle } from '@/domain/recurrence';
import { resolveCardTime } from './cardTime';
import { toggleDone } from '@/domain/itemActions';

export interface ItemCardProps {
  item: Item;
  occurrenceKey?: string | null;
  /** Resolved occurrence start; overrides `item.start` for the time label. */
  start?: string | null;
  // Effective occurrence bounds for a calendar agenda row; a day-cell drop reschedules via rescheduleToDay (#114 Part B).
  end?: string | null;
  allDay?: boolean;
  status?: ItemStatus;
  /** Matrix-only due label (date + relative); other views omit it. */
  due?: string | null;
  overdue?: boolean;
  compact?: boolean;
  showKind?: boolean;
  showStatus?: boolean;
  showMeta?: boolean;
  dragDisabled?: boolean;
  className?: string;
  quadrantSelect?: {
    currentQuadrantId: string;
    idPrefix: string;
    options: Array<{ value: string; label: string }>;
    onChange: (quadrantId: string) => void;
  };
  onEdit?: (item: Item, occurrenceKey?: string | null) => void;
}

export function ItemCard({
  item,
  occurrenceKey = null,
  start,
  end,
  allDay,
  status,
  due,
  overdue,
  compact,
  showKind = false,
  showStatus = false,
  showMeta = true,
  dragDisabled = false,
  className,
  quadrantSelect,
  onEdit,
}: ItemCardProps) {
  const { attributes, listeners, setNodeRef, transform, isDragging } = useDraggable({
    id: occurrenceKey ? `${item.id}:${occurrenceKey}` : item.id,
    // Pass effective bounds only for occurrence cards; plain items (e.g. ListView rows) carry series values.
    data: {
      dragType: 'item',
      item,
      occurrenceKey,
      ...(occurrenceKey && start !== undefined
        ? { occStart: start, occEnd: end ?? null, occAllDay: allDay }
        : {}),
    },
    disabled: dragDisabled,
  });

  // Resolve the occurrence the same way the calendar and stats do, so the checkbox cannot
  // disagree with the status shown next to it.
  const effectiveStatus =
    status ?? (occurrenceKey ? resolveOccurrenceStatus(item, occurrenceKey).status : item.status);
  const done = effectiveStatus === 'done';
  const title = occurrenceKey ? resolveOccurrenceTitle(item, occurrenceKey) : item.title;
  const kind = KIND_META[item.kind];
  const time = resolveCardTime(start, item.start);
  const recurrenceLabel = describeRecurrence(item.recurrence);

  const style = transform
    ? { transform: `translate3d(${transform.x}px, ${transform.y}px, 0)` }
    : undefined;

  return (
    <div
      ref={setNodeRef}
      style={style}
      className={cn(
        'group relative rounded-lg border border-border bg-surface p-2.5 text-left shadow-sm transition-shadow hover:shadow-md',
        done && 'opacity-70',
        isDragging && 'z-50 opacity-0',
        className,
      )}
    >
      <div className="flex items-start gap-2">
        <button
          type="button"
          aria-label={done ? 'Mark as not done' : 'Mark as done'}
          onClick={(e) => {
            e.stopPropagation();
            void toggleDone(item, occurrenceKey);
          }}
          className={cn(
            // 44x44 target; the negative margins keep the card's original 16px footprint.
            'group/toggle -mb-3.5 -ml-3.5 -mr-3.5 -mt-3 flex h-11 w-11 shrink-0 items-center justify-center rounded-full focus-visible:ring-2 focus-visible:ring-accent',
          )}
        >
          <span
            className={cn(
              'flex h-4 w-4 items-center justify-center rounded-full border motion-safe:transition-colors',
              done
                ? 'border-success bg-success text-accent-fg'
                : 'border-border group-hover/toggle:border-accent',
            )}
          >
            {done && (
              <svg viewBox="0 0 12 12" className="h-2.5 w-2.5 fill-none stroke-current stroke-[2]">
                <path d="M2 6l3 3 5-6" />
              </svg>
            )}
          </span>
        </button>

        <button
          type="button"
          className="min-w-0 flex-1 cursor-pointer text-left"
          onClick={() => {
            if (!isDragging) onEdit?.(item, occurrenceKey);
          }}
          {...listeners}
          {...attributes}
        >
          <div className="flex items-center gap-1.5">
            {showKind && <kind.icon size={12} className="shrink-0 text-muted" />}
            <span
              className={cn(
                'min-w-0 flex-1 truncate text-sm font-medium text-fg',
                done && 'text-muted line-through',
              )}
            >
              {title || 'Untitled'}
            </span>
          </div>

          {showMeta && (
            <div className="mt-1 flex flex-wrap items-center gap-1.5">
              {time && (
                <span className="inline-flex items-center gap-1 text-[0.6875rem] font-medium text-muted">
                  <Clock size={10} /> {time}
                </span>
              )}
              {due && (
                <span
                  className={cn(
                    'inline-flex items-center gap-1 text-[0.6875rem] font-medium',
                    overdue ? 'text-danger' : 'text-muted',
                  )}
                >
                  {due}
                </span>
              )}
              {recurrenceLabel && !compact && (
                <span className="inline-flex items-center gap-1 text-[0.6875rem] text-muted">
                  <Repeat size={10} /> {recurrenceLabel}
                </span>
              )}
              {item.tags.slice(0, 3).map((tag) => (
                <Badge key={tag} tone="muted" className="px-1.5 py-0 text-[0.625rem]">
                  #{tag}
                </Badge>
              ))}
              {showStatus && (
                <Badge tone={done ? 'success' : 'default'} className="px-1.5 py-0 text-[0.625rem]">
                  {ITEM_STATUS_LABELS[effectiveStatus]}
                </Badge>
              )}
            </div>
          )}
        </button>
      </div>
      {quadrantSelect && (
        <div
          className="mt-2 flex items-center gap-2"
          onPointerDown={(e) => e.stopPropagation()}
          onTouchStart={(e) => e.stopPropagation()}
          onKeyDown={(e) => e.stopPropagation()}
          onClick={(e) => e.stopPropagation()}
        >
          <label
            htmlFor={`${quadrantSelect.idPrefix}-quadrant`}
            className="shrink-0 text-[0.6875rem] font-medium text-muted"
          >
            Move to quadrant
          </label>
          <div className="relative">
            <select
              id={`${quadrantSelect.idPrefix}-quadrant`}
              value={quadrantSelect.currentQuadrantId}
              onChange={(e) => quadrantSelect.onChange(e.target.value)}
              className="input h-7 w-auto appearance-none rounded-md border-border bg-surface py-0 pl-2 pr-6 text-[0.6875rem] text-fg focus:border-transparent focus:outline-none focus:ring-2 focus:ring-accent"
            >
              {quadrantSelect.options.map((option) => (
                <option key={option.value} value={option.value}>
                  {option.label}
                </option>
              ))}
            </select>
            <span
              aria-hidden="true"
              className="pointer-events-none absolute inset-y-0 right-1.5 flex items-center text-muted"
            >
              <svg viewBox="0 0 12 12" className="h-3 w-3 fill-none stroke-current stroke-[1.5]">
                <path d="M3 4.5l3 3 3-3" />
              </svg>
            </span>
          </div>
        </div>
      )}
    </div>
  );
}
