# P4 results: BU Friends end-to-end in the v86 VM

Image under test: `build/app` as built before the P5 merge (no `/tmp/restore.done` wait in `start-app.sh`). Browser: system `msedge`, headless, via `tools/e2e/harness.mjs`. Original app unchanged (`app/BUFriends.py` sha256 `16808eff...e280a` verified at the end; `app/database/BUFriends.db` untouched, all writes went to the in-guest copy).

Screenshots: `build/p4/shots/` (gitignored, 227 files). Per-run JSON: `tests/e2e/out/p4-results-*.json` and the merged `tests/e2e/out/aggregate.json` (scratch, gitignored candidates).

## How it was run

- Two VM boots (180 s and about 250 s under CPU contention). Scenarios were executed **step group by step group against one live VM** through `tools/e2e/session.mjs` (boots once, runs the real `p4-run.mjs` in "attached" mode via `globalThis.__EMU`). State accumulated in the VM exactly as in the plan order. A single uninterrupted fresh-boot run of the final `p4-run.mjs` was NOT done (it needs about 60 min of VM time); results below are the aggregation of the latest run of each step. The first boot's calibration also produced S00/S01 evidence (printed `S00 pass origin={"x":64,"y":55} users=71`, `S01.1-S01.3 pass`).
- Sum of recorded step times: 37 min. Wall clock was dominated by calibration and re-runs, boots and sign-up/sign-in PBKDF2 (161803 rounds, 5 to 40 s per hash in the emulated Python).

## Checklist (ROADMAP P4)

| Item | Result | Evidence |
|---|---|---|
| Sign up with fake `@bumail.net` and log in | PASS | S02 V1-V8 rejections (all validator messages seen, no row created, `S02.9`), S03 sign-up (`Uid=74`, hash/salt 32 bytes), S11 re-login with new password, S15 login. `p4-S02.V4-reject-V4.png`, `p4-S03-welcome.png` |
| MBTI quiz, then result screen | PASS | S04.1-S04.3: incomplete submit warns `[ 28 ]`, all-A gives ISFJ (log `Mind[..]` lists, DB `UserType='ISFJ'`), result screen. S10.4 all-B gives ENTP. `cal-17-incomplete.png`, `cal-18-result.png`, `p4-S10.4-result-entp.png` |
| Pick or remove interest tags | PASS | S10.2 (search "Cod"/"pop", 4 tags stored `[20,22,23,24]`), S10.3 (remove J-pop and the MBTI by their (x), add SEM, 5th selection warns `at most 4 tags`, DB `[NULL,1,20,22,24]`). `p4-S10.2-edit-with-tags.png`, `p4-S10.3-cap4.png` |
| Matching: tag filter, MBTI filter, Random | PASS | S05 (12 unique random uids, self and admins excluded), S06.1-S06.6: none selected, INTJ = {27,41,46,52}, SEM = {11,24,33,56} (both exact from the log), ENTJ+SEM no-match dialog, 9th selection `at most 8 tags`, Random! reloads. `p4-S06.4-no-match.png` |
| View another user's profile | PASS | S07 (`uid select review N` in the INTJ set), S07b MBTI popup. `p4-S07b-mbti-popup-thai.png` |
| Create posts (300 char limit) | PASS + ORIGINAL-APP | S09: empty warns; 299 chars stored (length 300 with the newline); 300 chars REJECTED ("cannot be longer than 300 characters"); 301st key warns and trims to 296 (counter `296/300`). The 299 max is original behavior. `p4-S09-len300.png`, `p4-S09-len301.png`, `cal-33-after301.png` |
| Edit profile (name, bio, tags, MBTI) | PASS | S10.1 messages (empty name, 33-char name, 101-char bio), no DB change on rejected saves; S10.2-S10.4 saves, MBTI removed then retaken |
| Change password, then deactivate account | PASS | S11 (all four negative messages, success, old password rejected, new accepted), S15 (empty, wrong, correct; rows gone from Users/UsersTag/Postings/Blacklists/Reports, `sessions.txt`=0, NOT in PermanentBanned, app restarted at SignIn). `p4-S11-pw-changed.png`, `p4-S15-goodbye.png` |
| Report a user | PASS | S08: frame at app (100,85) 700x410 verified by edge scan, close inserts nothing, send inserts `(74, 52, 'Violence', 'E2E report body text', 0)`. `p4-S08-dialog.png`, `p4-S08-sent.png` |
| Admin: queue, ban 7 days, reject, deactivate, search | PASS | S13.0-S13.6, S14, S14b (see table). `p4-S13.1-admin-reports.png`, `p4-S13.2-request-report-thai.png`, `p4-S14b-temp-banned.png` |
| Mouse-wheel in all scroll frames | PASS with caveat | Matrix below. Caveat: after a screen switch the pointer must leave and re-enter the app window before the wheel works (Tk `<Enter>` binding), see issue 3 |
| Thai text (MBTI descriptions) renders | PASS | Quiz questions, MBTI popup and report text all correct incl. tone marks and stacked vowels, Noto Sans Thai. `cal-16-quiz-q1.png`, `p4-S07b-mbti-popup-thai.png`, `p4-S13.2-request-report-thai.png`. Heart U+2764 shows as a monochrome glyph, not tofu |
| Message dialogs and popups position correctly | PASS with caveat | Every messagebox appeared centred on the app (centre about (514,355) of the 1024x768 screen), none off-screen. Keyboard handling needed a twm fix, see env changes and issue 2 |
| Data persists across reload, Reset demo | SKIPPED-P5 (reload/Reset). In-VM part PASS | S12: after killing the app, `sessions.txt` auto-login gave "Welcome back! [ Alice Edited ]" and the data was intact |

## Scenario table

| ID | Result | Notes |
|---|---|---|
| S00 | PASS | origin (64,55) confirmed (CAL-1); DB baseline 71 users, 45 tags, ADMIN [1,3,4]; wheel is a no-op on SignIn |
| S00.wheel | PASS | |
| S01.1-S01.3 | PASS | "does not exist", Permanently Banned, "Incorrect Password!" via Enter |
| S02.0, V1-V8, S02.9 | PASS | all messages as in the plan; wheel no-op on SignUp |
| S03 | PASS | `uidA=74` |
| S04.1-S04.3 | PASS | ISFJ deterministic; Tab traversal works (back, A/B radios, Submit) |
| S05 | PASS | first tab band at the TOP (guest y 157), pitch 224, not in a 6000 px parcel |
| S06.1-S06.6 | PASS | |
| S07 / S07b | PASS | S07 first run failed only on a wrong wheel expectation (an empty-post profile fits the window); split into S07 + S07b with a post-count-aware assertion |
| S08 | PASS | |
| S09 | PASS | ORIGINAL-APP limits |
| S10.1-S10.4 | PASS | S10.2 first run reported `name saved` failing: that was my own earlier calibration cancelling the edit; tags/bio verified by direct query, name verified in S10.3 |
| S11 | PASS | |
| S12 | PASS | in-VM restart only; page reload SKIPPED-P5 |
| S12.reload, Reset demo | SKIPPED-P5 | |
| S13.0-S13.6 | PASS | admin promoted in the guest copy only (`UPDATE UsersTag SET UserType='ADMIN'`), fixtures inserted in the guest; ban 7 days (`Blacklists` row +7 d, reports closed), reject (only that Rid), search then "already banned" warning then delete (user gone, e-mail in `PermanentBanned`, reports removed), admin logout |
| S14 | PASS | deleted user can neither sign in nor sign up |
| S14b | PASS | temp-ban sign-in message with From/Until 7 days apart (fixture row inserted then removed) |
| S15 | PASS | |
| S16 | PARTIAL | wheel matrix recorded below; dialog geometry judged on screenshots (the grid-diff bbox is polluted by menus and carets, see issue 8) |

### Wheel matrix (one notch = 60 px, CAL-2)

| Screen | Scrolls | Evidence |
|---|---|---|
| SignIn, SignUp, MbtiSuccessfully, ChangePassword, EditPage without tags, Administration outer | no (content fits) | cells changed 0 |
| Mbti quiz | yes | 1673 cells; first Thai question after 9 notches |
| Matching (random list, and the panel inside it) | yes | 10 notches = 600 px, returns exactly |
| ProfileReview | only when the user has posts | SusanoO had none: no scroll |
| Own profile (Create Post, Post button) | yes | 3 notches bring the Post button into view |
| EditPage with 4 interests | yes (moved) | |
| Add Interest | yes | |
| MyAccount | yes (illustration overflows the window) | |
| Administration inner list | yes | 450 cells |

## Environment changes made

| File | Change | Why |
|---|---|---|
| `vm/rootfs/root/.twmrc` | added `NoTitleFocus` | With twm's default focus-follows-pointer, a Tk messagebox loses keyboard focus as soon as the pointer crosses a window edge (Enter/Esc did nothing). Verified live in the guest: baseline fails, with `NoTitleFocus` Enter dismisses the dialog after a pointer round trip, and typing in the main window still works. **Not rebuilt into the image**: the image under test predates it. The runner works with or without it (it hovers the dialog first) |
| `tools/e2e/harness.mjs` | `E2E_SHOTS` env for the screenshot dir; `press()` maps `Return`->`Enter`, `BackSpace`->`Backspace` (Playwright key names) | test tooling |
| `tools/e2e/session.mjs` (new) | boots once, executes command files from `build/p4/cmd/` | allows calibration and step-wise runs on one VM |
| `tests/e2e/p4-run.mjs`, `targets.json` | calibration (see below) | test tooling |

No change to `app/`, `vm/sitecustomize.py`, xorg or fonts was needed.

Calibration results folded into the runner: origin (64,55) valid everywhere (CAL-1); notch = 60 px (CAL-2); canvas 2d `getImageData` works (CAL-3); keyboard reaches dialogs only while the pointer is over them without the twm fix (CAL-4, corrected); Escape = No and Enter = Yes (default button) in `askquestion` (CAL-5); Tab order back, A, B per question, Submit (CAL-6/7); Thai fine (CAL-8); tab bands at the top (CAL-9); filter panel closes whenever Match is pressed (CAL-10); emoji renders monochrome (CAL-11); coordinates for Matching tab bands, filter grid (pitch 82), Add Interest grid (3 cols, pitch 92), Edit page, MyAccount, ChangePassword, Administration rows (pitch 76), RequestReport corrected in `targets.json`.

Other runner fixes: pixel grid compared with tolerance (blinking caret), settle = pixels stable AND the python process idle (`/proc/<pid>/stat`, because Tk is single threaded and a screen build paints nothing for seconds), each `switching to` log line consumed once, dialog detection threshold 80 cells (a button hover changes about 50), `Control+/` select-all for clearing entries, results written per run.

## ORIGINAL-APP behavior (not failures)

- Post limit: 299 usable characters (trailing newline counts); 300 typed is rejected although the counter shows 300/300.
- Display name limit 24 at sign-up vs 32 in Edit profile; bio limit enforced only on save.
- Pressing Match!! destroys the filter panel before any message, including "no tags selected" and "no match".
- `TclError: bad window path name ".!matching.!canvas.!frame"` printed in `app.log` (4 times) when a wheel event hits the stale `bind_all` handler after the Matching page was rebuilt. Harmless, same code path on Windows.
- Add Interest placeholder "Search" is real, pre-selected text: typing at once replaces it, clicking first appends ("SearchCod").
- `print(self.password.get())` in Deactivate writes the plaintext password into `/root/app.log` (never publish logs).
- Whitespace-only bio crash and similar plan-listed quirks were deliberately not exercised.

## Differences from Windows (emulated environment)

- Tk messageboxes are Tk's own widgets (no native Windows MessageBox), drawn without a title bar by twm; fonts are Noto Sans (taller line height than Leelawadee UI, 25 px vs about 23 px at 13 pt).
- Entry and Combobox widths are slightly larger than the rounded background images (white edge sticking out on SignIn, SignUp, ReportUser frame right side). Cosmetic.
- The admin Report Request overlay (`place` 900x700, `Text height=15`) pushes the **Reject** button to the bottom edge: only a sliver (app y 596-600) is visible with Noto metrics; clicking the sliver works (S13.4 passed). On Windows with Leelawadee UI it is probably a little more visible but still near the edge. This is the one real usability concern.
- The "Welcome back" dialog shown before `mainloop` has a twm title bar (it is created before the root is mapped).

## Open issues, ranked

1. (Medium) Reject button of the admin Report Request overlay is almost off-window (see above). Not fixable without changing app layout or font metrics; options: a slightly smaller Noto metric override via `sitecustomize` (risky) or accept.
2. (Medium) Dialog keyboard handling: needs `NoTitleFocus` in `.twmrc` (added to the repo, requires an image rebuild). Mouse clicks on OK always worked.
3. (Medium) Wheel after a screen switch: the Tk wheel binding is installed on `<Enter>` of the ScrollFrame canvas, and no Enter fires when a new frame appears under a stationary pointer. The user must move the pointer out of the VM screen and back. Same Tk semantics on Windows is likely but unverified. Wrapper note for P5: do not rely on the wheel right after navigation; optionally synthesize a pointer leave/enter or a small hint in the help text.
4. (Low) `BUFRIENDS-READY` is delayed by the modal "Welcome back" dialog (already known to the coordinator); the runner uses `app.log` and the screen instead.
5. (Low) Sign-up, sign-in and password change take 5 to 40 s of emulated PBKDF2 each; the UI shows no progress. UX note for the demo page.
6. (Low) Screen builds are slow: Matching about 25 s, filter panel about 12 s, quiz about 9 s; the VM appears frozen meanwhile (pixels do not change while Tk builds).
7. (Low) Heart emoji monochrome; Thai OK.
8. (Info) The dialog bbox from grid diffs is polluted by menus and carets; use screenshots for geometry. Temp-ban dialog dates show Asia/Bangkok wall time derived from UTC DB values as designed.
9. (Info) Not done: page-reload persistence and Reset demo (SKIPPED-P5); a single uninterrupted fresh-boot run of the final script; 4-tag cap via the empty-profile path (cap was tested through the 3 interests + 2 selections path).
