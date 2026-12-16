# Your own photos

Real photos make the best evidence. To test your own:

1. Put photos (JPEG) in this folder.
2. List them in `manifest.json` in this folder, for example:

```json
{ "items": [
  { "file": "milk.jpg", "task": "date", "question": "What is the best-before date?",
    "condition": "user photo", "level": 0, "capture": "photo",
    "expected": { "iso": "2027-05-22" } },
  { "file": "milk.jpg", "task": "read", "question": "Read the text",
    "condition": "user photo", "level": 0, "capture": "photo",
    "expected": { "text": "WHOLE BRITISH MILK" } }
] }
```

3. Open the harness, choose "Your own photos", and run.

For a date with no year printed, give the year the app should infer (the next
occurrence after the test date, 16 December 2026).
