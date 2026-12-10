# Mission Selection

Mission Selection is a B2C preparation app for mock tests and e-books. The responsive web app also runs on Android as an installed web app. One Node.js service serves both the UI and API; SQLite stores accounts, payment requests, and course content on a persistent disk. Firebase Authentication manages username/password credentials. Email OTP is sent through Mailtrap SMTP for sign-up and password recovery. Completed sign-ins persist on the device until sign-out or session invalidation.

## Run locally

Install Node.js 22 (22.13 or newer), `unzip`, and a sans-serif font such as DejaVu Sans. Install `zip` to run the DOCX fixture test. PDF page counting and secure page rendering use bundled Node libraries and do not require Poppler. The optional Poppler `pdftotext` command is still used for importing questions from PDFs.

```sh
npm ci
cp .env.example .env
npm start
```

Open `http://127.0.0.1:3000`. Sign-in and app access require the Firebase configuration below. `npm test` runs the Node integration tests; document tests skip when their OS tools are unavailable.

Email OTP delivery uses Mailtrap SMTP. Set `SMTP_HOST`, `SMTP_PORT`, `SMTP_USERNAME`, `SMTP_PASSWORD`, `EMAIL_FROM_ADDRESS`, and `EMAIL_FROM_NAME` in `.env` before starting the server. The dummy server uses OTP `123456` and does not send email.

Local browser workflows use `npm run test:e2e`; to focus on the admin course Add/Edit flow, use `npm run test:e2e:admin-course`. Playwright runs the dummy app on `127.0.0.1:3011` with data under `data/playwright-admin-audit-tests`, separate from the local app on port 3010. The test runner reuses one browser worker and creates isolated contexts per test. For repeated focused runs, start the isolated server once in a PowerShell terminal and opt into reusing it in another:

The app requires an internet connection to sign in and access learning content. When the connection is unavailable, it shows a retry notice and checks for recovery automatically. A service worker caches only the offline screen, not course content or credentials; it must be installed during an earlier online visit for a browser to show that screen on an offline launch. The generated Android wrapper also includes the offline screen for a failed initial page load; existing installed wrappers need an updated build to receive that native change.

```powershell
$env:DATA_DIR = '.\data\playwright-admin-audit-tests'
$env:HOST = '127.0.0.1'
$env:PORT = '3011'
npm run seed
npm run start:dummy
```

```powershell
$env:PLAYWRIGHT_REUSE_SERVER = '1'
npm run test:e2e:admin-course
```

Run `npm run seed` to add or refresh three sample preparation missions, each with a practice test and protected starter e-book. The seed is idempotent and does not create users, purchases, fake reviews, or admin permissions.

The Phase 2 and Phase 3 student experience includes persisted test reports, notifications, current affairs, PYQs, syllabus resources, a student timetable, referral codes, protected page downloads. Admins can publish timetable entries and learning resources, configure social links, and disable or reactivate student accounts from the Admin workspace.

**Free Study Material** and **Free Test Series** are separate Home shortcuts for signed-in students. Admins publish PDFs up to 12 MB, replace or delete them, and choose whether the original PDF can be downloaded. When downloads are off the API serves only watermarked page images; screenshots and saving those images cannot be prevented. Free tests use the same manual and file-import publisher, settings, exam room and progress reports as other tests, without a purchase. Admins can edit, publish, unpublish or delete free tests; unpublishing blocks student access to their test APIs.

Home shows an independent, swipeable banner carousel with four supplied education-themed images, each exactly **1600 × 900 px (16:9)**. Complete images fit mobile and desktop without stretching, cropping, or overlaid navigation dots. Course covers no longer populate this carousel; courses and their cover images are unchanged. For signed-in learners, recently viewed unpurchased courses appear in a separate carousel above it while they remain available. Learners can dismiss that section; it reappears after viewing another available, unpurchased course. These choices are stored separately for each account on the current device and are cleared with the browser's site data.

In **Admin → Home Banners**, preview every current banner, select **Upload Banner** to add a JPEG, PNG, or WebP up to 6 MB, or use a banner's individual **Remove** button. New uploads appear first, with existing banners retaining their order. Uploads must be exactly **1600 × 900 pixels**, including EXIF orientation; incorrectly sized images are rejected rather than cropped. The filename becomes the preview title. Images are encoded as WebP without resizing. Gallery membership persists in settings and uploaded image bytes use the existing public image storage. Removing a banner never deletes a course or shared image bytes. Removing all banners hides the carousel and stays empty across restarts and deployments; the four initial banners are supplied only before the gallery is first configured. Home refreshes the gallery when opened or when the tab becomes active again.

Admin item editors show only the selected editing form, hiding lists, folder browsers, and list actions until editing ends. This applies to published content, coupons, free study materials, e-books and their demos, and course/free-material folders. Save returns to the refreshed list after the existing update completes; Cancel or the page's Back control returns without saving. Failed updates keep the editor and draft visible. Editing does not change validation, upload limits, permissions, or API payloads.

The header bell opens notifications. During an active test, submission, in-app navigation and browser Back use an in-app confirmation with answered, unanswered and review counts, not a browser popup showing the site URL. Keep working or Escape closes it without submitting. Browser refresh/close can still show the browser's own unsaved-work warning. The first detected tab or app switch shows a warning; the second submits the current answers automatically. If that submission fails, answers stay locked and the student can retry. Browser visibility and network delivery depend on the browser and operating system; this is not tamper-proof proctoring and cannot guarantee submission after a process is killed or while offline.

The web app shows the Mission Selection logo while restoring authentication and loading the account's purchase status. Signed-in users then open **Home** directly on a normal launch, without intermediate sign-in or redirect screens. Signed-out users see the actual sign-in form after authentication initialization finishes. Authentication failures expose retry controls instead of leaving the logo indefinitely. This applies to both students and admins. Admins open their workspace through the **Admin** navigation tab instead of being redirected there automatically. Explicit page links and page reloads retain the requested destination. The main navigation opens All Courses directly without a promotional banner. On mobile, the header shows the current page title and a back button; back opens the parent page or the previous level in nested admin sections and learning archives. Current Affairs offers separate PDF and video actions when both are available. Video previews open the full player on tap, and the rotate icon opens landscape fullscreen. Long tile summaries can be expanded in place. Downloads is available in the main navigation, with separate PDF and video searches, while Progress Reports and purchase receipts are under Profile → My Learning.

Startup has no fixed logo timer. Home-critical scripts are preloaded and share common dependencies; Admin, exams, readers and other non-Home screens load only when opened. The mobile browser regression enforces a 1,500 ms Home-paint budget with a restored dummy session, 100 ms network latency, 10 Mbps download and 4x CPU slowdown. This is a controlled performance target, not a guarantee under slow internet, Firebase cold starts or token refreshes; authentication and purchase verification are never skipped to meet the deadline.

E-books can have an optional, separate **Demo PDF**. Publish the paid e-book first, then open **Admin → E-Books → Add a Demo PDF** on its listed entry. Upload or replace a PDF up to 12 MB, preview it, or remove it without changing the paid book or its purchases. The **Demo** button appears beside the purchase/open action only when a demo is available. After signing in, anyone can view demo pages inside the app; the server sends watermarked page images, not the source PDF, and the demo viewer has no download button. E-books and learning-resource PDFs use a continuous, scrollable reader that loads protected pages as needed. As with other web readers, screenshots or saving rendered images cannot be completely prevented.

Full paid e-book uploads and replacements, and course study-book PDF uploads and replacements, accept PDFs up to 25 MB (25 × 1024 × 1024 bytes); e-books keep the existing 500-page limit. Demo PDFs and other PDF uploads retain their 12 MB limit.

Approved e-book downloads export every page as a watermarked PDF, not the source PDF. Document processing allows four active jobs per server instance; additional reader/download jobs wait up to 20 seconds for a free slot instead of failing immediately when the reader is loading pages.
Each exported page is embedded immediately so its decoded pixels can be released before rendering the next page, avoiding memory growth proportional to the book's page count.
If a replaced e-book has a different page count, Download refreshes the account's old saved copy using the latest published page count, after checking access. Removing the old copy manually is not required.
Full-book exports release their processing slot between pages so readers and page saves can keep progressing. Concurrent requests share a source-file load and reuse one account/version-specific export; every request still checks ownership before consulting the bounded in-memory cache. Progress counts pages only after they are stored, then shows a separate device-file preparation stage. The deployed config supplies a direct Firebase function base for e-book file exports to avoid Hosting's 60-second timeout; only the project's two Hosting origins are allowed by CORS, and local development retains same-origin requests.

The shared PDF reader keeps loaded pages while the reader remains open, so scrolling back does not download them again or replace them with loading placeholders. New pages still load on demand, and page URLs are released when leaving the reader.

In **Admin → Publish Learning Resources → Current Affairs**, enter a resource title, choose a PDF (up to 12 MB), a video (MP4/WebM/MOV, up to 300 MB), or both, and set the publication date. Summary and Content are not required for new Current Affairs uploads; other resource sections keep their text forms. Students sign in to view protected PDF pages and videos inside the app, grouped by publication year and month. **Allow PDF and video downloads** is off by default and can be changed with the title/date under **Manage Published Content → Learning Resources → Edit**. Enabled items can be saved inside the app; PDF pages remain watermarked. To replace attachments, delete the resource and publish its replacement. Older text updates remain readable.

Admins no longer configure payment details; all payments go through Razorpay (see Payments below). Legacy manual orders that already exist can still be approved or rejected by an admin before course access unlocks. In the learner-facing course overview, **Content** and **Test** stay locked without an approved purchase, including for admin accounts. Administrative content management remains available separately through the Admin workspace.

In **Admin → Upload a Study Book or Video**, select a course, subject and chapter (or add new names). Upload a PDF or an MP4, WebM or MOV video up to 300 MB. The form keeps the selected chapter after publishing so you can add both file types there. In **Admin → Courses → Open Course Content**, administrators can open a course and view its published materials directly. The workspace supports nested folders for course content and mock tests; create, rename, and move folders, and move books, chapter videos, or tests between folders. Students see the same folder structure in the course content and test views. Students can browse materials by subject and chapter and save eligible items to Downloads. When course downloads are enabled, PDF and video files are also sent to the phone/browser file picker so users can keep, share, or print them outside the app. **Manage Published Content** provides edit and delete controls. Removing a course hides it and ends student access while retaining its content and payment records. Deleting a test permanently removes its attempts, results and active sessions. An e-book with purchase records is hidden rather than permanently deleted; its purchase records are retained.

Every in-app Download action saves only to **Downloads → Saved on this device**, not to the browser's Downloads folder or an external application. This includes course PDFs/videos, approved e-books, eligible Current Affairs, permitted free PDFs, question papers, results, purchase receipts and admin PDF exports. The completion message tells users where to find the file and to use the eye icon. Repeated saves reuse one account-scoped entry after access and stored-file checks. A replaced free PDF supersedes its old saved version on the next save; revoked permissions prevent saving or opening it.

Course pages are unmarked only when course downloads are enabled; other protected pages retain their watermark. Saved data is per account and device; clearing site data or running out of storage can remove or prevent saves, and large videos may exceed device storage or memory. Saved items require an online access check and are not available offline. The browser's storage and native screenshot protections are not DRM and cannot prevent a determined user from copying content or recall previously exported files. The copyright policy is in Profile → Copyright Policy; have legal counsel review it.

Download actions keep a protected in-app copy and also open the phone/browser file picker for the original PDF, including student and admin result reports. The eye action for saved results, question papers, receipts and admin exports opens the existing in-app page reader, not a browser PDF iframe or external viewer. Preview pages are rendered by the authenticated PDF API (`preview=info` for the page count, `preview=page&page=1` for a page image), with the original ownership, admin, course access and question-paper permission checks. The Android wrapper streams files into a temporary cache file and writes them to the location selected with Android's Storage Access Framework; no broad storage permission is needed.

Admin **Student Results** PDF exports use the shared branded A4 report with summary cards, multilingual student names, alternating table rows, repeated column headings and page numbering. The existing first-attempt ranking and live-test cutoff are unchanged. Re-exporting replaces older saved report layouts in the same Downloads entry.

Cloud Current Affairs video saving requires `firebase-media-cors.json` to be applied to the Storage bucket (including `GET` for the hosting origin); deploying Hosting or Functions alone does not apply bucket CORS. Course videos are streamed through the access-checking API. Test the bucket configuration and large videos on the target Android devices before release.

Mock-test creation offers a **Create Section-Wise Mock** mode. Import a separate PDF, DOCX, or TXT question file for each subject section, then publish a 50-, 100-, 150-, or 200-question mock (one mark per question). The app checks the combined question count before publishing. Students can switch between sections during the test and review section scores after submission.

The exam's Previous/Next controls are arrow-only buttons above the question, with accessible labels and tooltips. Answers still save when selected; review marking and submission behavior are unchanged.

Referral credits are shown as rupee credits at checkout. The credit a student earns when a friend applies their code is set in **Admin → Referral Credits** (whole rupees, 0–10,000; default ₹100; `GET/PUT/DELETE /api/admin/referral-reward`, where DELETE restores the default and 0 pauses rewards). Students see the current amount on their Referrals page, and a change applies to new referrals only. Students can apply any available balance to a course; partial use reduces the amount that must be paid through Razorpay. Fully covered requests are approved immediately. Admin rejection restores reserved credits. Syllabus has its own student destination and no longer shares the Previous Year Questions route.

### One device per account

A student account can be signed in on one device at a time. The app sends a random per-install id in `X-Device-Id`; the first device to call the API owns the account, and any other device gets `403 {"code":"device-in-use"}` with the message *Your account is already logged in on another device. Kindly sign out there and then try to log in here.* Signing out calls `POST /api/session/release` and frees the account. A device that stays silent for 30 days stops owning it, and **Admin → Students → Sign Out Device** (`DELETE /api/admin/students/:uid/device`) frees it immediately, for example after a lost phone or cleared app data. Admin accounts are exempt, and so is account deletion. Disabling an account also frees it. The local dummy sign-in does not enforce the rule unless `SINGLE_DEVICE=true`.

### Account deletion (Google Play)

Google Play requires an in-app way to delete an account and a public web URL. The public URL is `https://<host>/delete-account.html`.

- **In the app:** Profile → Delete My Account asks for the password and the word `DELETE`, then calls `DELETE /api/me` with `{"confirm":"DELETE"}`. The token must be fresh (sign-in within 5 minutes, otherwise `403 recent-login-required`), which the password re-check provides. Admin accounts cannot be deleted this way.
- **Online with OTP:** `https://<host>/#delete-account` verifies the mobile number by OTP and then deletes the account.
- **Request:** `POST /api/account-deletion-requests` with `{"phone":"98765 43210","note":"optional"}` is public, rate limited and always answers `202`, so accounts cannot be probed. Admins review it in **Admin → Deletion Requests** (`GET /api/admin/deletion-requests`, `POST …/:id/complete`, `POST …/:id/reject`) after confirming the requester owns the number.
- **What is deleted:** profile, name, email, exam choices, test attempts and saved progress, discussion messages, reviews, support requests, personal timetable, referral credits, device lock, and the Firebase sign-in (`auth.deleteUser`).
- **What is kept:** payment and order records (orders, e-book orders, Razorpay orders, coupon redemptions) are re-owned by an anonymous `deleted-…` id, so accounting, tax and refund records survive without identity. The same number can register again as a new account with no purchases.

Update the Play Console **Data safety** form and privacy policy to match (data deletion supported, with the URL above).

### Firebase username/password sign-in

1. Register a Web App in a Firebase project and enable **Email/Password** in Authentication. Add the actual web hostname to Firebase's authorized domains.
2. Set `FIREBASE_PROJECT_ID`, `FIREBASE_API_KEY`, and `FIREBASE_AUTH_DOMAIN` from the web app configuration. These are client configuration values; do not use a service account key.
3. New accounts complete email OTP verification, then create a username and password. Returning users sign in with username and password only. Configure `SMTP_HOST`, `SMTP_PORT`, `SMTP_USERNAME`, `SMTP_PASSWORD`, `EMAIL_FROM_ADDRESS`, and `EMAIL_FROM_NAME` for Mailtrap SMTP. The local dummy sign-in is for Playwright/local testing and does not send email.
4. Copy each authorized administrator's Firebase **UID** into `ADMIN_UIDS`. Administrators can publish courses, tests, and books and view support messages.

For Firebase Hosting, the API function uses `PUBLIC_PROJECT_ID`, `PUBLIC_API_KEY`, and `PUBLIC_AUTH_DOMAIN` in the ignored `firebase-functions/.env.<project-id>` file, not the root `FIREBASE_*` settings. Obtain these public client values from the registered Firebase Web App; empty values prevent the sign-in form from loading. Add authorized administrator UIDs to `ADMIN_UIDS`.

### Payments (Razorpay only)

Every purchase — courses and e-books — is paid through Razorpay. There is no manual UPI/QR proof flow, no `UPI_ID`/`UPI_PAYEE_NAME` setting and no admin payment-detail screen. Prices, coupons and credits are always calculated on the server; the browser never sets an amount.

- **Courses:** `POST /api/create-order` then `POST /api/verify-payment`. Coupons and referral credits are applied before the order is created. A purchase fully covered by credits/coupon (₹0) is completed with `POST /api/courses/:id/payment` and is approved immediately, because there is nothing to pay.
- **E-books:** `POST /api/ebooks/:id/razorpay-order` and `/api/ebooks/razorpay-verify`.
- The legacy manual endpoint (`POST /api/ebooks/:id/payment`) returns 410, and a course payment that needs money now returns 409 asking the student to pay online. Older pending manual orders still in a database can be approved or rejected in **Admin → Course Payments** and the e-book order list; no new ones can be created.
- Minimum order is ₹1. Verification checks the HMAC-SHA256 signature of `order_id|payment_id` with the secret before approving access without admin review.
- **Stuck-payment recovery:** if Razorpay captures the money but the app never reports back (for example Android kills the app during a UPI switch), `POST /api/recover-payments` confirms the order's captured payment directly with Razorpay's API and approves it. The app calls this on every sign-in, and `create-order`/`razorpay-order` run the same check first so a retry unlocks the earlier purchase instead of charging twice.

An admin account can open a course from the learner catalog using **Buy Now** without payment; this does not create an order. Refunds, chargebacks, and entitlement revocation still require an operator process; do not enable live sales without one.

**Razorpay setup.** Set `RAZORPAY_KEY_ID` and `RAZORPAY_KEY_SECRET` in `.env` (never commit them); the secret never reaches the browser, and without keys online checkout is unavailable. Under `PLAYWRIGHT_TEST_MODE=1` with `--dummy-login` the server uses a built-in fake gateway (`server/test-gateway.js`), so the browser tests need no keys. For the deployed function, set `RAZORPAY_KEY_ID` in `firebase-functions/.env` and store the secret with `firebase functions:secrets:set RAZORPAY_KEY_SECRET`. Use live keys only after refunds and webhook reconciliation are in place. In the Android app, the wrapper (`android/init-project.mjs`) bundles Razorpay's native Android SDK (`com.razorpay:checkout`) and exposes it to the website through the `MissionSelectionPayments` bridge, so UPI apps, cards and net banking use native Checkout; the order is still created and the signature still verified by the server. Normal browsers use web Checkout. Rebuild and re-sign the APK to pick up wrapper changes, then test on a real device.

Older paid records without an approval status remain locked and appear as pending for admin review; records already marked approved remain approved. Previously generated cloud video storage links remain usable until they expire. Course-linked YouTube videos are only listed for approved purchasers and admins, but YouTube controls access to the underlying video and cannot prevent sharing a public YouTube URL.

### Publish courses and import tests

Create a course with a price, then add mock tests and e-books from the admin portal. Course cards and reviews are public; test questions, reading pages, and the course discussion group are restricted to purchasers and administrators. Each course has its own discussion group. Students can save a display name, submit a course review after purchase, and send support requests. Disabled accounts are signed out and must contact support at missionselection@gmail.com or +91 8347575241 to request reactivation.

In a course's **Course Workspace**, create a folder under **Course Content** and upload a protected study PDF or a chapter video directly to it. Use **Edit Folder** to change its name or parent, or **Delete Folder** to delete it after confirmation. Deletion also permanently removes its subfolders, books, and videos. Under **Mock Tests**, create a folder and choose **Import Questions to Folder** to open the existing test publisher with that destination selected; import a PDF, DOCX, or TXT question file, review it, and publish. Existing books, videos, and mock tests can still be published through their usual admin forms and moved into folders from the workspace.

Chapter is optional for uploads inside a course folder. If left blank, the file appears directly inside its subject; named chapters still appear as folders. A student's first completed score is shown beside the test's start button. Live-test leaderboards show participants' full names. Leaderboards and ranked result exports use each student's first completed attempt within the live window; later attempts remain in Progress Reports and do not change that rank.

### Course/test visibility and course-wise analytics

Courses and tests default to **SHOW**, including pre-existing records. Creation forms and full editors expose **Course Visibility** or **Test Visibility**; listed entries also have a Show/Hide toggle. **HIDE** is different from removing a course: public discovery and new purchases are blocked, but approved purchasers retain access through My Courses and their content library. Hidden tests cannot start new attempts; active attempts can finish and completed attempts retain reports and permitted question papers. Visibility does not change schedules, live windows, questions, marking or attempt limits. Free-test publication/unpublication remains a separate control with its existing behavior.

**Admin → Course-Wise Analytics** reports actual orders for one selected course, including removed courses. Search courses, filter students by name/email/phone and purchase dates (IST), and paginate records. Only approved orders with a payment record contribute to revenue; pending, rejected and duplicate positive-payment transaction references are excluded. Total Revenue is the sum of qualifying amounts paid; average is revenue divided by successful purchases. The purchase table scrolls horizontally on narrow screens instead of breaking words into single letters.

Absent profile emails show **Not provided**. SQLite adds visibility defaults and optional email; Firebase uses the same defaults for older documents. Reporting uses the existing course/order/student records, not a second sales database, and does not change payment approvals or entitlements.

The APIs are `PATCH /api/admin/published/:type/:id/visibility`, authenticated `GET /api/my-courses`, and `GET /api/admin/courses/:id/analytics`. Visibility writes and course analytics retain the existing admin authorization.

### Free study material folders

In **Admin → Free Study Material**, use **Create Folder** to add a main folder or a subfolder. Open folders with the arrow tiles and use the folder back button to return to the parent. **Edit Folder** changes its name or parent; **Delete Folder** asks for confirmation before permanently deleting the complete subtree and its PDFs. The PDF publisher's **Folder** selector defaults to the currently open folder and also allows existing files to be moved.

Upload PDFs up to 12 MB, edit their titles, or replace their files using the existing publisher. Each PDF has its own **Allow PDF download** Yes/No switch. Students see Download only when that PDF permits it; the backend also denies the original PDF download when disabled. View-only PDFs remain readable through the existing protected, watermarked page-image reader.

The Home **Free Study Material** shortcut opens the same hierarchy with folder back buttons, navigation arrows and empty-folder messages. Navigation survives refresh, and the listing refreshes when reopened or brought back into focus. Existing unfiled PDFs remain at the root. Free folders reuse `course_folders` / `courseFolders` with an isolated `free-materials` scope, not a placeholder course or a separate folder system. Existing SQLite databases migrate without removing Course folders or PDFs; folder associations and created/updated timestamps are persistent.

In **Admin → Mock Tests → Add Mock Test → Publish a Test**, choose **Test Creation Method → Create Test Manually** to enter questions without JSON. Add/remove questions and answer options, edit their text, optionally set sections, and select each correct answer. Tests require 1–200 questions, 2–6 non-empty options per question, and one correct answer. Removing the selected correct option requires choosing a new answer; removing an earlier option preserves the selected answer. **Import File / Questions (JSON)** remains available, and switching methods preserves each unpublished draft. Both methods use the same course, mock/live schedule, duration, marking settings, publishing API, student listings, exam room, and evaluation.

The course, free-test and course-folder publishers use four UI steps: **1. Select Type → 2. Import File → 3. Review → 4. Final**. Selecting a file does not import it; click **Import** to load it and open Review. Optional subject imports stay on Import File so multiple sections can be prepared before continuing. Manual creation needs no file; add questions in Review. JSON editing remains available under **Advanced: Questions (JSON)** in Review. Final contains the course/title, visibility, live schedule, duration, marking and question-paper settings. Back navigation preserves unpublished drafts and settings. Existing validation and publishing rules are unchanged.

**Enable Question Paper Download after first completed attempt** applies to both mock and live tests, for either creation method. It is off by default and can also be changed under the existing test's **Edit** controls. Students must retain course access and complete an attempt before downloading; disabling the switch blocks subsequent paper requests. Result PDFs remain available and show the first-attempt rank.

### Course coupons

Open **Admin → Coupons** to create, edit, enable or deactivate an offer. Choose a percentage (1–100%) or fixed rupee discount, start/end times in **IST**, and a maximum number of students. Codes are case-insensitive, unique and cannot be renamed. Start time is inclusive; end time is exclusive. Expired, not-yet-started, disabled, unknown or fully redeemed codes show **Coupon Code is Expired or Inactive** to students.

At **Buy Now → course checkout**, students can apply or remove a coupon and see the course price, discount, referral credits and final amount before paying. Discounts apply before credits and never reduce the amount below zero. The final amount is what Razorpay charges. Checkout applies to one course, not a multi-item cart or e-book purchase.

Applying a code previews it without reserving availability. Payment submission revalidates the code and atomically reserves one slot per student across all courses; pending requests count toward the limit. Approval retains the redemption; rejection or access revocation releases it and refunds used referral credits. Even fully discounted requests require admin approval. Coupon edits/expiry do not change discounts already recorded on pending or approved payments. Admin payment details and course receipts show the coupon discount.

Result PDFs include each question, its options, the student's response, and the correct answer. New attempts retain the submitted question version even if the test is later edited. Older attempts without a saved question version use the current questions and show a warning. Results and question papers use branded, paginated layouts with Gujarati and English support; re-save older PDFs to replace their stored copies with the latest format.

The **Download Question Paper** buttons in a course, Test Series, and the completed-result screen all save the paper into the app's **Downloads → PDF** list and also request a browser file download. A paper is listed only after its in-app save completes; repeat downloads reuse the same saved entry. Use the eye icon to preview it. Admin permission and completed-attempt checks still apply.

Enter questions manually or import an English or Gujarati **text-based PDF**, UTF-8 text file, or `.docx` (up to 12 MB, 1–200 questions). For example:

```text
1. What is 2 + 2?
A. 3
B. 4
Answer: B

2. Which is a prime number?
A. 8
B. 11
Answer: B
```

The importer accepts `1.`, `Q1.`, or `પ્રશ્ન ૧:` question numbers, choices such as `A.` or `(A)` (including side-by-side choices), and `Answer: B`, `જવાબ: (B)`, or `સાચો જવાબ: (B)` answer lines. Number/letter answer-key tables at the end of the document are matched by source question number, not row order. Use consistent question prefixes throughout the file; `Q`/`પ્રશ્ન` prefixes distinguish questions from numbered statements or matching lists inside them.

After import, edit question text, choices, sections, and correct answers directly under **Imported Questions**, without editing JSON. Yellow **Needs review** cards identify missing/conflicting answers, malformed choices, or unreadable text; no correct answer is guessed. Resolve the warnings before publishing. PDFs with broken Unicode font mappings show `�` where text could not be recovered; compare with the original and repair that text, or import a Unicode DOCX/TXT export. Scanned PDFs need OCR first, and legacy `.doc` files need conversion. Arbitrary newspaper-style question columns are not supported.

The reader serves page images, not the original PDF. Protected pages may contain a phone-number watermark, except for courses whose downloads are enabled. Disclose this to students before offering paid content.

## Deploy and install on Android

On the Firebase site, new courses require an expiry date. Purchased course tiles show the expiry date. The selected day is included through 11:59 p.m. India time; at the next midnight, purchases and student access to course materials close, and the course disappears from learner listings but remains in the Admin section. Existing courses without a date are unchanged until an admin sets one in **Manage Published Content**. New courses and PDF study books require 1–8 distinct JPEG, PNG, or WebP covers (up to 6 MB each). Covers are resized for the web and are public; do not use private information or protected book pages as covers. Multiple covers appear in a swipeable gallery.

On Firebase Hosting, deploy the Hosting site and its pinned API function together. Chapter videos and Current Affairs files upload directly to the private Cloud Storage bucket using signed PUT URLs, rather than passing large request bodies through Hosting or Functions. Apply [firebase-media-cors.json](./firebase-media-cors.json) to the media bucket (merge with any existing CORS rules first). The function runtime service account needs `iam.serviceAccounts.signBlob` on its own identity and object read, create and delete access to the private media bucket. Firebase Storage rules should continue to deny direct client access. Only the API issues time-limited URLs after checking the relevant signed-in student, admin, or purchaser access.

Chapter video playback supports the existing 300 MiB admin upload limit. The Firebase video-ticket endpoint rechecks the account and purchase, then redirects to a private Storage read URL valid for at most 60 seconds (never past ticket expiry). Storage serves the video and byte ranges directly, bypassing Hosting/Functions response limits. A previously issued Storage URL remains usable until that short expiry; revocation blocks new redirects immediately. The player renews a failed/expired link once, preserves the playback position, and offers Retry instead of loading the entire video into a Blob. Native browser codec support is still required.

Run one service instance behind an HTTPS reverse proxy on a host with a persistent volume. Set `DATA_DIR` to a private, backed-up directory; use a SQLite-aware backup while the service is running. Install the same OS document tools as above, supply environment variables through the host's secret store, and run under a dedicated unprivileged user. Configure the proxy to accept the application's 12 MiB binary-upload limit. If a local reverse proxy is the only caller and overwrites `X-Forwarded-For`, set `TRUST_LOCAL_PROXY=true` to apply rate limits per client. Do not expose the database directory or run multiple replicas with independent disks. Review provider quotas, monitoring, privacy disclosures, and support operations before going live.

- **Android browser:** Open the deployed HTTPS origin in Chrome and use **Install app** or **Add to Home screen**. The app requires connectivity for sign-in, purchases, and course content.
- **Android video fullscreen:** The secure WebView wrapper generated by `android/init-project.mjs` supports YouTube fullscreen, switches to landscape, and restores the previous orientation on exit or Back. The video library also has a landscape fullscreen button. Orientation changes keep the player alive. Existing APK installations need a rebuilt app; a Hosting deploy cannot add native fullscreen callbacks to an installed APK.
- **Android Back:** Version 32 asks the web app to handle Back before consulting WebView history. It exits fullscreen first, preserves payment/exam safeguards, dismisses dialogs and editor drafts, and follows the current folder/page's parent control. At Home/sign-in it asks before closing. Existing installations must install the updated APK; Hosting alone cannot replace Android's Back callback.
- **Android file selection:** Version 20 of the generated secure WebView wrapper opens the system document picker for all HTML file inputs, including course files, Current Affairs, e-books, covers, and QR images. It honors accepted file types and multiple selection, handles cancellation, and reads only user-selected content URIs without requesting broad storage access. Rebuild and install the signed APK to fix existing installations; deploying the website alone cannot add this native callback.
- **Android UI:** The generated secure WebView renders the same routes and components as the hosted site. The Material-inspired tokens, responsive layouts, and component treatments are in [`public/assets/android-design.css`](./public/assets/android-design.css). Validate the same screens in Chrome at narrow widths and in the installed app; the latter also checks system bars and the soft keyboard.
- **Android APK/AAB:** Use [`android/init-project.mjs`](./android/init-project.mjs) to generate the secure WebView project from the deployed web manifest; set `MISSION_SELECTION_KEYSTORE_PATH` to the existing signing key and optionally `MISSION_SELECTION_ALIAS` (default `missionselection`). Increment `appVersion` in the generator for each release; it also updates the native web cache and user-agent versions. Build the generated release project and sign it with the same key as the installed app so upgrades preserve user data. Verify the new APK's signature, certificate, package ID, and version before removing older APKs. Keep signing keys and passwords outside the checkout. The generic Trusted Web Activity alternative is documented in `android/package.sh`, with origin association in `android/assetlinks.example.json`.
- **Google Play:** Payments use Razorpay, not Play Billing. Before distributing an APK/AAB through Google Play, review the applicable digital-goods billing policy; this project does **not** implement Play Billing or an enrolled alternative-billing flow. The public privacy policy for the Play Console is `https://<host>/privacy.html` (no sign-in needed); the account-deletion URL is `https://<host>/delete-account.html`.