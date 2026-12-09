# Changelog

All notable changes to this project will be documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/),
and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## 1.0.0 - 2026-02-07

### Added

- Today dashboard with overdue items, today's agenda, habit rings, bills due
  this week, goal progress, and "what's next".
- Eisenhower Matrix with drag-and-drop between quadrants, and day, week, month,
  and year calendar views with drag-to-reschedule.
- Tasks and events with subtasks, checklists, tags, projects, estimates, bulk
  edit, and archive, all built on one unified `Item` model.
- Goals (binary, numeric, and milestone metrics with progress rings), habits
  (targets, streaks, and a 12-week heatmap), bills (amount, payee, autopay,
  recurring schedules, and per-occurrence paid state), shopping lists
  (quantity, aisle grouping, and running estimates), and notes.
- Recurrence rules (daily, weekly, monthly, and yearly, with weekdays,
  month-days including the last day, until/count limits, skipped occurrences,
  and per-occurrence edits) served by one recurrence engine, plus multiple
  reminders per item (relative or absolute, snooze, and a daily digest) served
  by one reminder engine.
- Natural-language quick add and a command palette (`⌘/Ctrl+K`).
- Local-first persistence in IndexedDB, with JSON backup/restore, CSV v2, and
  ICS export, and automatic import of the v1 `localStorage` data.
- Installable, offline-first PWA with an update prompt, deployed to GitHub
  Pages, with light and dark themes.

`v1.0.0` is the first tagged release. Changes on `main` after this tag are
unreleased until the next tag and will be recorded here then.
