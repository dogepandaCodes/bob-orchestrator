<!-- title: Pane Layout -->
<!-- keywords: dev mode, grid, focus, layout, title bars, swap, drag, enlarge, keyboard -->
<!-- summary: How dev mode arranges its five terminals: the grid and focus layouts, swapping, dragging and focus. -->
# Pane Layout

Dev mode shows five terminals: the orchestrator and one pane per Bob role (Explorer, Verifier,
Implementer, Reviewer). One holds the top slot; the other four fill the slots below it, left to
right, then top to bottom. At start the orchestrator is on top.

## Layouts

An expand button switches between the two: in the grid it expands the orchestrator, in focus it
brings the team back. It shows only while the orchestrator is on top, which keeps the keyboard.
It sits faint in the terminal's bottom-right corner, for every CLI. Codex's screen stops above it,
in a strip the same height on or off the top, so no text or cell goes under the button.

| Layout | Top slot | The other four |
|---|---|---|
| Grid | The full width, about 45% of the height | A 2x2 grid, Explorer and Verifier above Implementer and Reviewer; each cell half the width and about 27% of the height, so a Bob pane has room for its interface |
| Focus | Everything above one row of title bars | Only their title bars, side by side in one row, a quarter of the width each |

The choice is kept in `localStorage` under `orchestrator.paneLayout.v1` (`grid` or `focus`; the
grid when absent or unreadable), so it survives a reload. Switching animates like a swap.

In focus, a shrunk pane's terminal keeps running out of sight. Its bar still shows the role's
tabs and the pulsing dot of a busy tab. A click anywhere on the bar opens the pane: it swaps with
the pane on top, which shrinks to a bar in its place. A click on one of its tabs also picks that
tab. A shrunk terminal keeps the size it had: the page sends the host no new size until it shows
again, so the program in it never redraws for a one-row sliver.

## Swapping

Each Bob pane has an enlarge button at the right of its tab bar, which swaps it with whichever
pane is on top; the Bob pane takes the top slot, tabs and all. Its minimize button, or the button
on the orchestrator when it is off the top, puts the orchestrator back on top. Off the top, the
orchestrator's header is short and its context meter shows only the share left; see
[context meter](context-meter.md). The pane swapped down takes the slot of the pane that came up.

The pane a button or a bar click brings on top takes the keyboard: its visible tab's terminal gets
focus, so typing goes to it straight away. A drag leaves focus where it was.

## Dragging

Any pane can be dragged by its header (a Bob tab bar or the orchestrator's) onto another to swap
the two, the top slot included, in either layout. The whole pane follows the pointer, lifted with
a shadow; the other panes show a faint dashed outline, and the one under the pointer a blue one
with "Swap here". Dropped there, the pane flies into its new slot; dropped on no pane, or with Esc
pressed, it glides back.

A drag starts only after the pointer moves 5 px, so the tabs and buttons in a header still take
clicks, and the release that ends a drag never counts as a click on a bar. A drag is not started
from inside a terminal, where it selects text.

## Motion

Panes slide and resize to their new slots in 450 ms, eased in and out. Their real boxes move, not
a stretched picture of them, so text never distorts; with the system's reduced-motion setting they
move at once. A new change mid-move starts from wherever the panes got to.

While a pane moves, its terminal holds one size, the larger of before and after (Codex's margins
are inside it), pinned to the pane's bottom so its prompt stays in view: a growing pane refits at
the start and is uncovered as it grows; a shrinking one is cut down from the top and, at the end,
hides as a bar or takes the smaller size. The host gets that size at once, but the page keeps the
old screen until the program's redraw for it is whole (or none comes: 300 ms of silence, 1 s at
most), then applies both in one update, so the old lines never show rewrapped to the narrower
width. Each terminal is resized at most once per change, and the program in it redraws once.
Neither a swap nor expanding restarts a terminal. Which pane sits where lasts until the page
reloads; the layout itself is remembered.

## Overlapping Moves

A new move can start, and end, while a terminal is still waiting for the program's redraw for an
earlier shrink. The new move's hold pins the box as usual, and its release is remembered, not
dropped; size changes are ignored until the earlier shrink is applied. When that shrink is
applied, the terminal catches up with the latest size the pane has:

- If a newer hold is still on, its pin stays until its own release, and the terminal fits to the
  held box meanwhile.
- If the newer move has been released into a smaller pane, the terminal starts another shrink,
  with the old screen kept as before, until the program has redrawn for it.
- If the pane is as large or larger, the terminal fits and reports the size at once.
- A pane hidden as a bar keeps its size.

A terminal closed meanwhile drops its waiting redraw and timers and touches nothing afterwards.
A fresh snapshot ends a waiting shrink at once; the terminal then catches up the same way.

## Window Resizing

Codex's orchestrator terminal handles a visible box made smaller by the window or page the same
way as a shrinking pane: the host gets the new size, the old screen stays, pinned to the box's
bottom, until Codex has redrawn. The first fit, growth, a hidden bar, a box held for a move, and
every other terminal behave as before. Changes during the wait are ignored; the applied shrink
then measures the box again, so rapid or mixed changes end at the current size, a further shrink
starts another wait, and a larger box is fitted at once.

## See Also

- [workspace, toolbar](workspace.md) -- the rest of the page around the panes
- [Bob panes, tabs](bob-panes.md) -- what runs in a Bob pane
- [browser storage, keys](../runtime-files/browser-storage.md) -- where the layout choice is kept
