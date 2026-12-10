import { useMemo, useState } from 'react';
import { ChevronRight, Minus, Plus, Target, Trash2 } from 'lucide-react';
import { useItems } from '@/hooks/useData';
import { useUiStore } from '@/store/useUiStore';
import { Button } from '@/components/ui/Button';
import { Badge } from '@/components/ui/Badge';
import { ProgressRing } from '@/components/ui/ProgressRing';
import { EmptyState } from '@/components/ui/EmptyState';
import { createItem } from '@/domain/itemFactory';
import { goalProgress } from '@/domain/stats';
import {
  adjustNumericGoalCurrent,
  createItemsPersisted,
  deleteItem,
  setNumericGoalCurrent,
  toggleDone,
} from '@/domain/itemActions';
import { HORIZON_LABELS } from '@/lib/labels';
import { dateKeyOf, dueCountdown } from '@/lib/date';
import { Checkbox } from '@/components/ui/Form';
import { cn } from '@/lib/cn';
import type { GoalItem, Item } from '@/types';

export function GoalsView() {
  const items = useItems();
  const openEditor = useUiStore((s) => s.openEditor);
  const [milestoneDraft, setMilestoneDraft] = useState<Record<string, string>>({});
  const [numericDrafts, setNumericDrafts] = useState<Record<string, string>>({});
  const [completedOpen, setCompletedOpen] = useState(false);

  const goals = useMemo(
    () =>
      items
        .filter((i): i is GoalItem => i.kind === 'goal' && !i.archivedAt)
        .sort((a, b) => b.updatedAt - a.updatedAt),
    [items],
  );
  const childrenByGoal = useMemo(() => {
    const map = new Map<string, Item[]>();
    for (const item of items) {
      if (!item.parentId || item.archivedAt) continue;
      const list = map.get(item.parentId) ?? [];
      list.push(item);
      map.set(item.parentId, list);
    }
    return map;
  }, [items]);

  const { activeGoals, completedGoals, completedIds, orderedGoals } = useMemo(() => {
    const activeGoals: GoalItem[] = [];
    const completedGoals: GoalItem[] = [];
    for (const goal of goals) {
      const progress = goalProgress(goal, childrenByGoal.get(goal.id) ?? []);
      const isDone =
        goal.status === 'done' || (progress.target > 0 && progress.current >= progress.target);
      (isDone ? completedGoals : activeGoals).push(goal);
    }
    return {
      activeGoals,
      completedGoals,
      completedIds: new Set(completedGoals.map((g) => g.id)),
      orderedGoals: [...activeGoals, ...completedGoals],
    };
  }, [goals, childrenByGoal]);

  const addMilestone = async (goalId: string) => {
    const title = milestoneDraft[goalId]?.trim();
    if (!title) return;
    await createItemsPersisted([createItem({ kind: 'task', title, parentId: goalId })]);
    setMilestoneDraft((prev) => ({ ...prev, [goalId]: '' }));
  };

  const adjustNumericCurrent = (goal: GoalItem, delta: number) => {
    setNumericDrafts((prev) =>
      Object.fromEntries(Object.entries(prev).filter(([id]) => id !== goal.id)),
    );
    void adjustNumericGoalCurrent(goal.id, delta);
  };
  const commitNumericDraft = (goal: GoalItem) => {
    const parsed = Number(numericDrafts[goal.id] ?? Math.max(0, goal.data.metric.current ?? 0));
    const next = Number.isFinite(parsed) ? Math.max(0, parsed) : 0;
    setNumericDrafts((prev) => ({ ...prev, [goal.id]: String(next) }));
    void setNumericGoalCurrent(goal.id, next);
  };
  const onNumericInput = (goal: GoalItem, raw: string) => {
    setNumericDrafts((prev) => ({ ...prev, [goal.id]: raw }));
    const parsed = Number(raw);
    if (Number.isFinite(parsed)) void setNumericGoalCurrent(goal.id, Math.max(0, parsed));
  };

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="text-2xl font-bold text-fg">Goals</h1>
          <p className="text-sm text-muted">
            Break big outcomes into milestones and track progress. {activeGoals.length} active
          </p>
        </div>
        <Button
          variant="primary"
          size="sm"
          className="whitespace-nowrap"
          onClick={() => openEditor(createItem({ kind: 'goal' }))}
        >
          <Plus size={14} /> New goal
        </Button>
      </div>

      {goals.length === 0 ? (
        <EmptyState
          icon={<Target size={20} />}
          title="No goals yet"
          description="Create a goal with a metric and horizon, then add milestones."
          action={
            <Button
              variant="outline"
              size="sm"
              onClick={() => openEditor(createItem({ kind: 'goal' }))}
            >
              <Plus size={14} /> New goal
            </Button>
          }
        />
      ) : (
        <div className="grid grid-cols-1 gap-4 md:grid-cols-2 xl:grid-cols-3">
          {orderedGoals.map((goal, index) => {
            const children = childrenByGoal.get(goal.id) ?? [];
            const progress = goalProgress(goal, children);
            const pct = Math.min(100, Math.max(0, progress.percent));
            const countdown = dueCountdown(goal.dueAt);
            const completed = completedIds.has(goal.id);
            const prev = orderedGoals[index - 1];
            const firstCompleted = completed && (!prev || !completedIds.has(prev.id));
            return [
              firstCompleted ? (
                <div key="completed-heading" className="col-span-full flex items-center gap-2">
                  <button
                    type="button"
                    aria-label="Completed goals"
                    aria-expanded={completedOpen}
                    onClick={() => setCompletedOpen((open) => !open)}
                    className="flex items-center gap-1 text-sm font-semibold text-fg hover:text-accent"
                  >
                    <ChevronRight
                      size={16}
                      className={cn(
                        'motion-safe:transition-transform',
                        completedOpen && 'rotate-90',
                      )}
                    />
                    Completed
                  </button>
                  <Badge tone="success">{completedGoals.length}</Badge>
                </div>
              ) : null,
              <div
                key={goal.id}
                data-goal-completed={completed || undefined}
                className={cn(
                  'card flex flex-col gap-3 p-4',
                  completed && !completedOpen && 'hidden',
                )}
              >
                <div className="flex items-start gap-3">
                  <ProgressRing
                    value={progress.percent}
                    size={56}
                    strokeWidth={5}
                    ariaLabel={`${goal.title || 'Untitled goal'} progress: ${Math.round(
                      progress.percent,
                    )}%`}
                  />
                  <div className="min-w-0 flex-1">
                    <button
                      type="button"
                      onClick={() => openEditor(goal)}
                      className="truncate py-0.5 text-left text-sm font-semibold text-fg hover:text-accent"
                    >
                      {goal.title || 'Untitled goal'}
                    </button>
                    <div className="mt-1 flex flex-wrap items-center gap-1.5">
                      <Badge tone="accent">{HORIZON_LABELS[goal.data.horizon]}</Badge>
                      {completed && <Badge tone="success">Completed</Badge>}
                      {countdown && (
                        <Badge
                          tone={
                            countdown.days < 0
                              ? 'danger'
                              : countdown.days === 0
                                ? 'warning'
                                : 'muted'
                          }
                        >
                          {countdown.label}
                        </Badge>
                      )}
                      <span className="text-xs text-muted">{progress.label}</span>
                    </div>
                    {goal.data.why && (
                      <p className="mt-1 line-clamp-2 text-xs italic text-muted">
                        “{goal.data.why}”
                      </p>
                    )}
                  </div>
                </div>

                {goal.data.metric.type === 'binary' && (
                  <div>
                    <Button
                      variant={goal.status === 'done' ? 'outline' : 'primary'}
                      size="sm"
                      aria-label={
                        goal.status === 'done'
                          ? `Undo ${goal.title || 'goal'}`
                          : `Complete ${goal.title || 'goal'}`
                      }
                      onClick={() => void toggleDone(goal)}
                    >
                      {goal.status === 'done' ? 'Undo' : 'Complete'}
                    </Button>
                  </div>
                )}

                {goal.data.metric.type === 'checklist' && (
                  <div className="space-y-1">
                    {children.map((child) => (
                      <div key={child.id} className="flex items-center gap-2 text-sm">
                        <Checkbox
                          checked={child.status === 'done'}
                          onChange={() => void toggleDone(child)}
                        />
                        <button
                          type="button"
                          onClick={() => openEditor(child)}
                          className={cn(
                            'min-w-0 flex-1 truncate text-left hover:text-accent',
                            child.status === 'done' && 'text-muted line-through',
                          )}
                        >
                          {child.title}
                        </button>
                        {child.dueAt && (
                          <span className="shrink-0 text-xs text-muted">
                            {dateKeyOf(child.dueAt)}
                          </span>
                        )}
                        <Button
                          variant="ghost"
                          size="icon"
                          className="h-7 w-7 shrink-0"
                          aria-label={`Remove milestone ${child.title}`}
                          onClick={() => void deleteItem(child)}
                        >
                          <Trash2 size={14} />
                        </Button>
                      </div>
                    ))}
                    <div className="flex gap-1">
                      <input
                        className="input h-8 text-xs"
                        placeholder="Add milestone…"
                        value={milestoneDraft[goal.id] ?? ''}
                        onChange={(e) =>
                          setMilestoneDraft((prev) => ({ ...prev, [goal.id]: e.target.value }))
                        }
                        onKeyDown={(e) => e.key === 'Enter' && void addMilestone(goal.id)}
                      />
                      <Button
                        variant="ghost"
                        size="icon"
                        onClick={() => void addMilestone(goal.id)}
                        aria-label="Add milestone"
                      >
                        <Plus size={14} />
                      </Button>
                    </div>
                  </div>
                )}

                {goal.data.metric.type === 'numeric' && (
                  <div className="space-y-2">
                    <div className="h-2 overflow-hidden rounded-full bg-border">
                      <div
                        data-goal-bar-fill=""
                        className="h-full rounded-full bg-accent motion-safe:transition-all"
                        style={{ width: `${pct}%` }}
                      />
                    </div>
                    <div className="flex items-center gap-1">
                      <Button
                        variant="outline"
                        size="sm"
                        className="h-8 w-8 shrink-0 px-0"
                        aria-label={`Decrease ${goal.title || 'Untitled goal'} progress by 1`}
                        onClick={() => adjustNumericCurrent(goal, -1)}
                      >
                        <Minus size={14} />
                      </Button>
                      <input
                        type="number"
                        min={0}
                        step="any"
                        inputMode="decimal"
                        className="input h-8 min-w-0 flex-1 text-xs"
                        aria-label={`Set ${goal.title || 'Untitled goal'} current progress`}
                        value={
                          numericDrafts[goal.id] ??
                          String(Math.max(0, goal.data.metric.current ?? 0))
                        }
                        onChange={(e) => onNumericInput(goal, e.target.value)}
                        onBlur={() => commitNumericDraft(goal)}
                        onKeyDown={(e) => e.key === 'Enter' && commitNumericDraft(goal)}
                      />
                      <Button
                        variant="outline"
                        size="sm"
                        className="h-8 w-8 shrink-0 px-0"
                        aria-label={`Increase ${goal.title || 'Untitled goal'} progress by 1`}
                        onClick={() => adjustNumericCurrent(goal, 1)}
                      >
                        <Plus size={14} />
                      </Button>
                      <Button
                        variant="subtle"
                        size="sm"
                        className="h-8 shrink-0"
                        aria-label={`Set ${goal.title || 'Untitled goal'} progress`}
                        onClick={() => commitNumericDraft(goal)}
                      >
                        Set
                      </Button>
                    </div>
                  </div>
                )}
              </div>,
            ];
          })}
        </div>
      )}
    </div>
  );
}
