import { useEffect, useMemo, useRef, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { CornerDownLeft } from 'lucide-react';
import { Dialog } from '@/components/ui/Dialog';
import { useUiStore } from '@/store/useUiStore';
import { useItems, useSetting } from '@/hooks/useData';
import { NAV_ITEMS } from '@/features/shell/nav';
import { createItem } from '@/domain/itemFactory';
import { ITEM_KIND_LABELS, ITEM_STATUS_LABELS } from '@/lib/labels';
import { cn } from '@/lib/cn';
import { formatISODate } from '@/lib/date';
import {
  DEFAULT_SETTINGS,
  type AppSettings,
  type Item,
  type ItemKind,
  type PaletteRecent,
} from '@/types';

type CommandGroup = 'Views' | 'Actions' | 'Recent' | 'Items';
const GROUPS: CommandGroup[] = ['Views', 'Actions', 'Recent', 'Items'];

interface Command {
  id: string;
  label: string;
  hint?: string;
  group: CommandGroup;
  searchText?: string;
  itemId?: string;
  run: () => void;
}

function itemCommand(item: Item, prefix: 'item' | 'recent', open: (item: Item) => void): Command {
  const date = (item.start ?? item.dueAt)?.slice(0, 10);
  const tags = item.tags.map((t) => `#${t}`);
  const kind = ITEM_KIND_LABELS[item.kind];
  const status = ITEM_STATUS_LABELS[item.status];
  return {
    id: `${prefix}-${item.id}`,
    itemId: item.id,
    group: prefix === 'recent' ? 'Recent' : 'Items',
    label: item.title || 'Untitled',
    hint: [kind, date, status, ...tags].filter(Boolean).join(' · '),
    searchText:
      `${item.title} ${item.notes} ${tags.join(' ')} ${item.kind} ${kind} ${item.status} ${status}`.toLowerCase(),
    run: () => open(item),
  };
}

function sanitizeRecents(raw: PaletteRecent[] | undefined): PaletteRecent[] {
  if (!Array.isArray(raw)) return [];
  return raw.filter((r) => typeof r?.itemId === 'string' && typeof r?.at === 'number');
}

export function CommandPalette() {
  const open = useUiStore((s) => s.commandOpen);
  const setOpen = useUiStore((s) => s.setCommandOpen);
  const setHelpOpen = useUiStore((s) => s.setHelpOpen);
  const openEditor = useUiStore((s) => s.openEditor);
  const setTheme = useUiStore((s) => s.setTheme);
  const navigate = useNavigate();
  const items = useItems();
  const settings = useSetting<AppSettings>('app', DEFAULT_SETTINGS);
  const [query, setQuery] = useState('');
  const [active, setActive] = useState(0);
  const listRef = useRef<HTMLDivElement>(null);
  const queryRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    if (open) {
      setQuery('');
      setActive(0);
    }
  }, [open]);

  const commands = useMemo<Command[]>(() => {
    const navCommands: Command[] = NAV_ITEMS.map((item) => ({
      id: `nav-${item.to}`,
      label: `Go to ${item.label}`,
      hint: item.shortcut ? `⌘ ${item.shortcut}` : undefined,
      group: 'Views',
      run: () => navigate(item.to),
    }));
    const createCommands: Command[] = (Object.keys(ITEM_KIND_LABELS) as ItemKind[]).map((kind) => ({
      id: `new-${kind}`,
      label: `New ${ITEM_KIND_LABELS[kind]}`,
      group: 'Actions',
      run: () => openEditor(createItem({ kind, start: formatISODate(new Date()) })),
    }));
    const themeCommands: Command[] = [
      { id: 'theme-light', label: 'Theme: light', group: 'Actions', run: () => setTheme('light') },
      { id: 'theme-dark', label: 'Theme: dark', group: 'Actions', run: () => setTheme('dark') },
      {
        id: 'theme-system',
        label: 'Theme: system',
        group: 'Actions',
        run: () => setTheme('system'),
      },
    ];
    const helpCommands: Command[] = [
      {
        id: 'help',
        label: 'Help & syntax',
        hint: 'Quick add, shortcuts, export',
        group: 'Actions',
        run: () => setHelpOpen(true),
      },
    ];
    const itemCommands: Command[] = items.map((item) => itemCommand(item, 'item', openEditor));
    return [...navCommands, ...createCommands, ...themeCommands, ...helpCommands, ...itemCommands];
  }, [items, navigate, openEditor, setTheme, setHelpOpen]);

  const recentCommands = useMemo<Command[]>(() => {
    const byId = new Map(items.map((item) => [item.id, item]));
    const seen = new Set<string>();
    const out: Command[] = [];
    for (const recent of sanitizeRecents(settings.paletteRecents)) {
      const item = byId.get(recent.itemId);
      if (!item || seen.has(item.id)) continue;
      seen.add(item.id);
      out.push(itemCommand(item, 'recent', openEditor));
      if (out.length === 5) break;
    }
    return out;
  }, [items, settings.paletteRecents, openEditor]);

  const filtered = useMemo(() => {
    const tokens = query.trim().toLowerCase().split(/\s+/).filter(Boolean);
    if (!tokens.length) {
      const recentIds = new Set(recentCommands.map((c) => c.itemId));
      const itemPart = commands.filter(
        (c) => c.group === 'Items' && !recentIds.has(c.itemId ?? ''),
      );
      return [...commands.filter((c) => c.group !== 'Items'), ...recentCommands, ...itemPart].slice(
        0,
        40,
      );
    }
    return commands
      .filter((c) => {
        const haystack = (c.searchText ?? `${c.label} ${c.hint ?? ''}`).toLowerCase();
        return tokens.every((token) => haystack.includes(token));
      })
      .slice(0, 40);
  }, [commands, query, recentCommands]);

  useEffect(() => {
    setActive(0);
  }, [query]);

  useEffect(() => {
    if (!open || !listRef.current) return;
    listRef.current
      .querySelector(`[id="${CSS.escape(filtered[active]?.id ?? '')}"]`)
      ?.scrollIntoView?.({ block: 'nearest', inline: 'nearest', behavior: 'auto' });
  }, [open, active, filtered]);

  const runCommand = (command: Command | undefined) => {
    if (!command) return;
    command.run();
    setOpen(false);
  };

  return (
    <Dialog
      open={open}
      onClose={() => setOpen(false)}
      title="Command palette"
      size="lg"
      initialFocusRef={queryRef}
      className="self-start sm:mt-[10vh]"
    >
      <input
        ref={queryRef}
        className="input mb-3 text-base"
        aria-label="Search commands"
        placeholder="Search items, jump to a view, or run an action…"
        value={query}
        onChange={(e) => setQuery(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === 'ArrowDown') {
            e.preventDefault();
            setActive((a) => Math.min(a + 1, filtered.length - 1));
          } else if (e.key === 'ArrowUp') {
            e.preventDefault();
            setActive((a) => Math.max(a - 1, 0));
          } else if (e.key === 'Enter') {
            e.preventDefault();
            runCommand(filtered[active]);
          }
        }}
        role="combobox"
        aria-expanded="true"
        aria-controls="command-list"
        aria-activedescendant={filtered[active]?.id}
      />
      <div
        ref={listRef}
        id="command-list"
        role="listbox"
        className="max-h-[50vh] space-y-0.5 overflow-y-auto"
      >
        {GROUPS.map((group) => {
          const groupCommands = filtered.filter((c) => c.group === group);
          if (!groupCommands.length) return null;
          return (
            <section key={group} data-group={group}>
              <p className="px-3 pt-2 pb-1 text-xs font-semibold text-muted">{group}</p>
              {groupCommands.map((command) => {
                const index = filtered.indexOf(command);
                return (
                  <button
                    key={command.id}
                    id={command.id}
                    role="option"
                    aria-selected={index === active}
                    onMouseEnter={() => setActive(index)}
                    onClick={() => runCommand(command)}
                    className={cn(
                      'flex w-full items-center justify-between gap-3 rounded-lg px-3 py-2 text-left text-sm',
                      index === active ? 'bg-accent-soft text-accent' : 'text-fg hover:bg-elevated',
                    )}
                  >
                    <span className="truncate">{command.label}</span>
                    <span className="flex items-center gap-2">
                      {command.hint && <span className="text-xs text-muted">{command.hint}</span>}
                      {index === active && <CornerDownLeft size={12} className="text-muted" />}
                    </span>
                  </button>
                );
              })}
            </section>
          );
        })}
        {filtered.length === 0 && <p className="p-3 text-sm text-muted">No matches.</p>}
      </div>
    </Dialog>
  );
}
