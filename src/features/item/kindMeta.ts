import {
  CalendarDays,
  CheckSquare,
  Flame,
  Receipt,
  ShoppingCart,
  StickyNote,
  Target,
  type LucideIcon,
} from 'lucide-react';
import type { ItemKind } from '@/types';

export interface KindMeta {
  icon: LucideIcon;
  label: string;
  token: string;
  /** Static kind colour-dot class, shared by the mobile calendar dots (#156) and the #159 kind filter chips. */
  dotClass: string;
  /** Static border/background/text classes for the #159 calendar kind chips (event chips + filter toggles). */
  chipClass: string;
}

export const KIND_META: Record<ItemKind, KindMeta> = {
  task: {
    icon: CheckSquare,
    label: 'Task',
    token: 'accent',
    dotClass: 'bg-accent',
    chipClass: 'border-accent bg-accent/10 text-fg',
  },
  event: {
    icon: CalendarDays,
    label: 'Event',
    token: 'q2',
    dotClass: 'bg-q2',
    chipClass: 'border-q2 bg-q2/10 text-fg',
  },
  habit: {
    icon: Flame,
    label: 'Habit',
    token: 'q3',
    dotClass: 'bg-q3',
    chipClass: 'border-q3 bg-q3/10 text-fg',
  },
  goal: {
    icon: Target,
    label: 'Goal',
    token: 'q1',
    dotClass: 'bg-q1',
    chipClass: 'border-q1 bg-q1/10 text-fg',
  },
  bill: {
    icon: Receipt,
    label: 'Bill',
    token: 'q1',
    dotClass: 'bg-emerald-500 dark:bg-emerald-400',
    chipClass:
      'border-emerald-500 bg-emerald-500/10 text-fg dark:border-emerald-400 dark:bg-emerald-400/10',
  },
  shopping: {
    icon: ShoppingCart,
    label: 'Shopping',
    token: 'q2',
    dotClass: 'bg-violet-500 dark:bg-violet-400',
    chipClass:
      'border-violet-500 bg-violet-500/10 text-fg dark:border-violet-400 dark:bg-violet-400/10',
  },
  note: {
    icon: StickyNote,
    label: 'Note',
    token: 'q4',
    dotClass: 'bg-q4',
    chipClass: 'border-q4 bg-q4/10 text-fg',
  },
};
