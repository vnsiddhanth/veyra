# Usability test: can five people finish a real edit?

Goal: find where real people get stuck, before adding more features. Five sessions find most of the
problems a design has; more people mostly find the same ones again.

## Who

Five people who edit video sometimes but are not professional editors. Mix them:

- 2 who make short videos for social media on a phone
- 1 student or teacher who makes class videos
- 1 small-business owner who makes product or shop videos
- 1 hobby filmmaker who has used a desktop editor (Premiere, DaVinci Resolve, CapCut desktop)

At least two should use Windows laptops that are a few years old, and one should prefer Hindi or
another Indian language (to try Automatic subtitles in that language).

## Setup

- Their own laptop if possible, in Chrome or Edge, at https://veyraedit.pages.dev.
- A folder with the test media: two phone videos (one portrait), one with someone speaking for about
  a minute, three photos (one portrait of a person), one music file.
- Record the screen and their voice (with their permission). Ask them to think aloud.
- One facilitator who only reads tasks and says "What would you do next?". Never help, never point.
- 45 minutes per person. Stop a task after 6 minutes and move on (that counts as "did not finish").

## Tasks (read one at a time)

1. **Shrink a video.** "Your friend can only receive files under 25 MB. Make this video small enough to send."
2. **Cut a clip.** "Keep only the part from the dog jumping to the end, and save it."
3. **First edit.** "Make one video from these two clips, with the second one first, and add a title at the start. Save it as an MP4."
4. **Subtitles.** "This video has someone talking. Add subtitles people can read, and save the video with them."
5. **Remove words.** "In the talking video, remove the sentence where they say 'um, let me start again'."
6. **Photo cut-out.** "Take this portrait, remove the background, put it on a blue background with the text 'Sale today', and save it for Instagram."
7. **Many files.** "Make all these photos smaller in one go."
8. **Offline.** (Only if they installed the app.) "Turn off Wi-Fi. Compress this video again."

## What to note for each task

| Task | Finished? (yes / with hesitation / no) | Time | Where they stopped or went wrong | What they said | Severity (1 cosmetic – 4 blocks the task) |
|---|---|---|---|---|---|

Also note, across the session:

- The first thing they clicked on the home page.
- Words they did not understand (write them down exactly).
- Any moment they worried about their files being uploaded.
- Errors they saw, and whether the error message helped them recover.

## After each session (5 minutes)

- "What was the hardest part?"
- "Was anything confusing or surprising?"
- "Would you use this again? For what?"
- "How sure are you that your files stayed on your computer? Why?"

## After all five

1. Put every problem in one list. Merge duplicates and count how many people hit each one.
2. Fix anything at least two people hit, or anything rated 4, before starting new features.
3. Re-test only the changed tasks with two new people.
4. Write the results and fixes in `DEVELOPMENT_ROADMAP.md` under the usability item.
