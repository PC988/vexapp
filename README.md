# vexapp

Scouting site for VEX V5 team 4253Z (Raid Zero Z), Override season 2026-27.

- **Home**: followed teams, next event, latest rank, season OPR / DPR / CCWM, event search.
- **Event**: team list (sort by rank, OPR, skills, number) and match schedule.
- **Team**: stats, every match this season, and a scouting sheet (6 categories rated 1-7, notes, robot photo).
- **Whiteboard**: strategy board on the Override field with pens, numbered steps, arrows and 18 x 18 robots.

`data.json` is a snapshot pulled from the events.vex.com API (v2). Open `index.html` through any static server (GitHub Pages works). Scouting is shared through Supabase (project `vexapp`): every scout enters the team code once per device, then ratings, notes and robot photos sync for the whole team every few seconds. The code is checked inside the database, so the publishable key in `index.html` alone can't read or write anything. Saved whiteboard strategies stay in each browser.

To turn on GitHub Pages: repo Settings → Pages → Deploy from branch → `main` / root.
