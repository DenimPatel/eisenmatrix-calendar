# Launch copy

Ready-to-paste announcement text for EisenMatrix Calendar. Every version carries the
same claim as the README first screen, a named alternative, the live demo URL and one
concrete detail. The screenshot referenced in version (b) already exists in the repo at
`docs/screenshots/today.png`.

## (a) Two sentences — comment or DM

Your tasks, habits, bills and goals live in four apps that disagree with each other —
EisenMatrix Calendar keeps them in one local-first app with one recurrence engine, unlike
Todoist or Notion there is no account, no server and no sync conflict, everything is in
IndexedDB on your device: https://denimpatel.github.io/eisenmatrix-calendar/

## (b) Ten lines — subreddit or Discord

EisenMatrix Calendar: your tasks, habits, bills and goals in one local-first app.
Unlike Todoist or Notion, there is no account, no server and no sync conflict —
everything lives in IndexedDB on your device, offline-first.
One recurrence engine serves tasks, habits, bills and goals, so recurring anything
stays consistent everywhere.
Today dashboard: overdue strip, today's agenda, habit rings, bills due this week.
Eisenhower Matrix: drag items between Do First / Schedule / Delegate / Eliminate.
Quick add in plain English: `pay electricity $120 every month on the 5th !urgent`.
1,393 passing tests, MIT licensed, 100% static on GitHub Pages.
Try it: https://denimpatel.github.io/eisenmatrix-calendar/

![Today dashboard](./screenshots/today.png)

## (c) Why I built this — blog or Show HN

I built EisenMatrix Calendar because my tasks, habits, bills and goals lived in four apps that disagreed with each other. Todoist knew my tasks but not my bills. A habit tracker knew my streaks but not my calendar. My bank knew when money was due but nothing about the rest of my life. Every Sunday I would open three apps, copy dates between them by hand, and still miss something.

So I built one app instead. EisenMatrix Calendar puts everything behind a single Item model with one recurrence engine, so a recurring bill, a weekly habit and a monthly goal all behave the same way everywhere. There is no account, no server and no sync conflict: everything lives in IndexedDB on your device, and the app is 100% static, so it works offline and deploys to GitHub Pages.

The Today dashboard is the screen I open every morning. It shows what is overdue, what is due today, which habits are scheduled, which bills are coming this week and what to do next. The Eisenhower Matrix sits beside it for deciding what matters. Dragging an item between quadrants, or onto a calendar day, reschedules it without breaking its recurrence.

I also wanted the boring parts to be good. Quick add parses sentences like "pay electricity $120 every month on the 5th". Reminders can be relative or absolute, with snooze and a daily digest. Data portability is JSON backup and restore, plus CSV and ICS export, because your data should never be trapped.

The project is open source under the MIT license, written in React, TypeScript and Vite, with 1,393 passing tests. If you want one calm place for the things you keep dropping, try it: https://denimpatel.github.io/eisenmatrix-calendar/
