# Screen reader test checklist (about 10 minutes)

Automated checks (axe-core, run in CI) cover labels, contrast, roles and focus,
but they cannot judge what it is like to use the app with a screen reader. Run
this on a real phone and record the result in the report.

**Before you start:** open the app link in Chrome (Android) or Safari (iPhone).
Turn on **TalkBack** (Android: Settings > Accessibility > TalkBack) or
**VoiceOver** (iPhone: Settings > Accessibility > VoiceOver, or triple-click the
side button if set up). Swipe right to move to the next item; double-tap to press.

| # | Step | Expected | Android | iPhone |
|---|---|---|---|---|
| 1 | Swipe through the start screen | Heading, three steps, "Start" button, privacy note are read in order | | |
| 2 | Double-tap Start, allow camera | Focus moves to "Ask a question" | | |
| 3 | Open Settings, turn on "I use a screen reader" | Switch is announced as on; press Done | | |
| 4 | Double-tap "Best-before date" with the camera on a food label | Guidance ("Move slightly closer…") and then the answer are read by the screen reader, with **no second voice** | | |
| 5 | Double-tap "Ask a question" and ask "What colour is this?" | A tone plays after the screen reader finishes, then the question is heard and answered | | |
| 6 | Double-tap "Repeat answer" | The last answer is read again | | |
| 7 | Type "where is my keys" in the text box and submit | The app says it can't look for keys yet and lists what it can find | | |
| 8 | Increase the phone's text size to the largest setting | Layout still fits, nothing overlaps or is cut off | | |
| 9 | Turn the screen reader switch off, ask again | The app speaks with its own voice | | |
| 10 | Lock the phone, unlock it, return to the app | Camera has stopped while hidden and restarts on the next question | | |

Record: phone model, OS version, browser, pass/fail per step, and anything
confusing. A short screen recording is good evidence for the report.

## Visual-only aids (should NOT be read out)

- [ ] With TalkBack or VoiceOver on, the boxes drawn on the camera view and the
      "Read: ..." line under it are not announced (they are marked `aria-hidden`):
      the spoken answer already says what was read.
- [ ] Turning off "Show what the assistant detects and reads" in Settings hides both.
