# vexapp

Scouting site for VEX V5 team 4253Z (Raid Zero Z), Override season 2026-27.

- **Home**: followed teams, next event, latest rank, season OPR / DPR / CCWM, event search.
- **Event**: team list (sort by rank, OPR, skills, number) and match schedule.
- **Team**: stats, every match this season, and a scouting sheet (6 categories rated 1-7, notes, robot photo).
- **Worlds**: 2027 Worlds qualification. Taiwan tab (Taiwan HS teams holding a spot, upcoming Taiwan events that give spots, skills roll-down line), Qualified (every HS team found holding a spot and how), World skills (HS standings, qualified teams in green). Awards that qualify for Worlds get a blue Worlds badge everywhere, and an event's Awards tab shows its Worlds spots and who a double qualification rolls down to on that event's skills ranking.
- **Whiteboard**: strategy board on the Override field with pens, numbered steps, arrows and 18 x 18 robots.

Live data comes from events.vex.com (API v2) through the Supabase edge function `vex`, which holds the VEX token as the `VEX_TOKEN` secret and only answers callers with the team code. Any team or event this season can be looked up; OPR/DPR/CCWM are computed in the browser from qualification matches. `?wq=1` on the same function scans finished Signature and championship events for awards that qualify for the World Championship, plus the Worlds HS registration list, cached 3 hours. The function's source is in `supabase/functions/vex/`. `data.json` is a saved snapshot used as a fallback. Open `index.html` through any static server (GitHub Pages works). Opening the site asks for the team code, then which team you are (4253S or 4253Z; Z has its own password). Scouting (ratings, notes, robot photos, one sheet per robot) is shared by both teams through Supabase (project `vexapp`). Saved whiteboard plays are private to each team, and the database checks the Z password before returning or changing Z's plays. The code is checked inside the database, so the publishable key in `index.html` alone can't read or write anything.

To turn on GitHub Pages: repo Settings → Pages → Deploy from branch → `main` / root.
