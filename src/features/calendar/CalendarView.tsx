import { useEffect, useMemo, useRef, useState, type ChangeEvent } from 'react';
import { useDraggable } from '@dnd-kit/core';
import {
  addDays,
  addMonths,
  addWeeks,
  addYears,
  dateKeyOf,
  eachDayOfInterval,
  endOfMonthDate,
  endOfWeek,
  endOfYearDate,
  formatDisplayDate,
  formatISODate,
  isSameMonth,
  parseLocalDate,
  startOfMonth,
  startOfWeek,
  startOfYear,
  formatTime,
} from '@/lib/date';
import { useItems, useSetting } from '@/hooks/useData';
import { useOccurrences } from '@/hooks/useOccurrences';
import { useTodayKey } from '@/hooks/useTodayKey';
import { useUiStore } from '@/store/useUiStore';
import { Droppable } from '@/features/shell/Droppable';
import { ItemCard } from '@/features/item/ItemCard';
import { Button } from '@/components/ui/Button';
import { EmptyState } from '@/components/ui/EmptyState';
import { createItem } from '@/domain/itemFactory';
import { matchesFilters } from '@/domain/filters';
import { KIND_META } from '@/features/item/kindMeta';
import { cn } from '@/lib/cn';
import { weekdayLabels } from '@/lib/labels';
import { ChevronLeft, ChevronRight, CalendarDays, Plus } from 'lucide-react';
import { settingsRepo } from '@/db/repository';
import { DEFAULT_SETTINGS, ITEM_KINDS } from '@/types';
import type { AppSettings, CalendarMode, ItemKind, Occurrence } from '@/types';

const CALENDAR_MODES: CalendarMode[] = ['day', 'week', 'month', 'year'];

const DATE_PRESETS = [
  { value: null, label: 'Any date' },
  { value: 'overdue', label: 'Overdue' },
  { value: 'today', label: 'Today' },
  { value: 'week', label: 'This week' },
  { value: 'nodate', label: 'No date' },
] as const;

const MONTH_CELL_LIMIT = 3;
const YEAR_CARD_LIMIT = 5;

/** Day an occurrence is shown on: its effective (override-adjusted) start, not its candidate key. */
function bucketKeyOf(occ: Occurrence): string {
  return dateKeyOf(occ.start) ?? occ.occKey;
}

// Month/week cell chip (#114): the chip itself is the drag activator; click opens the editor
// (PointerSensor 6px + `isDragging` guard separate click from drag). Mobile dots stay plain spans.
function CalendarChip({ occ, onClick }: { occ: Occurrence; onClick: () => void }) {
  const { item } = occ;
  const { attributes, listeners, setNodeRef, transform, isDragging } = useDraggable({
    id: `${item.id}:${occ.occKey}`,
    data: {
      dragType: 'item',
      item,
      occurrenceKey: occ.occKey,
      occStart: occ.start,
      occEnd: occ.end,
      occAllDay: occ.allDay,
    },
  });
  const meta = KIND_META[item.kind];
  const style = transform
    ? { transform: `translate3d(${transform.x}px, ${transform.y}px, 0)` }
    : undefined;
  return (
    <button
      ref={setNodeRef}
      type="button"
      onClick={() => {
        if (!isDragging) onClick();
      }}
      title={occ.title}
      {...listeners}
      {...attributes}
      style={style}
      className={cn(
        'block w-full cursor-grab truncate rounded border px-1.5 py-1 text-left text-[11px] leading-4 active:cursor-grabbing',
        meta.chipClass,
        isDragging && 'opacity-0',
        occ.status === 'done' && 'opacity-70 line-through',
        occ.status === 'cancelled' && 'opacity-50 line-through',
      )}
    >
      <span className="mr-1 inline-flex align-middle">
        <span aria-hidden="true" className={cn('h-2 w-2 rounded-full', meta.dotClass)} />
      </span>
      {formatTime(occ.start) && <span className="mr-1 font-medium">{formatTime(occ.start)}</span>}
      {occ.title}
    </button>
  );
}

export function CalendarView() {
  const items = useItems();
  const openEditor = useUiStore((s) => s.openEditor);
  const filters = useUiStore((s) => s.filters);
  const setFilters = useUiStore((s) => s.setFilters);
  const settings = useSetting<AppSettings>('app', DEFAULT_SETTINGS);
  const weekStartsOn = settings.weekStartsOn ?? DEFAULT_SETTINGS.weekStartsOn;
  const [currentDate, setCurrentDate] = useState(new Date());
  const [mode, setMode] = useState<CalendarMode>(DEFAULT_SETTINGS.calendarMode);
  const appliedAnchor = useRef<string | null>(null);
  const currentDateRef = useRef(currentDate);

  // #131: Day-mode today anchor follows; pinned anchors stay.
  const todayKeyLive = useTodayKey();
  const prevTodayRef = useRef(todayKeyLive);
  useEffect(() => {
    const prevToday = prevTodayRef.current;
    if (todayKeyLive === prevToday) return;
    prevTodayRef.current = todayKeyLive;
    if (mode !== 'day') return;
    if (formatISODate(currentDateRef.current) !== prevToday) return;
    const next = parseLocalDate(todayKeyLive);
    if (!next) return;
    currentDateRef.current = next;
    setCurrentDate(next);
  }, [todayKeyLive, mode]);

  // Restore the persisted mode/anchor once per stored anchor. Day mode keeps
  // today's initial date instead of applying a stale anchor on remount.
  useEffect(() => {
    const savedMode = CALENDAR_MODES.includes(settings.calendarMode)
      ? settings.calendarMode
      : DEFAULT_SETTINGS.calendarMode;
    setMode(savedMode);
    const anchor = settings.calendarAnchor ?? DEFAULT_SETTINGS.calendarAnchor;
    if (appliedAnchor.current === anchor) return;
    appliedAnchor.current = anchor;
    if (savedMode === 'day') return;
    const parsed = parseLocalDate(anchor);
    if (parsed) {
      currentDateRef.current = parsed;
      setCurrentDate(parsed);
    }
  }, [settings.calendarAnchor, settings.calendarMode]);

  const persistCalendar = (patch: Partial<AppSettings>) => {
    if (patch.calendarAnchor) appliedAnchor.current = patch.calendarAnchor;
    void settingsRepo.merge<AppSettings>('app', patch, DEFAULT_SETTINGS).catch(() => undefined);
  };
  const [expandedDay, setExpandedDay] = useState<string | null>(null);
  const [selectedDay, setSelectedDay] = useState<string | null>(null);
  const [jumpValue, setJumpValue] = useState(() => formatISODate(new Date()));
  const [hideCompleted, setHideCompleted] = useState(false);

  useEffect(() => {
    setJumpValue(formatISODate(currentDate));
  }, [currentDate]);

  const interval = useMemo(() => {
    switch (mode) {
      case 'day':
        return { from: currentDate, to: currentDate };
      case 'week':
        return {
          from: startOfWeek(currentDate, weekStartsOn),
          to: endOfWeek(currentDate, weekStartsOn),
        };
      case 'month': {
        const monthStart = startOfMonth(currentDate);
        const monthEnd = endOfMonthDate(currentDate);
        return {
          from: startOfWeek(monthStart, weekStartsOn),
          to: endOfWeek(monthEnd, weekStartsOn),
        };
      }
      default:
        return { from: startOfYear(currentDate), to: endOfYearDate(currentDate) };
    }
  }, [mode, currentDate, weekStartsOn]);

  const occurrences = useOccurrences(items, interval.from, interval.to);

  // #180/#159: one pipeline over occurrences. The shared store predicate
  // (kinds/statuses/priorities/tags + date presets, Lists ↔ Calendar) judges
  // each occurrence by its occKey (bucketKey via occKey fallback chain in
  // matchesFilters uses the passed occKey); #159 hide-completed composes on top.
  // Store kinds: empty = all kinds; a non-empty set allows only those kinds.
  const visibleOccurrences = useMemo(() => {
    return occurrences.filter(
      (occ) =>
        matchesFilters(occ.item, filters, occ.occKey, todayKeyLive) &&
        !(hideCompleted && (occ.status === 'done' || occ.status === 'cancelled')),
    );
  }, [occurrences, filters, hideCompleted, todayKeyLive]);

  // Decision (#180): toggle counts preserve #159 semantics — occurrences after
  // hide-completed only, kind-agnostic (and preset/kind/status-agnostic), so a
  // hidden kind still shows its count; pinned by tests.
  const kindCounts = useMemo(() => {
    const counts = new Map<ItemKind, number>();
    for (const occ of occurrences) {
      if (hideCompleted && (occ.status === 'done' || occ.status === 'cancelled')) continue;
      counts.set(occ.item.kind, (counts.get(occ.item.kind) ?? 0) + 1);
    }
    return counts;
  }, [occurrences, hideCompleted]);

  const toggleKind = (kind: ItemKind) =>
    setFilters({
      kinds: filters.kinds.includes(kind)
        ? filters.kinds.filter((k) => k !== kind)
        : [...filters.kinds, kind],
    });

  const byDay = useMemo(() => {
    const map = new Map<string, Occurrence[]>();
    for (const occ of visibleOccurrences) {
      const key = bucketKeyOf(occ);
      const list = map.get(key) ?? [];
      list.push(occ);
      map.set(key, list);
    }
    return map;
  }, [visibleOccurrences]);

  const step = (direction: 1 | -1) => {
    const base = currentDateRef.current;
    const next =
      mode === 'day'
        ? addDays(base, direction)
        : mode === 'week'
          ? addWeeks(base, direction)
          : mode === 'month'
            ? addMonths(base, direction)
            : addYears(base, direction);
    currentDateRef.current = next;
    setCurrentDate(next);
    persistCalendar({ calendarMode: mode, calendarAnchor: formatISODate(next) });
  };

  const goToday = () => {
    const now = new Date();
    currentDateRef.current = now;
    setCurrentDate(now);
    persistCalendar({ calendarMode: mode, calendarAnchor: formatISODate(now) });
  };

  const jumpToDate = (event: ChangeEvent<HTMLInputElement>) => {
    const value = event.target.value;
    setJumpValue(value);
    const parsed = parseLocalDate(value);
    if (!parsed || formatISODate(parsed) !== value) return;
    currentDateRef.current = parsed;
    setCurrentDate(parsed);
    persistCalendar({ calendarMode: mode, calendarAnchor: formatISODate(parsed) });
  };

  const title = useMemo(() => {
    if (mode === 'day') return formatDisplayDate(currentDate, 'EEEE, MMM d, yyyy');
    if (mode === 'week') {
      return `${formatDisplayDate(interval.from, 'MMM d')} – ${formatDisplayDate(interval.to, 'MMM d, yyyy')}`;
    }
    if (mode === 'month') return formatDisplayDate(currentDate, 'MMMM yyyy');
    return formatDisplayDate(currentDate, 'yyyy');
  }, [mode, currentDate, interval]);

  const addOn = (date: Date) => {
    openEditor(createItem({ kind: 'task', start: formatISODate(date) }));
  };

  // View-local selection (never persisted): the anchor above stays period-based (#150).
  const selectedDate = selectedDay ? parseLocalDate(selectedDay) : null;
  const selectedInView =
    selectedDay &&
    selectedDate &&
    selectedDay >= formatISODate(interval.from) &&
    selectedDay <= formatISODate(interval.to)
      ? selectedDay
      : null;

  return (
    <div className="space-y-3">
      <h1 className="text-2xl font-bold text-fg">Calendar</h1>
      <div className="card flex flex-wrap items-center justify-between gap-3 p-3">
        <div className="flex items-center gap-2">
          <div className="flex items-center rounded-lg border border-border">
            <Button variant="ghost" size="icon" onClick={() => step(-1)} aria-label="Previous">
              <ChevronLeft size={18} />
            </Button>
            <button
              type="button"
              onClick={goToday}
              className="touch-target min-h-6 px-2 text-xs font-medium text-muted hover:text-fg"
            >
              Today
            </button>
            <Button variant="ghost" size="icon" onClick={() => step(1)} aria-label="Next">
              <ChevronRight size={18} />
            </Button>
          </div>
          <h2 className="min-w-[10rem] text-base font-semibold text-fg">{title}</h2>
        </div>

        <div className="flex items-center gap-2">
          <label htmlFor="calendar-jump-to-date" className="text-xs font-medium text-muted">
            Jump to date
          </label>
          <input
            id="calendar-jump-to-date"
            type="date"
            className="input w-36"
            value={jumpValue}
            onChange={jumpToDate}
          />
        </div>

        <div className="flex rounded-lg border border-border p-0.5">
          {(['day', 'week', 'month', 'year'] as CalendarMode[]).map((m) => (
            <button
              key={m}
              type="button"
              aria-pressed={mode === m}
              onClick={() => {
                setMode(m);
                persistCalendar({
                  calendarMode: m,
                  calendarAnchor: formatISODate(currentDate),
                });
              }}
              className={cn(
                'rounded-md px-3 py-1 text-xs font-medium capitalize transition-colors',
                mode === m ? 'bg-accent text-accent-fg' : 'text-muted hover:text-fg',
              )}
            >
              {m}
            </button>
          ))}
        </div>
      </div>

      <div className="card flex flex-wrap items-center gap-2 p-3" aria-label="Calendar filters">
        <span className="text-xs font-semibold text-muted">Kinds</span>
        {ITEM_KINDS.map((kind) => {
          const meta = KIND_META[kind];
          const on = !filters.kinds.length || filters.kinds.includes(kind);
          return (
            <button
              key={kind}
              type="button"
              aria-pressed={on}
              aria-label={`${on ? 'Hide' : 'Show'} ${meta.label} items`}
              onClick={() => toggleKind(kind)}
              className={cn(
                'inline-flex min-h-6 items-center gap-1.5 rounded-full border px-2 py-0.5 text-xs font-medium',
                on
                  ? meta.chipClass
                  : 'border-border bg-elevated text-muted opacity-60 hover:opacity-100',
              )}
            >
              <span
                aria-hidden="true"
                className={cn('h-2 w-2 shrink-0 rounded-full', meta.dotClass, !on && 'bg-muted')}
              />
              {meta.label}
              <span>{kindCounts.get(kind) ?? 0}</span>
            </button>
          );
        })}
        <button
          type="button"
          aria-pressed={hideCompleted}
          aria-label="Hide completed items"
          onClick={() => setHideCompleted((v) => !v)}
          className={cn(
            'inline-flex min-h-6 items-center rounded-full border px-2 py-0.5 text-xs font-medium',
            hideCompleted
              ? 'border-accent bg-accent-soft text-fg'
              : 'border-border text-muted hover:text-fg',
          )}
        >
          Hide completed
        </button>
        <span className="flex items-center gap-1">
          <span className="text-xs font-semibold text-muted">Date</span>
          <span className="flex rounded-lg border border-border p-0.5">
            {DATE_PRESETS.map((preset) => (
              <button
                key={preset.label}
                type="button"
                aria-pressed={filters.datePreset === preset.value}
                aria-label={`Filter calendar by date ${preset.label}`}
                onClick={() => setFilters({ datePreset: preset.value })}
                className={cn(
                  'rounded-md px-2 py-0.5 text-xs font-medium',
                  filters.datePreset === preset.value
                    ? 'bg-accent text-accent-fg'
                    : 'text-muted hover:text-fg',
                )}
              >
                {preset.label}
              </button>
            ))}
          </span>
        </span>
      </div>

      {mode === 'year' ? (
        <YearView currentDate={currentDate} occurrences={visibleOccurrences} onOpen={openEditor} />
      ) : mode === 'day' ? (
        <div className="card p-4">
          <div className="mb-3 flex items-center justify-between">
            <h3 className="text-sm font-semibold text-fg">Agenda</h3>
            <Button variant="outline" size="sm" onClick={() => addOn(currentDate)}>
              <Plus size={14} /> Add
            </Button>
          </div>
          <AgendaList
            occurrences={byDay.get(formatISODate(currentDate)) ?? []}
            onEdit={openEditor}
            onAdd={() => addOn(currentDate)}
            droppableDay={formatISODate(currentDate)}
          />
        </div>
      ) : (
        <div className="card overflow-hidden">
          <div className="grid grid-cols-7 border-b border-border">
            {weekdayLabels(weekStartsOn).map((day) => (
              <div
                key={day}
                className="bg-elevated py-2 text-center text-xs font-semibold text-muted"
              >
                {day}
              </div>
            ))}
          </div>
          <div className="grid grid-cols-7">
            {eachDayOfInterval({ start: interval.from, end: interval.to }).map((day) => {
              const key = formatISODate(day);
              const dayOccurrences = byDay.get(key) ?? [];
              const inMonth = mode !== 'month' || isSameMonth(day, currentDate);
              const expanded = expandedDay === key;
              const shown = expanded ? dayOccurrences : dayOccurrences.slice(0, MONTH_CELL_LIMIT);
              return (
                <Droppable
                  key={key}
                  id={`day-${key}`}
                  data={{ dropType: 'day', dateKey: key }}
                  className={cn(
                    'min-h-[6.5rem] border-b border-r border-border p-1.5 transition-colors last:border-r-0',
                    !inMonth && 'bg-elevated/50 opacity-60',
                  )}
                  activeClassName="bg-accent-soft ring-1 ring-inset ring-accent"
                >
                  <div className="mb-1 flex items-center justify-between">
                    <button
                      type="button"
                      onClick={() => setSelectedDay(key)}
                      aria-label={`Select ${key}`}
                      aria-current={selectedDay === key ? 'date' : undefined}
                      className={cn(
                        '-my-2.5 -ml-2.5 flex h-11 w-11 items-center justify-center rounded-full focus-visible:ring-2 focus-visible:ring-accent',
                        selectedDay === key && 'ring-2 ring-accent',
                      )}
                    >
                      <span
                        className={cn(
                          'flex h-6 w-6 items-center justify-center rounded-full text-xs font-medium',
                          key === todayKeyLive ? 'bg-accent text-accent-fg' : 'text-muted',
                        )}
                      >
                        {day.getDate()}
                      </span>
                    </button>
                    <button
                      type="button"
                      onClick={() => addOn(day)}
                      aria-label={`Add item on ${key}`}
                      className="group/add -mx-3.5 -my-2.5 flex h-11 w-11 shrink-0 items-center justify-center rounded text-muted focus-visible:ring-2 focus-visible:ring-accent"
                    >
                      <span className="flex h-6 w-6 items-center justify-center rounded group-hover/add:bg-elevated group-hover/add:text-fg">
                        <Plus size={12} />
                      </span>
                    </button>
                  </div>
                  {/* Below sm the truncated chip titles are unreadable at ~48px/col;
                      show kind dots instead. The cell still selects via the same
                      #154 day button above, which opens the agenda panel. */}
                  {dayOccurrences.length > 0 && (
                    <div
                      data-testid="day-dots"
                      aria-hidden="true"
                      className="flex items-center gap-1 px-0.5 sm:hidden"
                    >
                      {dayOccurrences.slice(0, 3).map((occ) => (
                        <span
                          key={`${occ.item.id}-${occ.occKey}`}
                          className={cn(
                            'h-2 w-2 shrink-0 rounded-full',
                            KIND_META[occ.item.kind].dotClass,
                            occ.status === 'done' && 'opacity-50',
                            occ.status === 'cancelled' && 'opacity-40 ring-1 ring-muted',
                          )}
                        />
                      ))}
                      {dayOccurrences.length > 3 && (
                        <span className="text-[10px] leading-4 text-muted">
                          {dayOccurrences.length > 9 ? '+9' : `+${dayOccurrences.length - 3}`}
                        </span>
                      )}
                    </div>
                  )}
                  <div className="hidden space-y-1 sm:block">
                    {shown.map((occ) => (
                      <CalendarChip
                        key={`${occ.item.id}-${occ.occKey}`}
                        occ={occ}
                        onClick={() => openEditor(occ.item, occ.occKey)}
                      />
                    ))}
                    {dayOccurrences.length > MONTH_CELL_LIMIT && (
                      <button
                        type="button"
                        aria-expanded={expanded}
                        onClick={() => setExpandedDay((prev) => (prev === key ? null : key))}
                        className="block w-full truncate rounded px-1 py-1 text-left text-[10px] leading-4 text-muted hover:bg-elevated hover:text-accent"
                      >
                        {expanded
                          ? 'Show less'
                          : `+${dayOccurrences.length - MONTH_CELL_LIMIT} more`}
                      </button>
                    )}
                  </div>
                </Droppable>
              );
            })}
          </div>
          {selectedInView && selectedDate && (
            <div className="border-t border-border p-4" aria-label={`Agenda for ${selectedInView}`}>
              <div className="mb-3 flex items-center justify-between">
                <h3 className="text-sm font-semibold text-fg">
                  {formatDisplayDate(selectedDate, 'EEEE, MMM d, yyyy')}
                </h3>
                <Button variant="outline" size="sm" onClick={() => addOn(selectedDate)}>
                  <Plus size={14} /> Add
                </Button>
              </div>
              <AgendaList
                occurrences={byDay.get(selectedInView) ?? []}
                onEdit={openEditor}
                onAdd={() => addOn(selectedDate)}
                droppableDay={selectedInView}
              />
            </div>
          )}
        </div>
      )}
    </div>
  );
}

function AgendaList({
  occurrences,
  onEdit,
  onAdd,
  droppableDay,
}: {
  occurrences: Occurrence[];
  onEdit: (item: Occurrence['item'], occKey?: string | null) => void;
  onAdd: () => void;
  // #114 Part B: when set, the (non-empty) list is a drop target for that day (criterion 3:
  // dragging onto the day's agenda reschedules to that day). The empty state must stay a plain
  // empty state — a droppable around it would invite drops that do nothing (issue intent).
  droppableDay?: string | null;
}) {
  if (!occurrences.length) {
    return (
      <EmptyState
        icon={<CalendarDays size={20} />}
        title="Nothing scheduled"
        description="Tap New task to add something for this day."
        action={
          <Button variant="primary" size="sm" onClick={onAdd}>
            <Plus size={14} /> New task
          </Button>
        }
      />
    );
  }
  const body = (
    <div className="space-y-2">
      {occurrences
        .slice()
        .sort((a, b) => (a.start ?? a.occKey).localeCompare(b.start ?? b.occKey))
        .map((occ) => (
          <ItemCard
            key={`${occ.item.id}-${occ.occKey}`}
            item={occ.item}
            occurrenceKey={occ.occKey}
            start={occ.start}
            end={occ.end}
            allDay={occ.allDay}
            status={occ.status}
            showKind
            onEdit={onEdit}
          />
        ))}
    </div>
  );
  if (!droppableDay) return body;
  return (
    <Droppable
      id={`day-agenda-${droppableDay}`}
      data={{ dropType: 'day', dateKey: droppableDay }}
      className="rounded-lg"
      activeClassName="bg-accent-soft ring-1 ring-inset ring-accent"
    >
      {body}
    </Droppable>
  );
}

function YearView({
  currentDate,
  occurrences,
  onOpen,
}: {
  currentDate: Date;
  occurrences: Occurrence[];
  onOpen: (item: import('@/types').Item, occKey?: string | null) => void;
}) {
  const months = useMemo(
    () =>
      Array.from({ length: 12 }, (_, index) => {
        const from = new Date(currentDate.getFullYear(), index, 1);
        const to = endOfMonthDate(from);
        return { from, to, label: formatDisplayDate(from, 'MMMM') };
      }),
    [currentDate],
  );

  // One expansion over the whole year, bucketed by the occurrence's effective local month,
  // replaces twelve per-month expansions. `expandOccurrences` counts `count`/`until` from
  // the series start either way, and window membership already follows the effective start.
  const byMonth = useMemo(() => {
    const buckets: Occurrence[][] = Array.from({ length: 12 }, () => []);
    for (const occ of occurrences) {
      const index = Number(bucketKeyOf(occ).slice(5, 7)) - 1;
      if (index >= 0 && index < 12) buckets[index].push(occ);
    }
    return buckets;
  }, [occurrences]);

  return (
    <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4">
      {months.map((month, index) => (
        <YearMonthCard
          key={month.label}
          label={month.label}
          occurrences={byMonth[index]}
          onOpen={onOpen}
        />
      ))}
    </div>
  );
}

function YearMonthCard({
  label,
  occurrences,
  onOpen,
}: {
  label: string;
  occurrences: Occurrence[];
  onOpen: (item: import('@/types').Item, occKey?: string | null) => void;
}) {
  const [expanded, setExpanded] = useState(false);
  return (
    <div className="card p-3">
      <h3 className="mb-2 text-sm font-semibold text-fg">{label}</h3>
      <div className="space-y-1">
        {(expanded ? occurrences : occurrences.slice(0, YEAR_CARD_LIMIT)).map((occ) => (
          <button
            key={`${occ.item.id}-${occ.occKey}`}
            type="button"
            onClick={() => onOpen(occ.item, occ.occKey)}
            className="block w-full truncate py-1 text-left text-xs text-muted hover:text-accent"
          >
            <span className="mr-1 font-mono text-[10px]">
              {parseLocalDate(bucketKeyOf(occ))?.getDate()}
            </span>
            {occ.title}
          </button>
        ))}
        {occurrences.length === 0 && <p className="text-xs text-muted">No items</p>}
        {occurrences.length > YEAR_CARD_LIMIT && (
          <button
            type="button"
            aria-expanded={expanded}
            onClick={() => setExpanded((prev) => !prev)}
            className="block w-full truncate rounded px-1 py-1 text-left text-[10px] leading-4 text-muted hover:bg-elevated hover:text-accent"
          >
            {expanded ? 'Show less' : `+${occurrences.length - YEAR_CARD_LIMIT} more`}
          </button>
        )}
      </div>
    </div>
  );
}
