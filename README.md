# Briefcase recorder

A Chrome extension that records a tab, another app or your whole screen with your camera in a corner. You can draw on the page, blur anything confidential and mark moments as you go. It can show a script from Notion while you record, and it writes an edit request you can send to Astra 6.3 to edit the video.

## Install (about 2 minutes)

1. Clone or unzip this folder somewhere it can stay, for example `~/briefcase-recorder`. Chrome loads it from there, so don't delete or move it afterwards.
2. In Chrome, open `chrome://extensions`, turn on **Developer mode** (top right), click **Load unpacked** and choose the `extension` folder.
3. Pin **Briefcase recorder** from the puzzle-piece menu.

That's enough for recording. The Notion and Astra steps further down are optional.

To update later, replace the folder with the new copy and press the reload arrow on the recorder's card at `chrome://extensions`.

## While you record

On a Chrome page the recorder puts a small control bar in the bottom corner. It hides while you record. Move the pointer to that corner to bring it back. While it is showing, it is in the video.

- **Pause, stop, start again or discard** from the bar, the toolbar icon or the shortcuts below.
- **Draw** with a pen, highlighter, arrow or box. Drawings stay with the page as it scrolls, until you clear them.
- **Blur** anything confidential. Click it and it stays blurred for the rest of the take, even if the page reloads.
- **Mark** a moment, so the editor knows something happened there.
- **Mute** the microphone without stopping.
- **Move the camera** by dragging the circle. It settles in the nearest corner.

Under **Pointer and tools** in the popup you can also highlight the pointer, show a ring on each click, show the shortcuts you press, and have the picture zoom in where you click.

The popup shows a level meter for the microphone before you start. If the recorder has heard nothing ten seconds into a take, it tells you. It also keeps the screen awake until you stop.

## If a recording is interrupted

The video is written to disk as you record. If Chrome or the recorder stops unexpectedly, open the popup or the Recordings page. The take is still there, and **Save to Downloads** recovers all but the last few seconds.

## Recordings

**Recordings** in the popup lists your last 50 takes, each with a still, its length and its size. You can rename a take, play it, show it in its folder, open its edit brief, or delete it. Deleting asks whether to remove the video from Downloads too.

## Optional: script from Notion

Open the recorder's notes page and paste a Notion integration secret (`ntn_…`). Every heading on a page becomes a section. A line that starts with `Do:` is a cue for something to click, not something to say.

## Optional: edit with Astra

This needs the ChatGPT desktop app (it has the Codex command line in it) and Python 3 on your Mac. In Terminal, from this folder, run:

    sh native/install.sh

Then reload the extension at `chrome://extensions` and press **Check again** on the edit request page. To undo it, run `sh native/install.sh --remove`.

## Shortcuts

On a Mac, Alt is the Option key.

- Alt+Shift+R: start or stop recording
- Alt+Shift+P: pause or resume
- Alt+Shift+→ and Alt+Shift+←: next or previous section of the script

On the page being recorded:

- Alt+Shift+D: draw
- Alt+Shift+B: blur
- Alt+Shift+M: mark this moment
- Esc: put the pen or the blur tool away
- Cmd+Z: undo the last drawing

Mute, mark, draw and blur can also be given shortcuts that work anywhere in Chrome, at `chrome://extensions/shortcuts`.
