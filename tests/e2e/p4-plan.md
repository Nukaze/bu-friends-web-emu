# P4 end-to-end test plan: BU Friends in the v86 VM

Status: written from static analysis of `app/BUFriends.py` (commit 302e7df snapshot), the seed DB, the harness API and the P3 screenshots.
Nothing here has been executed. Items that need a first real run are tagged `CAL-n` (section 6).

Files: `targets.json` (click map), `p4-run.mjs` (runner skeleton, `node --check` clean), this plan.

## 0. Conventions

### 0.1 Coordinates

- App coordinates (ax, ay): 0..900 x 0..600, the Tk client area.
- Guest coordinates: `gx = ax + 64`, `gy = ay + 55` (screen 1024x768). Evidence: `p3-signin.png` has the twm title bar at y=36..54 and the client area at x=64..963, y=55..654. Independent check: SignUp `place(x=280,y=150)` shows up at guest (344,205).
- Harness `Emu.click(gx, gy)` takes guest coordinates. The runner wraps this as `clickT(screen, widget)`.
- `targets.json` field `conf`:
  - `exact`: literal `place()`/`create_window()`/`create_line()` coordinates (plus half the image size).
  - `calibrated`: measured on the P3 screenshots.
  - `est`: derived from `pack()`/`grid()`; expect +-15 px; every one of these needs a screenshot check.
  - `calib`: depends on dynamic content; must be located at run time by colour (`PX.find`, `PX.runsV`).
- `scroll:true` means the `y` is a CONTENT y (viewport y = y - scrollY). Everything is at scroll offset 0 otherwise.

### 0.2 Oracles (in order of trust)

1. `/root/app.log` (harness `e.readFile('root/app.log')`, `PYTHONUNBUFFERED=1`). `switch_frame` prints `switching to <class '__main__.X'>` on every screen change, so `waitScreen('Matching')` is the screen oracle. Outcome lines used: `signup commit`, `[SignUp Validator Reject]`, `mbti commited !`, `uid select review N`, `final uuidlst select random [..]`, the random `randLst` print, `deactivate account`, `same password`.
2. SQLite in the guest through the serial shell (`agetty --autologin root` runs on ttyS0, so `e.sh()` works): `python3 -c "...sqlite3.connect('file:/root/app/database/BUFriends.db?mode=ro',uri=True)..."`. Output is wrapped in `@@[..]@@` so it can be parsed out of the tty echo. `e.readFile()` must NOT be used for the DB (UTF-8 decoding corrupts the binary). Never select `PassHash`/`PassSalt`.
3. Pixels read from the v86 canvas via `getImageData` (no PNG decoder is installed in Node): colour anchors, region hashes for scroll detection, 16x16 cell grids diffed to find dialog bounding boxes.
4. Screenshots `p4-<step>-<label>.png` for human or agent review (Thai text, emoji, dialog layout).

### 0.3 Input rules learnt from P3

- `p3-typed.png`: after clicking the password field the first keystroke (`S`) went into the e-mail field. Always wait `E2E_SETTLE` (600 ms) after a click before typing and verify through the log or DB, not by assuming focus.
- Never press Tab inside the SignIn/SignUp forms: placeholders are real text and Tab does not clear them.
- Select-all in Tk is `Ctrl+/` (Ctrl+A is "line start"). Clearing an Entry: `End` then N x `BackSpace`.
- Dialogs: Tk messageboxes are separate toplevels. Dismiss with `Return` (default button) after hovering the pointer over the dialog (X focus follows the pointer under twm: unverified, CAL-4), confirm through the log. For askquestion, `Return` = Yes; No = `Escape` (CAL-5).
- Wheel: the guest shim turns `Button-4/5` into `<MouseWheel>` with delta +-120, so one wheel event = one "unit" = 1/10 of the canvas height = 60 px (`yscrollincrement` is 0). Assumed: one `mouse.wheel()` call = one event (CAL-2). Jiggle the pointer first so the ScrollFrame canvas receives `<Enter>`.
- A ScrollFrame only scrolls when `interior.winfo_height() > root.winfo_height()`.

### 0.4 Runner switches

| Env | Effect |
|---|---|
| `E2E_ONLY=S02,S03` | subset (a scenario whose prerequisite state is missing fails or skips) |
| `E2E_STRICT=1` | abort on first failure |
| `E2E_ALLOW_DB_WRITE=1` | permit guest-side DB fixtures (admin promotion, report rows) |
| `E2E_ADMIN_MODE=promote` | enable S13/S14 (see section 3) |
| `E2E_PERSIST=1` | enable the page-reload scenario (needs P5) |
| `E2E_HARNESS`, `E2E_CHANNEL`, `E2E_TYPE_DELAY`, `E2E_SETTLE` | overrides |

Import path: the runner walks up from its own directory looking for `tools/e2e/harness.mjs`, so it works both after merge (`../../tools/e2e/harness.mjs`) and from this worktree (five levels up reaches the main checkout; `../../../../tools/...` would be off by one).

## 1. Screens and targets

The full map (213 entries, 20 screens) is in `targets.json`. Summary of what is exact and what is dynamic:

| Screen | Layout source | Key targets (app coords) | Confidence |
|---|---|---|---|
| SignIn | pack, screenshot | email (676,247), password (676,309), Sign-In (649,421), Sign-Up link (722,487) | calibrated |
| SignUp | place + create_window | entries x=475, y=168/238/308/378; Sign Up (362,456); Cancel (568,456) | exact / calibrated |
| SignUp complete | create_window | MBTI test (641,381), Let's Go (641,481) | est |
| Mbti quiz | pack, 28 blocks of ~620 px | back (62,42); radios dynamic; Submit at content y ~17900 | exact for back only |
| MbtiSuccessfully | place | MATCHING (731,455); EDIT PROFILE (481,455); new-user flow: single MATCHING (631,455) | est |
| Matching | place (top bar), pack (tabs) | hashtag button (417,39), my profile (844,40); tabs dynamic | exact / calib |
| Matching filter panel | frame at (50,75), grid | MBTI 4x4: x=155/333/511/689, y=179+72r; tags: 45 in 4 cols, y=485+72r; Match/Random/close at content y ~1385 | est |
| ProfileReview / Profile / AdminReview | pack | back (27,27), hamburger (866,26), menu items at x=754, y=71/123/175 | est |
| ReportUser dialog | frame at (100,85) 700x410 | close (765,111), details (450,335), Send (452,450) | exact / est |
| EditPage / Add Interest | pack+grid | name (522,144), bio (522,231), tags irregular; Add Interest tag grid 3 cols x=208/450/692, y=224+82r | est |
| MyAccount | pack | Change Password (450,141), Deactivate (450,203) | est |
| ChangePassword | pack, `create_line` anchors | entries (450,172/266/360), Update (450,462) | exact |
| Deactivate | pack | password (450,386), button (450,474) | est |
| Administration | pack | search (300,38), logout (850,37), tabs (250,107)/(650,107), report rows (140,173+65n) | est |
| RequestReport overlay | pack on root at (0,0) 900x700 | close (865,26), @name (180,83), Reject (450,532) | est |

### 1.1 Widgets whose position is dynamic (runner locates them by colour)

- Matching user tabs. `usersFrame` is `pack(side=TOP, expand=1)` inside a 6000 px tall canvas, so the tab block is centred vertically in a ~5900 px parcel: the first tab is NOT near the top. Scroll until colour (230,238,253) (the `rectangle.png` band) shows, find the band with `PX.runsV`, then click the band-relative "next" icon at (+741,+55). Do not click the band centre: Labels sit on top of the Button and swallow the click.
- Filter panel Match!!/Random! are below the viewport (45 tags in 12 rows of ~72 px). Scroll until (87,80,218) (buttonRaw) or (59,213,130) (buttonDice) appears.
- Profile pages: MBTI tag, Post box and Post button move with bio line count and tag count. Locate by tag colour: NT (175,134,227), NF (153,213,117), SJ (131,216,239), SP (210,199,93); Post button (87,79,217).
- EditPage tags: mixed `pack(anchor)`/`pack(side=LEFT)` layout; locate by tagEdit (136,163,243), add icon gray (153,153,153), Save button (87,79,217).
- Mbti quiz: question order is a random permutation per visit (`random.sample`). Radios have bg (46,48,51).
- Admin SearchUser popup: placed at (43,62) on the root; closes on any outside click.
- Tk messageboxes: size depends on text; found by screen diff.

## 2. Validation rules and expected messages

| Where | Rule | Dialog (title | text) |
|---|---|---|---|
| SignUp | any field empty/blank, or a space in the e-mail. Note: untouched placeholders count as non-empty, but "Enter your BU-Mail" contains spaces, so clicking Sign Up immediately gives this error | Incomplete | `Information cannot be empty` + `Please sign up form again` |
| SignUp | e-mail must contain `@bumail.net` (substring test) | Incomplete | `BU Friends exclusive for Bangkok University` / `Use student mail  [ bumail.net ]  only` |
| SignUp | password != confirm (checked BEFORE length) | Incomplete | `Password do not matching` |
| SignUp | password < 8 chars | Incomplete | `Invalid password!` / `[ Required ] At Least 8 Characters` ... `Your password have N characters` |
| SignUp | password needs a digit and a letter | Incomplete | `Invalid password!` / `[ Required ] Mixture of Letters and Numbers` |
| SignUp | display name <= 24 chars (checked after the password rules) | Incomplete | `Display name cannot be longer than 24 characters` |
| SignUp | e-mail in `Users` | Incomplete | `[ x ] has already existed` |
| SignUp | e-mail in `PermanentBanned` | Incomplete (error icon) | `[ x ] has been Permanently Banned` |
| SignUp ok | | Successful | `Welcome to BU Friends [ name ] ` / `Have a great time in BU Friends` |
| SignIn | unknown e-mail | Failure | `[ x ] does not exist ` / `Please check bu-mail carefully and try again` |
| SignIn | PermanentBanned e-mail | Banned | `[ x ] has been Permanently Banned` |
| SignIn | wrong password | Failure | `Incorrect Password! Please Try Again.` |
| SignIn | active ban | Banned | `<mail> has been banned from BU Friends` / `From [ dd-Month-yyyy HH:MM ] ` / `Untill [ ... ]` (Asia/Bangkok) |
| SignIn ok | | Welcome | `Welcome Back [ name ] ` / `Have a great time in BU Friends.` |
| Mbti | any unanswered question | Incomplete | `Please answer MBTi Quiz completely` / `You are left with [ n ] Quiz answers that must be answered.` |
| Post | blank | Warning | `Your post cannot be empty` |
| Post | `len(get(1.0,END)) > 300`. `END` includes the trailing newline, so 300 typed chars are rejected. The real maximum is 299 | Warning | `Your post cannot be longer than 300 characters` |
| Post / report details | KeyRelease handler: text length > limit (300 post, 256 report) pops a warning and deletes the last 5 chars plus newline | Warning | `Post cannot be longer than 300 characters.` / `Please try again.` (report: `Report Details ... 256`) |
| Edit | name empty | Warning | `Your name cannot be empty` |
| Edit | name > 32 (note: SignUp allows only 24) | Warning | `Your display name cannot be longer than 32 characters` |
| Edit | bio > 100 | Warning | `Your bio cannot be longer than 100 characters` |
| Edit | interest cap: 4 interests (tagList has 5 slots incl. MBTI) | Warning | `You can select tag at most 4 tags` |
| Edit ok | | Successful | `Profile has been successfully edited` |
| Filter | nothing selected | Warning (info) | `You did not select any tags` / `Please try again` |
| Filter | more than 8 selected | Warning | `You can select tag at most 8 tags` |
| Filter | no result | Notification | `Currently no one matches your tags required ...` with U+2764 hearts (emoji font check) |
| Filter ok | | Notification | `Matched!!!` |
| ChangePassword | current empty | Warning | `Please enter current password` |
| ChangePassword | new <8 chars or no letter/digit | Incomplete | `Invalid password!!!` / `[ Required ] At least 8 characters` / `[ Required ] A mix of letters and number` |
| ChangePassword | new != confirm | Incomplete | `Password do not matching` |
| ChangePassword | wrong current | Incomplete | `Incorrect current password!` |
| ChangePassword ok | | Successful | `Password has been successfully changed` |
| Deactivate | empty | Warning | `Please enter your password` |
| Deactivate | wrong | Incomplete | `Incorrect password! Please try again` |
| Deactivate ok | askquestion Yes, then info, then `destroy()` (process exits, `start-app.sh` restarts it in 1 s) | Notification / Successful | `Are you sure you want to deactivate account?` / `Your account has been deactivated` / `Have a nice time and GOOD BYE ...` |
| Logout (profile menu, Admin button) | askquestion | Notification | `Are you sure you want to log out?` |
| Admin ban | askquestion, then first ban: info | Warning / Successful | `Are you sure you want to ban this account?` / `This account has been banned` |
| Admin ban of banned user | Status=1 | Incomplete | `This account has already banned` / `***Policies***` ... |
| Admin ban, Amount >= 3 | | Warning | `This account has been banned 3 times` / `If you continue, this account will be deactivted` |
| Admin delete | askquestion | Warning | `Are you sure you want to deactivate this account?` then `This account has been deactivated` |
| Report sent | | Successful | `[ name ] has been reported` / `Thank for information` |

### 2.1 MBTI logic and a deterministic result

- 28 questions: 7 each for IE, NS, FT, PJ. Each question has answer letters `[A, B]` (A is the left radio, B the right). The question ORDER is random per visit (`random.sample`), the letters inside a question are fixed.
- Per dimension the code counts answers whose letter is the "1" letter (E, S, T, J). The result letter is the "1" letter iff the count is > 3 (>= 4 of 7); otherwise I, N, F, P.
- Counting the seed data: A-answers that are "1" letters: IE 3, NS 4, FT 3, PJ 4. B-answers: IE 4, NS 3, FT 4, PJ 3. Therefore:
  - **all-A (28 left radios) = ISFJ**, **all-B = ENTP**, independent of the shuffle. They are exact letter-wise complements, which also makes a good cross-check if the data ever changes.
- Reaching them without scroll calibration: keyboard. Tab order should be back button, then (A, B) per question in creation order, then Submit. Space invokes a Radiobutton or Button. Per question: A = `Tab Space Tab`, B = `Tab Tab Space` (focus always ends on that question's B radio). Start with one `Tab` (back button) and finish with `Tab Space` (Submit). CAL-6/7: confirm with screenshots; fallback is clicking by colour (46,48,51).
- `MbtiSuccessfully`: `newUserFlow==1` (arrived from sign-up) shows only MATCHING at x=500; otherwise EDIT PROFILE (x=350) and MATCHING (x=600). `Matching` resets `newUserFlow` to 0.

## 3. Database facts and the admin account

### 3.1 Seed DB (read-only inspection)

- `Users` 71 rows (Uid 1..73 minus 13 and 65), `UsersTag` same Uids, `Tags` 45, `Postings` 41, `Blacklists` 0, `PermanentBanned` 1 (`tsuyu.asui@bumail.net`), `Reports` 3 (all Status 0), `sessions.txt` = `0`.
- Tags (Tid order): 1 SEM, 2 DMC, 3 LAW, 4 CA, 5 BA, 6 AC, 7 HTM, 8 EN, 9 FAB, 10 Arch, 11 ITI, 12 Econ, 13 BUI, 14 BUCI, 15 Movies, 16 Anime, 17 Sports, 18 Gamer, 19 Readings, 20 Coding, 21 Musics, 22 K-pop, 23 J-pop, 24 T-pop, 25 Series, 26 Netflix, 27 Study, 28 Learnner (sic), 29 Geek, 30 Programming, 31 BlockChain, 32 Crypto, 33 Shabu Lover, 34 Foodie, 35 `Clubbing ` (trailing space), 36 Cosplay, 37 Travel Lover, 38 Basketball, 39 Skateboard, 40 Cafe-hopping, 41 Working-out, 42 `Outdoors ` (trailing space), 43 Indoors, 44 Dog-Lover, 45 Cat-Lover.
- Seed reports: Rid 1 (reporter 5 -> 66 BakugoExploser, Violence, Thai detail), Rid 2 (67 -> 66, Violence), Rid 3 (34 -> 22 ZhongLi, Fake Account).
- Deterministic filter expectations (non-admin, non-banned, excluding self): MBTI INTJ = {27,41,46,52}; ESTP = {42,48,59}; ENTJ = {29,40,63,66}; tag SEM (Tid 1) = {11,24,33,56}; ENTJ + SEM = none.
- Only Uid 2 has no MBTI and no admin type besides new sign-ups; new users get `Uid = max+1 = 74` in both tables (the tables are aligned).

### 3.2 Admin accounts

- ADMIN rows in `UsersTag`: Uid 1 `genesis@bumail.net` (Chosen-Genesis), Uid 3 `ruethaimata.kwan@bumail.net` (Hunxoza), Uid 4 `anupun.khum@bumail.net` (wAtcher_). Passwords are unknown (only PBKDF2 hashes), so the admin flow cannot be entered with a seed account as shipped.
- Password scheme: `hashlib.pbkdf2_hmac('sha256', password.encode('utf-8'), salt, 161803)` with `salt = os.urandom(32)`; hash and salt are stored as BLOB (Python `bytes`, 32 bytes each). Login compares bytes to bytes, so hex strings would fail.
- Options, none touching `app/`:
  - **A. Promote a test user (recommended, implemented in the runner as `E2E_ADMIN_MODE=promote`).** Sign up `e2e.admin@bumail.net` through the UI, then in the running guest: `UPDATE UsersTag SET UserType='ADMIN' WHERE Uid=<uid>` via `python3 -c "import sqlite3..."` over `e.sh`. No hash handling, the password is the one typed at sign-up, the shipped DB is untouched, and before P5 the write is discarded on reload. After P5 (IndexedDB overlay) the write would persist, so the Reset-demo scenario must run last, or the promotion must be skipped in persistence runs.
  - **B. Set a known password on a seed admin at test time.** In the guest: generate `salt = os.urandom(32)`, `h = hashlib.pbkdf2_hmac('sha256', b'<pw>', salt, 161803)`, then `UPDATE Users SET PassHash=?, PassSalt=? WHERE Uid=1` with both parameters as `bytes`. Same lifetime as A. Useful only if a seed admin must be used.
  - **C. Test-only DB copy.** The orchestrator builds a second guest image variant whose `BUFriends.db` has the B update applied (same snippet, run on the host against a copy). The shipped `app/database/BUFriends.db` stays byte-identical. Heavier (second image or an overlay file) and the credential would ship with the test image, so prefer A.
  - **D. Do not test admin.** Not acceptable for the P4 checklist.
- Destructive admin actions (ban, delete) must target test-created users only (never seed users), as done in S13.

## 4. Scenarios

Each scenario lists: action (click targets in app coords) -> expected visible result -> verification. IDs match `p4-run.mjs` steps. Test identities: A = `e2e.alice@bumail.net` / `E2eTest123` / "Alice E2E"; C = `e2e.victim@bumail.net`; admin = `e2e.admin@bumail.net`. Screenshot names are `p4-<step>-<label>.png`.

A fresh VM boot per run is assumed (state accumulates: the order below matters).

### S00 Baseline
1. Wait for `BUFRIENDS-READY`, `waitScreen('SignIn')`. Measure origin (first non-black pixel on a row, SignIn right pane colour (182,224,247) on a column). Expect (64,55).
2. DB: Users >= 71, Tags 45 (SEM..Cat-Lover), ADMIN Uids [1,3,4], `sessions.txt` = 0.
3. Wheel on SignIn (700,300): region hash unchanged (interior is not taller than the window).

### S01 Sign-in negatives
| Step | Action | Expected |
|---|---|---|
| S01.1 | click (676,247) type `nobody.here@bumail.net`; click (676,309) type `whatever123`; click Sign-In (649,421) | Failure dialog "does not exist"; stays on SignIn |
| S01.2 | clear e-mail, type `tsuyu.asui@bumail.net`, click Sign-In | Banned error "Permanently Banned" |
| S01.3 | e-mail `genesis@bumail.net`, password `WrongPass1`, press `Return` in the password field | "Incorrect Password! Please Try Again."; log has no `switching to ... Matching` |

### S02 Sign-up validation (state: SignUp opened through the (722,487) link)
Reset between cases with Cancel (568,456) then the link again, so placeholders are fresh.

| Case | Fill (click entry, wait, type) | Expected message |
|---|---|---|
| V1 | nothing, click Sign Up (362,456) | `Information cannot be empty` |
| V2 | e-mail `e2e.x@gmail.com` | bumail.net message |
| V3 | e-mail ok, pw `Passw0rd1`, confirm `Passw0rd2` | `Password do not matching` |
| V4 | pw+confirm `Ab1` | `Your password have 3 characters` |
| V5 / V5b | pw `abcdefgh` / `12345678` | `Mixture of Letters and Numbers` |
| V6 | valid pw, display name of 25 `n` | `cannot be longer than 24 characters` |
| V7 | e-mail `genesis@bumail.net`, valid rest | `has already existed` |
| V8 | e-mail `tsuyu.asui@bumail.net`, valid rest | `Permanently Banned` |

Verify: log has `[SignUp Validator Reject]` (V1..V6 are caught before the DB step), `SELECT count(*) FROM Users` unchanged, no `e2e.v*` rows (S02.9). Visual: dialog text in screenshots. Wheel on SignUp: no-op.

### S03 Sign-up success (user A)
Fill entries at (475,168/238/308/378): `e2e.alice@bumail.net`, `E2eTest123`, `E2eTest123`, `Alice E2E`; click Sign Up (362,456). Expected: Successful dialog "Welcome to BU Friends [ Alice E2E ]" then the complete screen (`regiscompleterz.png` with two buttons at (641,381) and (641,481)).
Verify: log `signup commit`; DB `Uid = max+1`, `UsersTag` row all NULL, `Bio` NULL, `PassHash`/`PassSalt` 32 bytes each.

### S04 MBTI quiz (Thai text, wheel, threshold)
| Step | Action | Expected / verify |
|---|---|---|
| S04.1 | click (641,381) | `Mbti` screen: banner, back button (62,42), Thai question text. Screenshot at top and after 8 notches (Thai glyph shaping, CAL-8). Wheel 5 notches: region hash changes, returns on scroll back |
| S04.2 | keyboard: `Tab` x2 per question (no selection) then Submit | Warning `You are left with [ 28 ] Quiz answers`; no `mbti commited` in the log |
| S04.3 | keyboard all-A (see 2.1) | log `ISFJ`, `mbti commited !`, `MbtiSuccessfully`; DB `UserType='ISFJ'`; screenshot shows `ISFJ.png` and the single MATCHING button (newUserFlow=1) |

### S05 Matching, Random
Click MATCHING (631,455). Expected: Matching with top bar (search bar (417,39), profile (844,40)) and ~12 tabs far below (dynamic).
Verify: log `randLst` has 12 unique uids, excludes uid A and every ADMIN; tabs found by colour (230,238,253) after N notches (record N: CAL-9); wheel 10 notches changes the region, scroll back restores it.

### S06 Matching filters
Open the panel: click (417,39); panel at (50,75) with 4x4 MBTI grid and 45 tags.

| Step | Action | Expected |
|---|---|---|
| S06.1 | scroll until Match!! (87,80,218) is visible, click it | "You did not select any tags" |
| S06.2 | select `mbti_INTJ` (155,179), Match | "Matched!!!", Matching reloads with 4 tabs + blanks (first blank tab text: "Search results only include your filter MBTi & Tags visible to You."); log `final uuidlst` = {27,41,46,52} |
| S06.3 | tag `SEM` (155,485) only, Match | uids {11,24,33,56} |
| S06.4 | `mbti_ENTJ` + SEM, Match | no-match message with hearts (check emoji glyph, CAL-11) |
| S06.5 | select 8 MBTI codes then a 9th | warning "at most 8 tags" (9th stays unselected) |
| S06.6 | Random! (59,213,130) | new 12-uid random list in the log |

Note: the filter is sticky (`matchFilter=1`) until Random! is used.

### S07 View another profile (+ Thai popup)
From the INTJ filter result: find a tab band, click its next icon (band left+741, band top+55). Verify via log `uid select review N` with N in {27,41,46,52} (assert on the log: with >12 matches a tab label may belong to a different uid than the profile it opens). Screens: `ProfileReviewPage`, avatar `avt{N%6}`, name, bio, MBTI tag (NT purple). Click the MBTI tag: popup centred at (450,300) with a Thai description (render check, CAL-13), close it. Wheel on the profile scrolls.

### S08 Report a user
Hamburger (866,26) -> "Report" (754,71): ReportUser frame at app (100,85), 700x410 (bbox check on colour (238,238,238): x 164..864, y 140..550 guest). Close (765,111): no row inserted. Reopen, click details (450,335), type `E2E report body text`, Send (452,450). Expected info "[ name ] has been reported"; DB last `Reports` row = (A, N, `Violence`, text, Status 0). Optional: Subject combobox (440,210), pick a different subject (CAL-14); 256-char limit warning.

### S09 Posting
Back (27,27) -> Matching -> profile button (844,40) -> `ProfilePage`. Scroll 3 notches; locate the Post box and the Post button (87,79,217).
| Case | Action | Expected |
|---|---|---|
| empty | click Post | "Your post cannot be empty" |
| 299 | type 299 `a`, Post | stored, page reloads, DB `length(Detail)=300` (newline stored) |
| 300 | type 300 `b`, Post | "cannot be longer than 300 characters" (quirk), no insert |
| 301 | clear (`Ctrl+/`, BackSpace), type 301 `c` | warning appears on the 301st key release; text trimmed to 296; counter shows `296/300` |
The new post appears at the top of the posts section (`postList[-i]`, newest first).

### S10 Edit profile
| Step | Action | Expected |
|---|---|---|
| S10.1 | hamburger -> "Edit profile" (754,71). Empty name + Save; name of 33 `N` + Save; bio of 101 `x` + Save | the three warnings; no DB change |
| S10.2 | bio `hello e2e`; "+" -> Add Interest; search `Cod` + `Return` (only Coding at (208,224)); click it; search `pop` (K-pop/J-pop/T-pop in row 0); click all three; back arrow (26,26); Save | tags 20,22,23,24 saved in Tid order; "Profile has been successfully edited"; name `Alice Edited`; a 5th tag attempt warns "at most 4 tags" (CAL-19) |
| S10.3 | delete one interest (click right padding of the tag); click the MBTI tag; Save | one `Tid` cleared, `UserType` NULL |
| S10.4 | "Do the test?" (522,318) -> all-B quiz -> ENTP; two-button result screen: EDIT PROFILE (481,455) | DB `UserType='ENTP'` (complement of ISFJ); newUserFlow=0 so the quiz back button goes to EditPage |

Hazard: do not save a whitespace-only bio (`len(None)` raises inside the Tk callback).

### S11 Account: change password, logout, login
Hamburger -> "My account" (754,123) -> Change Password (450,141). Cases: all empty + Update (450,462) -> "Please enter current password"; `short1`/`short1` -> "Invalid password!!!"; new != confirm; wrong current -> "Incorrect current password!"; success -> "Password has been successfully changed" and back on MyAccount. Back (26,26), hamburger -> "Log out" (754,175) -> Yes: SignIn, `sessions.txt`=0. Sign in with the OLD password: "Incorrect Password!"; NEW password: Welcome dialog, Matching. Wheel on MyAccount (borderline ~590 px content: record the result, CAL-21), ChangePassword (no scroll).

### S12 Persistence
- In-guest (P4): `sessions.txt` = uid; `pkill -f BUFriends.py`; wait for the new `switching to ... Matching` in `app.log` (NOT the READY marker: it is emitted after `__init__`, and the auto-login "Welcome back" box blocks `__init__`); dialog "Welcome back! [ Alice Edited ]"; DB intact.
- Page reload (P5 only, `E2E_PERSIST=1`): reload, wait READY, repeat the asserts, then "Reset demo" must restore the original DB (Users back to 71). Skipped by default: without the IndexedDB overlay a reload discards everything.

### S13 Administration (needs `E2E_ALLOW_DB_WRITE=1 E2E_ADMIN_MODE=promote`)
| Step | Action | Expected / verify |
|---|---|---|
| S13.0 | logout; sign up C and the admin user via UI; promote admin; insert a report A->C and 8 filler reports | queue by Rid: 1-3 seed, 4 = S08 report, 5 = A->C, 6-13 fillers (A reports user 5) |
| S13.1 | sign in as admin | Welcome dialog -> `Administration` (log); report list; wheel in the inner list scrolls (inner ScrollFrame 800x440), outer page does not; Blacklist tab empty |
| S13.2 | click row 1 (140,173) | RequestReport overlay with Thai detail (render check); Close (865,26) |
| S13.3 | row 5 (140,433) -> `@Victim E2E` (180,83) -> AdminReviewPage -> hamburger -> Blacklist (754,71) -> Yes | "This account has been banned"; DB `Blacklists` (C, Amount 1, Status 1, End = Start + 7 days), C's reports Status 1; Blacklist tab shows "This account has been banned 1 times" |
| S13.4 | row 4 (140,368) -> Reject (450,532) | only that Rid becomes Status 1 |
| S13.5 | search `e2e.vic` + `Return` -> result (130,82) -> AdminReview -> Blacklist -> Yes | warning "This account has already banned"; then Delete account (754,123) -> Yes -> "has been deactivated"; C gone, `PermanentBanned` has C's e-mail, C's reports removed |
| S13.6 | Admin logout (850,37) -> Yes | SignIn |

### S14 Banned users cannot return
Sign in as C: "Permanently Banned". Sign up with C's e-mail (valid password): "Permanently Banned". Temporary-ban login message (needs a second banned-but-not-deleted user) is CAL-25.

### S15 Self-deactivate
Log in as A. Hamburger -> My account -> Deactivate (450,203). Empty -> "Please enter your password"; wrong -> "Incorrect password!"; correct (`E2eChanged456`) -> askquestion Yes -> info -> process exits, app restarts at SignIn. Verify: rows removed in `Users`, `UsersTag`, `Postings`, `Blacklists`, `Reports` (both columns), `sessions.txt` = 0, NOT in `PermanentBanned`.

### S16 Matrices
- Wheel matrix (expected scrollable): SignIn no, SignUp no, Mbti yes, MbtiSuccessfully no, Matching yes, filter panel yes (inside Matching), ProfileReview yes, Profile yes, EditPage yes, AddInterest yes, MyAccount borderline, ChangePassword no, Deactivate borderline, Administration inner list yes (>=7 rows), Administration outer no, RequestReport no.
- Dialog positioning: every recorded dialog bbox inside 1024x768 and roughly centred over the app; ReportUser frame exactly at (100,85) in app coordinates.
- Thai/emoji review list: quiz question (S04.1), MBTI popup (S07), report Rid 1 (S13.2), user 66's bio (open via admin search `Bakugo`), filter no-match hearts (S06.4).

## 5. Roadmap checklist mapping

| ROADMAP item | Scenarios |
|---|---|
| Sign up with fake e-mail and log in | S02, S03, S11 |
| MBTI quiz, result screen | S04 |
| Pick or remove interest tags | S10.2, S10.3 |
| Matching: tag filter, MBTI filter, Random | S05, S06 |
| View another user's profile | S07 |
| Create posts (300 limit) | S09 |
| Edit profile | S10 |
| Change password, then deactivate | S11, S15 |
| Report a user | S08 |
| Admin: queue, ban, reject, deactivate, search | S13, S14 |
| Wheel in all scroll frames | assertWheel in S00, S02, S04, S05, S07, S10, S11, S13, matrix S16 |
| Thai text | S04.1, S07, S13.2 (+ review list) |
| Dialogs and popups position correctly | `dialogAfter` bbox in every dialog, S08 frame, S16 |
| Persistence and Reset demo | S12 (in-guest now, reload after P5) |

## 6. Calibration checklist (first real run)

| ID | What to confirm | Fallback |
|---|---|---|
| CAL-1 | origin (64,55) on SignIn and on dialogs | `calibrateOrigin` result in `out/p4-results.json` |
| CAL-2 | one `mouse.wheel()` call = one 60 px notch (measure with the Matching tab band) | change `NOTCH_PX`, or batch more calls |
| CAL-3 | canvas `getContext('2d')` is non-null on the v86 screen | `page.screenshot` clip + decoding in Node |
| CAL-4 | Return reaches a Tk messagebox when the pointer hovers over it | click the dialog's bottom-centre button found by screen diff |
| CAL-5 | Escape = No in askquestion | Tab then Return |
| CAL-6/7 | keyboard focus order of the quiz (back, radios, Submit) | click radios by colour (46,48,51) while wheeling ~620 px per question |
| CAL-8 | Thai shaping in quiz text | visual only |
| CAL-9/10 | tab band first appears after N notches; closing the filter panel | toggle via hashtag button at scroll top |
| CAL-11 | emoji U+2764 U+FE0F renders (no tofu) | accept and note |
| CAL-12 | band left x (assumed app x ~40) and a column inside the band without labels | measure with a horizontal colour run |
| CAL-13 | popup close button position | screenshot |
| CAL-14 | combobox popdown geometry | keyboard Down/Return |
| CAL-15/16 | Post box/button location with a given bio and tag count | colour location |
| CAL-17 | Ctrl+/ select-all in Text; counter reads 296/300 | BackSpace loop |
| CAL-18 | Save button vs Cancel offset in EditPage | locate both purple/gray buttons |
| CAL-19/20 | 5th-tag warning; right-padding delete of tags | screenshot |
| CAL-21 | MyAccount/Deactivate scrollability | record only |
| CAL-22..26 | Return in ChangePassword confirm field; admin queue rows; reject; temp-ban login; dialog centring | see runner comments |

## 7. Risks and known app quirks

- Dynamic layouts (section 1.1) are the main risk: first tab position, filter bottom row, profile post area, EditPage tag rows, Admin search popup.
- Tab labels and the opened profile can disagree when a filter returns more than 12 matches (`udnameLst` is not in `uuidLst` order); always assert on the log `uid select review N`.
- Effective post limit is 299, not 300 (trailing newline). Display-name limit is 24 at sign-up but 32 in EditPage. Bio limit 100 only on save.
- A whitespace-only bio crashes `save_change` (`len(None)`); avoid.
- Placeholders are real text: they are submitted if a field is never clicked (it is what makes V1 deterministic).
- Random matching needs at least 12 eligible users (`random.sample(provideLst, 12)`); the seed has ~65, but an admin-heavy or heavily deactivated DB would crash it.
- `print(self.password.get())` in Deactivate writes the plaintext password into `/root/app.log` (test-only data, but keep logs out of any public artifact).
- Auto-login after restart shows a blocking "Welcome back" dialog before `mainloop`, which delays `BUFRIENDS-READY`; use the app.log screen oracle.
- Every `typeInto` is slow (70 ms per key by default under a software-emulated VM); the 299/300/301-character typing cases dominate the run time. Lower with `E2E_TYPE_DELAY` only after checking for dropped keys.
- Admin fixture inserts and promotion change guest-side data only; if P5 persists the guest disk, run the fixture scenarios on a throwaway profile.
