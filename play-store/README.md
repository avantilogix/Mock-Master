# Google Play store assets

Everything needed for the **Set up your store listing** task, ready to upload.

| Play Console field | File |
|---|---|
| App icon (512 × 512) | [app-icon-512x512.png](./app-icon-512x512.png) |
| Feature graphic (1024 × 500) | [feature-graphic-1024x500.png](./feature-graphic-1024x500.png) |
| Phone screenshots (1080 × 1920, 9:16) | [screenshots/](./screenshots) — upload in numeric order |

## Store listing text

**App name** (30 max): `Mission Selection`

**Short description** (80 max):
`Mock tests, e-books and study material for competitive exam preparation.`

**Full description** (4000 max):

```
Mission Selection is your exam-preparation companion. Practise with timed mock tests, read e-books and study material, track your progress, and discuss with other learners.

• Course-based mock tests with detailed results and progress reports
• E-books and PDF study material in an in-app reader
• Current Affairs PDFs and videos
• Save content to Downloads for quick access
• Course discussion groups and reviews
• Secure sign-in with mobile OTP
• Support from the Mission Selection team

An internet connection is required to sign in and access learning content.
```

**Category:** Education · **Email:** missionselection@gmail.com · **Phone:** +91 8347575241

## Screenshot order

1. `01-home.png` – Home
2. `02-all-courses.png` – All Courses
3. `03-mock-test.png` – Mock test
4. `04-progress-reports.png` – Progress reports
5. `05-ebook-reader.png` – E-book reader
6. `06-downloads.png` – Downloads

The screenshots use sample data only (a demo learner and generated sample PDFs); nothing comes from real accounts.

## Regenerating

The scripts run against a throwaway local server, never production data or real payments.

```powershell
$env:DATA_DIR = '.\data\play-store-shots'
node --env-file-if-exists=.env server/seed.js

$env:HOST = '127.0.0.1'; $env:PORT = '3012'
$env:UPI_ID = 'missionselection@upi'; $env:UPI_PAYEE_NAME = 'Mission Selection'
$env:PLAYWRIGHT_TEST_MODE = '1'
# A space (not empty) is required: PowerShell drops empty variables and .env would refill the Razorpay keys.
$env:RAZORPAY_KEY_ID = ' '; $env:RAZORPAY_KEY_SECRET = ' '
node --env-file-if-exists=.env server/index.js --dummy-login   # leave running
```

In another terminal:

```powershell
node play-store/capture-screenshots.mjs      # seeds demo data, writes screenshots/
node play-store/make-feature-graphic.mjs     # builds the feature graphic from the screenshots
```
