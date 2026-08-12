
Smoke test on Windows — step by step
Step 0 · Check your toolchain
Open PowerShell (Start → type powershell) and run:

node -v      # need v18 or higher — v20 ideal
npm -v
$PSVersionTable.PSVersion.Major    # note this number, matters in Step 6
If node -v errors, install Node 20 LTS from nodejs.org and reopen PowerShell.

cd into your project folder:

cd C:\path\to\flowboard
dir
You should see package.json, server.js, vite.config.js, index.html, and a src folder.

Step 1 · Install dependencies
npm install
Takes 20–40s. Ignore any npm warn deprecated noise. When it finishes you'll have a node_modules folder and a package-lock.json.

Step 2 · Start the API (terminal 1)
In this same window:

npm run dev:api
Expected output:

FlowBoard on http://localhost:3000
Leave this window open and running. If Windows Firewall pops up asking about Node.js, click Allow (private networks only is fine).

Step 3 · Start Vite (terminal 2)
Open a second PowerShell window — don't reuse the first one.

Easiest way: in Windows Terminal press Ctrl+Shift+D to split the pane. Otherwise just launch PowerShell again from Start.

cd C:\path\to\flowboard
npm run dev
Expected:

VITE v5.4.2  ready in 380 ms
➜  Local:   http://localhost:5173/
Open http://localhost:5173 in Chrome or Edge. Press Ctrl+Shift+J to open DevTools console and leave it open — you want to see if anything throws.

Step 4 · Walk the checklist
Windows keys, in order. Each step tests a different piece of the frontend.

#	Do this	Expect
1	Load the page	Shimmering grey placeholder cards for ~½ second, then 11 real cards across 4 columns
2	Press n, type test task, press Enter	Card appears in Backlog dimmed with a pulsing blue dot, then goes solid ← this is the .elements fix; if nothing appears, the paste didn't take
3	Double-click any card	Title becomes a text input with the text selected. Edit it, press Enter. Title updates
4	Drag a card from Backlog into "In progress"	A blue horizontal line follows your cursor showing the insert position; card lands where the line was
5	Single-click a card, then press → twice	Card hops one column right each press, keeps focus
6	With a card focused, hold Alt + press ↑	Card swaps position with the one above it
7	With a card focused, press Spacebar	Priority badge cycles low → medium → high, and the left border color changes
8	With a card focused, press Delete	Card vanishes, toast appears bottom-right with an Undo button. Click Undo — card comes back
9	Move ~10 cards around rapidly	Roughly 1 in 12 writes fails on purpose: a red toast says "reverted" and the card snaps back to where it was
10	Press Ctrl+K	Command palette opens centered. Type a few letters of a task title, ↓ to select, Enter — that card gets a focus ring
11	Press t	Whole UI switches dark ↔ light
12	Refresh the page (F5)	Your theme choice and filter selections persist (localStorage)
13	Drag the browser window narrower than ~900px	Columns turn into a horizontal snap-scrolling carousel
14	Type in the filter box	Cards filter as you type; a "Clear filters (N shown)" button appears
Step 5 · Test the realtime layer
Open a second browser tab to http://localhost:5173
Top-left under "FlowBoard" it should now read 2 viewing in both tabs
Drag a card in tab A → it moves by itself in tab B within a second
Wait up to ~14 seconds without touching anything → a line like Grace moved "Command palette (⌘K)" appears in the grey activity feed on the right, and a card advances a column on its own
That last one is the simulated teammate in server.js. If it never fires, your SSE stream isn't connected — see troubleshooting below.

Step 6 · Test the production build
This is exactly what Render will run, so don't skip it. Stop Vite in terminal 2 with Ctrl+C (answer Y if prompted). Also stop the API in terminal 1 with Ctrl+C.

If $PSVersionTable.PSVersion.Major from Step 0 was 5 (Windows PowerShell), && is not valid — run these as two separate commands:

npm run build
npm start
If it was 7+ (PowerShell 7 / pwsh), one line works:

npm run build && npm start
Expected build output ends with something like ✓ built in 1.2s and a dist/ folder listing. Then:

FlowBoard on http://localhost:3000
Now open http://localhost:3000 — note the different port. One process is serving both the React app and the API. Re-run steps 4.1, 4.2, 4.4 and 5 here. If it works on :3000, it will work on Render.

Stop it with Ctrl+C when satisfied.

Optional: tune the demo feel
The 12% failure rate is great for demonstrating rollback, annoying for using the app. To try snappier settings locally:

$env:LATENCY_MS="80"; $env:FLAKY_RATE="0"; npm start
Those variables only last for that PowerShell session. Set them permanently in Render's dashboard instead.

Step 7 · Create .gitignore and commit
printf doesn't exist in PowerShell. Use this instead:

Set-Content .gitignore "node_modules`ndist`n.DS_Store"
Verify it worked:

Get-Content .gitignore
Should print three lines. Then:

git init
git add -A
git status        # confirm node_modules and dist are NOT listed
git commit -m "FlowBoard: realtime sprint board"
git branch -M main
git remote add origin https://github.com//flowboard.git
git push -u origin main
That git status check matters — if node_modules shows up there, your .gitignore wasn't saved before git add and you'll push 40MB of junk.

Windows troubleshooting
Symptom	Fix
Error: listen EADDRINUSE :::3000	Something else holds the port. netstat -ano | findstr :3000 → note the PID in the last column → taskkill /PID  /F
npm : File ... npm.ps1 cannot be loaded because running scripts is disabled	Execution policy. Run Set-ExecutionPolicy -Scope CurrentUser RemoteSigned, answer Y, reopen PowerShell
The token '&&' is not a valid statement separator	PowerShell 5.1. Run the two commands on separate lines (Step 6)
Blank white page, console shows 404 on /src/main.jsx	You're on :3000 without having built. Run npm run build, or use :5173 for dev
Failed to fetch / viewer count stuck at 1	Terminal 1 isn't running, or vite.config.js is missing the proxy block
Alt + ←/→ navigates browser history	Expected — that combo is reserved by the browser. The app deliberately uses Alt+↑/↓ for reordering and plain ←/→ for column moves
Colors look washed out / borders missing	Browser too old for color-mix(). Needs Chrome/Edge 111+. Check edge://version
Cards won't create or rename	The .elements fix is missing from one of the two forms. Search App.jsx for currentTarget.title — there should be zero matches, and two matches for currentTarget.elements.title
One Windows-flavored polish note: the footer legend and command palette render ⌘K and ⌥, which are Mac glyphs. The code already handles both (e.metaKey || e.ctrlKey), it's only the labels that are Mac-centric. If a Windows reviewer is looking at this, want me to add a two-line platform check that swaps those labels to Ctrl and Alt?