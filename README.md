# Canvas Planner

A task tracker that is a big canvas. Every task is a card you can drag anywhere. Cards **get bigger the longer they sit there** and as their **due date gets closer**, so the things you've been putting off become impossible to ignore. Ticking a card off shrinks it away.

It runs on Windows and macOS **without installing anything**.

## Get it
1. Go to the [latest GitHub release](https://github.com/7ordansb/canvas-planner/releases/latest).
2. Download your version:
   - **Windows (64-bit):** Download `CanvasPlanner.exe` and double-click it to launch. The app uses the Microsoft Edge WebView2 runtime included with Windows 11 and most Windows 10 PCs. [WebView2 runtime details](https://learn.microsoft.com/en-us/microsoft-edge/webview2/concepts/evergreen-vs-fixed-version)
   - **Mac:** `CanvasPlanner-mac.zip`. Unzip it and open **Canvas Planner.app**. The first time, approve it in **System Settings → Privacy & Security → Open Anyway**.
3. In the desktop app, choose **Settings → Update from GitHub** to get the latest release and restart. With older versions, download the latest release and replace the old app file once. Your tasks are stored separately.

## Using it
- Start on the **Dashboard** to create or open a canvas and see task totals, overdue tasks, and upcoming due dates. Use **Cover** on a canvas tile to set, replace, or remove its image. Boards created before the dashboard appear under **Original canvas**.
- **Double-click** empty space to add a note. **Drag** cards to move them, and drag empty space to move around. **Scroll** (or pinch) zooms in and out around the mouse pointer: zoom out, point at where you want to go, and zoom back in. When you're zoomed out, note titles grow so they stay readable, as long as they fit on the card.
- Type directly on a new note. **Double-click** an existing note (or select it and press **Enter**) to open it in the editor window in the middle of the screen; press **Esc** or click outside it to close. In the editor, use **Expand** for more writing space and **Links and files** to add attachments. Labels are still edited right on the canvas. Turn on **Task mode** to enable completion, automatic growth, and scheduling. Use **Today** or **Tomorrow** to set a due date quickly.
- In task mode, use **Subtasks** in the editor (below the notes) to break a task down. Type a subtask and press **Enter** to add the next one; long subtasks wrap onto several lines. Drag the **⠿** grip to reorder (or press **Alt + ↑/↓**), hover a row to delete it, and click **›** to open a subtask on its own (every subtask is a full task: it can have notes, a due date and subtasks of its own). Pasting a list adds one subtask per line.
- On the canvas, a task with subtasks shows a progress bar such as **1/4**. Click it to open the list right on the card and tick subtasks off there; click again to close it. Ticking the last subtask completes the task, and unticking one reopens it. Ticking the task itself ticks all its subtasks (with Undo).
- Click the small **branch** button next to the progress bar (or choose **As notes** in the editor) to show the subtasks as their own notes, lined up beside the task and linked to it. They move with the task when you drag it. Click the button again to fold them back into the card.
- To make any task a subtask, drag it onto another task and **hold it there for a moment** until it says **Drop to make subtask**. To take a subtask out, drag its row off the card onto empty canvas, or right-click it and choose **Detach from parent**.
- The app follows your computer's light or dark mode; choose one in **Settings → Appearance** if you prefer.
- Change **Note style** on a card or choose the default in Settings. Use **Document** to write and scroll through long text on the canvas, or choose **Import document…** in the add menu to read a plain-text or Markdown file there.
- Choose **Timer** from the add menu. Set a label and pick a stopwatch, a countdown in seconds, or a counter that changes by one every second.
- Make a task repeat with **Repeat** in the editor's Schedule section: every day, every weekday, every week, or every few days. When you tick it off it is counted, stays ticked for now, and comes back unticked on its next due day. Untick it straight away if you ticked it by mistake.
- Choose **Counter** from the add menu to count things as they happen, for example every task you complete. In its editor, pick what it counts (**Counts when**), narrow it to a canvas, colour or word in the title, and set a goal such as 5 a day. The card shows today, this week, your streak (days in a row) and the running total, with a ring that fills up as you reach the goal. Use **+1** and **−** to count by hand, and **Reset total** to start the running total again.
- Click the **lightning** button in the toolbar to open **Automations**: rules such as "when a task becomes overdue, turn it red and show a message". A rule starts with an event (a task is completed, a repeating task is completed, a subtask is ticked, a task becomes overdue or is due today, a task is added, a timer finishes, or a counter reaches its goal) and then does one or more things: add to a counter, show a notification, create a task, change the task (colour, canvas, due date), mark it complete, or start or reset a timer. Type `{title}` in a message or task title to insert the task's name. Rules only react to things you do on that computer, not to changes that arrive by sync.
- Set a card’s colour in the side panel or right-click menu. When a canvas uses multiple colours, use the toolbar to show or hide them.
- Hover near a card’s edge to find **+**; it slides along the edge with your mouse. Click it to add a linked task, image, file, or sub-canvas (right-click a card and choose **Add…** does the same). Drag from **+** onto another card to link them, and click the link label to change its type or remove it. Links hang loosely, swing a little when cards move, and take a short way round other cards when they can. Where a link still has to pass behind a card, its ends are coloured like the card it leads to, so you can follow it.
- Drop or paste files onto the canvas and double-click their cards to open them.
- Sub-canvas cards preview the layout inside. Click one to expand it, use the breadcrumb to go back, or drag a card onto a sub-canvas to move it inside. Press **/** to search across canvases.
- Right-click empty canvas space and choose **Label** to add text directly to the canvas. Drag the bottom-right corner of a note or label to resize it.
- Open **Settings** inside a canvas to change its task growth and default mode for new notes. These settings also apply to its sub-canvases. Dashboard Settings controls defaults for new canvases and provides backup and diagnostic tools.
- Press **?** for all keyboard shortcuts.

## Sync between computers (GitHub)
Click **Sync: not set up** in the toolbar and follow the steps (about 5 minutes). You need a free GitHub account and a private repo. Details: [docs/SYNC.md](docs/SYNC.md).

## Import tasks
Click **Import**. You can paste a list, load a CSV file, or sign in to Microsoft To Do. To Do needs a one-time setup; see [docs/IMPORT.md](docs/IMPORT.md).

## If something goes wrong
Click the **gear button → Copy diagnostics** and paste the result into a Claude chat opened in this project folder. [CLAUDE.md](CLAUDE.md) gives Claude the background it needs.
