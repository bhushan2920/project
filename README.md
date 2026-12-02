# ElabAssist Cricket Tournament

Live scoring and standings for the office cricket league. Viewers follow fixtures, live scorecards, the points
table and player stats; referees score ball by ball; admins manage teams, players, matches and logins.

Built with Next.js 16, React 19, Tailwind CSS 4 and Supabase (Postgres, Auth, Realtime).

## Features

- **Viewers:** fixtures and results, a live match centre (squads, scorecard with dismissals, ball-by-ball overs),
  points table with net run rate, batting / bowling / fielding (catches) leaderboards. Updates in real time.
- **Referees:** score assigned live matches: runs, wides, no-balls, byes, leg-byes, all wicket types with catch credit,
  automatic strike rotation and over changes, undo / delete any ball.
- **Tournaments:** admins create tournaments (optionally copying teams and players from another one);
  every tournament has its own teams, matches, points table and stats. Viewers switch tournament in the sidebar.
- **Admins:** teams and players (captain / vice-captain), schedule matches with an optional umpire,
  assign referees, manage logins and roles, settle ties (share points 1–1 or play a super over).
- **Automatic:** matches go live at the scheduled time, results are saved when the chase ends,
  and the database rejects deliveries that break cricket rules.

## Setup

1. Install dependencies (Node 20+ and pnpm):
   ```bash
   pnpm install
   ```
2. Create a Supabase project. In **SQL Editor**, run these files in order:
   1. `supabase/schema.sql`: tables, security policies, stats views and the seeded teams
   2. `supabase/automation.sql`: tournaments, scoring rules, results, ties / super over, umpire, auto-start job
   3. `supabase/user-roles.sql`: lets admins assign roles to logins created in the dashboard
3. Copy `.env.example` to `.env.local` and fill in your project URL and publishable key.
4. Create your first admin. In Supabase, go to **Authentication → Add user** (tick *Auto Confirm User*), then run:
   ```sql
   insert into public.profiles (id, name, role)
   select id, 'Your Name', 'admin' from auth.users where email = 'you@example.com';
   ```
5. Start the app:
   ```bash
   pnpm dev
   ```
   Open http://localhost:3000 and sign in from the top-right button.

## Rules used

- Win = 2 points, tie or no result = 1 point each. A super over winner gets 2 points and the loser 0.
- Super over: 1 over and 2 wickets per side; the side that batted second bats first. Super-over runs don't count
  toward net run rate or player stats.
- An all-out side is charged its full quota of overs for net run rate. All out = squad size − 1 wickets.
- Byes and leg-byes are not charged to the bowler.

## Security

- `.env.local` holds keys and is git-ignored. Only the publishable key reaches the browser.
- `SUPABASE_SECRET_KEY` is used only by the server route `app/api/admin/users`, after checking the caller is an admin.
- All writes are protected by Row Level Security in Postgres.
