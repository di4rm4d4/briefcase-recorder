# Briefcase recorder

A Chrome extension that records a tab, another app or your whole screen with your camera in a corner. It can show a script from Notion while you record, and it writes an edit request you can send to Astra 6.3 to edit the video.

## Install (about 2 minutes)

1. Clone or unzip this folder somewhere it can stay, for example `~/briefcase-recorder`. Chrome loads it from there, so don't delete or move it afterwards.
2. In Chrome, open `chrome://extensions`, turn on **Developer mode** (top right), click **Load unpacked** and choose the `extension` folder.
3. Pin **Briefcase recorder** from the puzzle-piece menu.

That's enough for recording. The next two steps are optional.

## Optional: script from Notion

Open the recorder's notes page and paste a Notion integration secret (`ntn_…`). Every heading on a page becomes a section. A line that starts with `Do:` is a cue for something to click, not something to say.

## Optional: edit with Astra

This needs the ChatGPT desktop app (it has the Codex command line in it) and Python 3 on your Mac. In Terminal, from this folder, run:

    sh native/install.sh

Then reload the extension at `chrome://extensions` and press **Check again** on the edit request page. To undo it, run `sh native/install.sh --remove`.

## Shortcuts

- Alt+Shift+R: start or stop recording
- Alt+Shift+P: pause or resume
- Alt+Shift+→ and Alt+Shift+←: next or previous section of the script
