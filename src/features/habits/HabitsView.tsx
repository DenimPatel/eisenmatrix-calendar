import { useMemo } from 'react';
import { Flame, Plus } from 'lucide-react';
import { useItems, useSetting } from '@/hooks/useData';
import { useUiStore } from '@/store/useUiStore';
import { Button } from '@/components/ui/Button';
import { EmptyState } from '@/components/ui/EmptyState';
import { Badge } from '@/components/ui/Badge';
import { createItem } from '@/domain/itemFactory';
import { expandOccurrences } from '@/domain/recurrence';
import { habitPeriodProgress, habitStreak } from '@/domain/stats';
import {
  restHabitOccurrences,
  toggleHabitOccurrence,
  toggleHabitOccurrenceOn,
} from '@/domain/itemActions';
import {
  addDays,
  endOfDay,
  formatDisplayDate,
  formatISODate,
  parseLocalDate,
  startOfWeek,
} from '@/lib/date';
import { useTodayKey } from '@/hooks/useTodayKey';
import { cn } from '@/lib/cn';
import { streakUnit, weekdayFullLabels, weekdayLabels } from '@/lib/labels';
import { DEFAULT_SETTINGS } from '@/types/settings';
import type { AppSettings, HabitItem, Item } from '@/types';

const WEEKS = 12;
const DAYS = WEEKS * 7;

/** Shared shade mapping so the legend and the heatmap can never drift apart. */
function intensityClass(intensity: number): string {
  if (intensity <= 0) return 'bg-border';
  if (intensity === 1) return 'bg-emerald-200 dark:bg-emerald-900';
  if (intensity === 2) return 'bg-emerald-300 dark:bg-emerald-800';
  if (intensity === 3) return 'bg-emerald-500 dark:bg-emerald-600';
  return 'bg-emerald-600 dark:bg-emerald-400';
}

const INTENSITY_LEVELS = [0, 1, 2, 3, 4] as const;

const RESTED_CLASS = 'bg-amber-200 dark:bg-amber-800';

function HeatmapLegend() {
  return (
    <div className="mt-2 flex items-center gap-1.5 text-[10px] text-muted">
      <span>Less</span>
      <div className="flex items-center gap-0.5" aria-hidden="true">
        {INTENSITY_LEVELS.map((level) => (
          <span key={level} className={cn('h-3.5 w-3.5 rounded-sm', intensityClass(level))} />
        ))}
      </div>
      <span>More</span>
      <span className="ml-1">0&ndash;4+ completions per day</span>
      <div className={cn('ml-2 h-3.5 w-3.5 rounded-sm', RESTED_CLASS)} aria-hidden="true" />
      <span>Rested (planned)</span>
    </div>
  );
}

export function HabitsView() {
  const items = useItems();
  const openEditor = useUiStore((s) => s.openEditor);
  const settings = useSetting<AppSettings>('app', DEFAULT_SETTINGS);
  const weekStartsOn = settings.weekStartsOn;

  const habits = useMemo(
    () => items.filter((i): i is HabitItem => i.kind === 'habit' && !i.archivedAt),
    [items],
  );
  // #131: live local today.
  const today = useTodayKey();
  const todayDate = useMemo(() => parseLocalDate(today) ?? new Date(), [today]);
  const backfillFrom = formatISODate(addDays(todayDate, -7));

  const windowStart = useMemo(
    () => addDays(startOfWeek(todayDate, weekStartsOn), -(WEEKS - 1) * 7),
    [todayDate, weekStartsOn],
  );
  const windowEnd = useMemo(() => endOfDay(todayDate), [todayDate]);

  const days = useMemo(() => {
    const out: Date[] = [];
    for (let i = 0; i < DAYS; i++) out.push(addDays(windowStart, i));
    return out;
  }, [windowStart]);

  const weekStarts = useMemo(
    () => Array.from({ length: WEEKS }, (_, week) => days[week * 7]),
    [days],
  );

  const habitData = useMemo(
    () =>
      habits.map((habit) => {
        const occurrences = expandOccurrences(habit, windowStart, windowEnd);
        const doneByDay = new Map<string, number>();
        for (const occ of occurrences) {
          const c = occ.count ?? 0;
          if (c > 0) doneByDay.set(occ.occKey, (doneByDay.get(occ.occKey) ?? 0) + c);
        }
        const excepted = new Set(habit.recurrence?.exceptions ?? []);
        const rested = new Set(
          excepted.size && habit.recurrence
            ? expandOccurrences(
                { ...habit, recurrence: { ...habit.recurrence, exceptions: [] } },
                windowStart,
                windowEnd,
              )
                .map((occ) => occ.occKey)
                .filter((key) => excepted.has(key))
            : [],
        );
        return {
          habit,
          doneByDay,
          scheduled: new Set(occurrences.map((occ) => occ.occKey)),
          rested,
          restedToday: rested.has(today),
          streak: habitStreak(habit, todayDate),
          scheduledToday: occurrences.some((occ) => occ.occKey === today),
          period: habitPeriodProgress(habit, todayDate, occurrences),
        };
      }),
    [habits, windowStart, windowEnd, today, todayDate],
  );

  const dueTodayCount = habitData.filter((row) => row.scheduledToday).length;
  const doneDueToday = habitData.filter((row) => row.scheduledToday && row.period.done).length;

  const markToday = async (habit: Item) => {
    await toggleHabitOccurrence(habit);
  };

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="text-2xl font-bold text-fg">Habits</h1>
          <p className="text-sm text-muted">Don't break the chain.</p>
          {habits.length > 0 && (
            <p className="text-sm text-muted">
              {doneDueToday}/{dueTodayCount} done today
            </p>
          )}
        </div>
        <Button
          variant="primary"
          size="sm"
          className="whitespace-nowrap"
          onClick={() => openEditor(createItem({ kind: 'habit', start: today }))}
        >
          <Plus size={14} /> New habit
        </Button>
      </div>

      {habits.length === 0 ? (
        <EmptyState
          icon={<Flame size={20} />}
          title="No habits yet"
          description="Create a habit with a target per day, week, or month."
          action={
            <Button
              variant="outline"
              size="sm"
              onClick={() => openEditor(createItem({ kind: 'habit', start: today }))}
            >
              <Plus size={14} /> New habit
            </Button>
          }
        />
      ) : (
        <div className="space-y-4">
          {habitData.map((row) => {
            const {
              habit,
              doneByDay,
              scheduled,
              rested,
              restedToday,
              streak,
              scheduledToday,
              period,
            } = row;
            const isCount = period.target > 1;
            const doneToday = period.done;
            const periodCount = period.count;
            const tapLabel = isCount
              ? doneToday
                ? `Reset ${periodCount}/${period.target}: ${habit.title || 'habit'}`
                : `${habit.title || 'habit'}, ${periodCount} of ${period.target} done ${habit.data.target.per === 'day' ? 'today' : `this ${habit.data.target.per}`}, tap to increment`
              : undefined;
            return (
              <div key={habit.id} className="card p-4">
                <div className="flex flex-wrap items-center justify-between gap-3">
                  <div className="flex items-center gap-3">
                    <button
                      type="button"
                      disabled={!scheduledToday}
                      title={!scheduledToday ? 'Not scheduled today' : undefined}
                      onClick={() => void markToday(habit)}
                      className={cn(
                        'flex h-10 w-10 items-center justify-center rounded-full border text-sm font-bold transition-colors',
                        doneToday
                          ? 'border-emerald-500 bg-emerald-500 text-white'
                          : 'border-border text-muted hover:border-accent',
                        !scheduledToday && 'cursor-not-allowed opacity-50',
                      )}
                      aria-label={
                        scheduledToday
                          ? isCount
                            ? tapLabel
                            : doneToday
                              ? 'Undo today'
                              : 'Complete today'
                          : `Not scheduled today: ${habit.title || 'habit'}`
                      }
                      aria-pressed={doneToday}
                    >
                      {doneToday ? '✓' : isCount ? `${periodCount}` : '○'}
                    </button>
                    <div>
                      <button
                        type="button"
                        onClick={() => openEditor(habit)}
                        className="py-0.5 text-left text-sm font-semibold text-fg hover:text-accent"
                      >
                        {habit.title || 'Untitled habit'}
                      </button>
                      <div className="text-xs text-muted">
                        {habit.data.target.count}× per {habit.data.target.per}
                        {habit.data.unit ? ` · ${habit.data.unit}` : ''}
                        {isCount ? ` · ${periodCount}/${period.target}` : ''}
                        {restedToday
                          ? ' · Rested today'
                          : !scheduledToday
                            ? ' · Not scheduled today'
                            : ''}
                      </div>
                    </div>
                  </div>
                  <div className="flex flex-wrap items-center gap-2">
                    <Button
                      variant="ghost"
                      size="sm"
                      disabled={
                        !scheduledToday || (isCount ? periodCount >= period.target : doneToday)
                      }
                      aria-label={
                        restedToday
                          ? `Rested today: ${habit.title || 'habit'}`
                          : `Rest ${habit.title || 'habit'} for today`
                      }
                      onClick={() => void restHabitOccurrences(habit, [today])}
                    >
                      {restedToday ? 'Rested today' : 'Rest today'}
                    </Button>
                    <Badge tone="warning">
                      <Flame size={11} /> {streak.current} {streakUnit(habit.recurrence?.freq)}{' '}
                      streak
                    </Badge>
                    <Badge tone="muted">Best {streak.best}</Badge>
                  </div>
                </div>

                <div className="mt-4">
                  <div className="flex items-start gap-2 overflow-x-auto">
                    <div className="grid shrink-0 grid-rows-7 gap-1" aria-hidden="true">
                      {weekdayLabels(weekStartsOn).map((label) => (
                        <div
                          key={label}
                          className="flex h-3.5 w-5 items-center text-[10px] leading-none text-muted"
                        >
                          {label}
                        </div>
                      ))}
                    </div>
                    <div
                      className="grid w-max grid-flow-col grid-rows-7 gap-1"
                      role="group"
                      aria-label={`${habit.title} completion heatmap`}
                    >
                      {days.map((day) => {
                        const key = formatISODate(day);
                        const count = doneByDay.get(key) ?? 0;
                        if (rested.has(key)) {
                          return (
                            <div
                              key={key}
                              title={`${key}: rested`}
                              className={cn('h-3.5 w-3.5 rounded-sm', RESTED_CLASS)}
                            />
                          );
                        }
                        const actionable =
                          scheduled.has(key) && key >= backfillFrom && key <= today;
                        if (!actionable) {
                          return (
                            <div
                              key={key}
                              title={`${key}: ${count}`}
                              className={cn(
                                'h-3.5 w-3.5 rounded-sm',
                                intensityClass(count),
                                isCount &&
                                  count > 0 &&
                                  count < period.target &&
                                  'opacity-60 ring-1 ring-emerald-700',
                              )}
                            />
                          );
                        }
                        if (isCount) {
                          const partial = count > 0 && count < period.target;
                          return (
                            <button
                              key={key}
                              type="button"
                              title={`${key}: ${count}/${period.target}`}
                              aria-label={`${habit.title || 'habit'}, ${key}: ${count} of ${period.target} done, tap to increment`}
                              aria-pressed={count >= period.target}
                              onClick={() => void toggleHabitOccurrenceOn(habit, key)}
                              className={cn(
                                'h-3.5 w-3.5 rounded-sm focus:outline-none focus:ring-1 focus:ring-accent',
                                intensityClass(count),
                                partial && 'opacity-60 ring-1 ring-emerald-700',
                              )}
                            />
                          );
                        }
                        const done = count > 0;
                        return (
                          <button
                            key={key}
                            type="button"
                            title={`${key}: ${count}`}
                            aria-label={`${done ? 'Undo' : 'Complete'} ${key} for ${habit.title || 'habit'}`}
                            aria-pressed={done}
                            onClick={() => void toggleHabitOccurrenceOn(habit, key)}
                            className={cn(
                              'h-3.5 w-3.5 rounded-sm focus:outline-none focus:ring-1 focus:ring-accent',
                              intensityClass(count),
                            )}
                          />
                        );
                      })}
                    </div>
                  </div>

                  <HeatmapLegend />

                  {/* Same data as the shaded grid, exposed as text so colour is never the
                      only encoding. The wrapper (not the table) is the clipped 1px box: a
                      table's used width is its min-content width, so `sr-only` on the table
                      itself would still push the document scroll width past the viewport. */}
                  <div className="sr-only overflow-hidden">
                    <table>
                      <caption>
                        {`${habit.title} completion heatmap. One column per week for the last ${WEEKS} weeks, one row per weekday. Each cell is the number of completed occurrences that day (0 to 4 or more).`}
                      </caption>
                      <thead>
                        <tr>
                          <th scope="col">Weekday</th>
                          {weekStarts.map((week) => (
                            <th key={formatISODate(week)} scope="col">
                              {formatDisplayDate(week, 'MMM d')}
                            </th>
                          ))}
                        </tr>
                      </thead>
                      <tbody>
                        {weekdayFullLabels(weekStartsOn).map((label, row) => (
                          <tr key={label}>
                            <th scope="row">{label}</th>
                            {weekStarts.map((_, week) => {
                              const key = formatISODate(days[week * 7 + row]);
                              return (
                                <td key={key}>
                                  {rested.has(key) ? 'rested' : (doneByDay.get(key) ?? 0)}
                                </td>
                              );
                            })}
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                </div>
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}
