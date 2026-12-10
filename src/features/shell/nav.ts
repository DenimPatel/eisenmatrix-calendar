import type { LucideIcon } from 'lucide-react';
import {
  CalendarDays,
  LayoutGrid,
  ListChecks,
  Target,
  Flame,
  Receipt,
  ShoppingCart,
  StickyNote,
  Settings,
  Sun,
} from 'lucide-react';

export interface NavItem {
  to: string;
  label: string;
  icon: LucideIcon;
  shortcut: string;
}

export const NAV_ITEMS: NavItem[] = [
  { to: '/today', label: 'Today', icon: Sun, shortcut: '1' },
  { to: '/calendar', label: 'Calendar', icon: CalendarDays, shortcut: '2' },
  { to: '/matrix', label: 'Matrix', icon: LayoutGrid, shortcut: '3' },
  { to: '/lists', label: 'Lists', icon: ListChecks, shortcut: '4' },
  { to: '/goals', label: 'Goals', icon: Target, shortcut: '5' },
  { to: '/habits', label: 'Habits', icon: Flame, shortcut: '6' },
  { to: '/bills', label: 'Bills', icon: Receipt, shortcut: '7' },
  { to: '/shopping', label: 'Shopping', icon: ShoppingCart, shortcut: '8' },
  { to: '/notes', label: 'Notes', icon: StickyNote, shortcut: '9' },
  { to: '/settings', label: 'Settings', icon: Settings, shortcut: '' },
];

/** Nav destinations that may be the landing view: every route except Settings. */
export const DEFAULT_VIEW_ITEMS: NavItem[] = NAV_ITEMS.filter((item) => item.to !== '/settings');

/**
 * Resolves a stored `defaultView` to a route path, accepting the bare form
 * (`'calendar'`, the existing default) and the path/hash forms (`'/calendar'`,
 * `'#/calendar'`). Anything else — unknown, legacy, Settings, or non-string —
 * falls back to `/today`.
 */
export function resolveDefaultView(value: unknown): string {
  if (typeof value !== 'string') return '/today';
  const bare = value.trim().replace(/^#/, '').replace(/^\/+/, '').replace(/\/+$/, '');
  const path = `/${bare}`;
  return DEFAULT_VIEW_ITEMS.some((item) => item.to === path) ? path : '/today';
}

export const BASE_TITLE = 'EisenMatrix Calendar';

export interface RouteMeta {
  name: string;
  title: string;
}

export const ROUTE_META: Record<string, RouteMeta> = Object.fromEntries(
  NAV_ITEMS.map((item) => [item.to, { name: item.label, title: `${item.label} — ${BASE_TITLE}` }]),
);

export function routeMetaFor(pathname: string): RouteMeta | null {
  return ROUTE_META[pathname] ?? null;
}
