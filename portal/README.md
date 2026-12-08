# Student Orientation Portal

The Stanford Institute of Technology student orientation portal, built for **Cloudflare Workers** (static assets + API + D1 database). Students need no login. Staff sign in.

**Students** open the site, enter their details, choose their course, then complete:
1. **Pre-Training Review (PTR)**: the institute's Pre-Training Review Form (sections 1 to 4 and the student declaration with signature), page by page. Staff complete the office use sections (5, 7, 8 and evaluator details).
2. **LLND assessment**: one form per course, built from your 10 LLND Student Guides, with the same pages as your Zoho form (Instruction, Questions, Digital Literacy, Oral Communication, Student Declaration with signature).
3. **Attendance & assessment extension declaration**: attendance is mandatory, and each assessment extension costs $350 per unit. The student signs it, and staff download it as an official document on the institute letterhead.
4. **Two orientation videos**: placeholders until you add the links in Settings.

Students can go back to any earlier page (Back buttons, or click a finished step at the top). Re-submitting a form replaces the earlier copy. Every date is typed in by the student; nothing is filled in automatically.

**Staff** (`/staff.html`) can:
- **Download the PTR, LLND and declaration as PDF or Word.** The PDF is the original document page for page (banners, headings, tables, text boxes, logo and footer) with the answers, ticks, signature and marking written into the boxes. It is built in the browser, so it works without any extra setup.
- Mark the LLND online. The question outcomes (Yes/No), ACSF levels, support plan and assessor declaration are written into the same document.
- Send every submission to the Indian team automatically through **Outlook email** (PDF and Word attached, plus any uploaded files) and/or a **Teams** card with download links.
- **LMS handover**: when a student submits the PTR, a "Type in Teams" button opens the *LMS handover* chat with the message already typed but **not sent** (see the note below).
- Keep student records: details, enrolment dates, linked **timetable** (downloadable as PDF or a calendar file), **payment plans** built from the student's request, and **compulsory/key dates**.
- Staff can sign in with their **email or name** on any computer.
- Download **CSV reports** (students, submitted forms and LLND levels, PTR answers, payment instalments, key dates).

### Student access codes (separate student and staff portals)
- **Student portal**: the main address (`/`). Students can only open it with an **access code**.
- **Staff portal**: `/staff` (staff login).
- Staff add the student (Students > Add student). The portal creates an 8-character code such as `H788-HNHR`, valid for 30 days. On the student's page you can copy the code, or copy a ready-made message for email or SMS. You can also make a new code (the old one stops working) or revoke it.
- The student enters the code and sees their orientation home page with modules in order: **Your details > PTR > LLND > Declaration > Orientation videos**. Each module unlocks when the one before it is finished. Each module ends with a completion screen, the progress bar and a **Continue** button.
- Everything the student submits appears in the staff portal straight away (the dashboard and student list refresh every 30 seconds).
- Because the code is checked on the server, a student can continue on any device. After 15 wrong codes from one network, there is a 15 minute wait.

### Audio and video in the portal
- Staff portal > **Audio & video**: upload MP4 videos and MP3 audio. They are stored in the portal and play inside it, with no links or new tabs.
- Settings > **Videos & audio**: choose the uploaded videos for orientation, and the listening audio for the LLND.
- Orientation videos work like an LMS. Students can pause and go back, but **can't skip ahead, fast-forward or change the speed**. Their place is saved, and the Finish button unlocks only after every video is watched to the end. YouTube links are locked the same way. Other links can't be locked.
- Storage: files are kept in the D1 database (up to 300 MB per file, about 500 MB in total on the free plan). For bigger or more videos, turn on **Cloudflare R2** (free up to 10 GB): Cloudflare dashboard > R2 > enable it, then uncomment the `[[r2_buckets]]` lines in `wrangler.toml` and push. New uploads then go to R2 (up to 4 GB each).

### Staff logins
- The first person to open `/staff.html` after deploying creates the **master admin** account. Do this straight away.
- **Master admin**: everything, plus Settings, **Users & logins** (add staff, reset passwords, disable or delete logins) and **API keys**, and deleting students or timetables.
- **Staff**: students, forms, marking, timetables, payment plans, key dates and reports. Staff can change their own password in Settings > My password.
- Passwords are stored as PBKDF2 hashes. Sessions last 7 days and use a secure, HttpOnly cookie.
- Forgotten master password: if no other master admin can reset it, delete the row in the D1 `users` table (Cloudflare dashboard > D1 > orientation-portal > Console: `DELETE FROM users;`) and open `/staff.html` to create a new master admin.

### API keys in the portal
Settings > **API keys** (master admin) stores the Microsoft 365, Teams, Power Automate and **AI tool keys (Anthropic Claude, OpenAI, Gemini)**, plus any other API key you add by name. Keys are never shown again in full. If the same name is also set as a Cloudflare variable, the Cloudflare value is used.

---

## 1. Deploy to Cloudflare (about 10 minutes)

The portal is a **Cloudflare Worker with static assets** and a **D1 database**. The database is created automatically on the first deploy, and its tables are created on the first visit. No KV or R2 is needed.

### Option A: from GitHub, in the Cloudflare dashboard (no software to install)
1. Put the contents of the `portal` folder in a GitHub repo (`wrangler.toml` should be at the top level of the repo).
2. In Cloudflare, go to **Workers & Pages > Create > Import a repository** and pick the repo.
3. Build settings:
   - **Root directory**: leave empty if `wrangler.toml` is at the top of the repo. If the repo has a `portal` folder at the top, enter `portal`.
   - **Build command**: leave empty
   - **Deploy command**: `npx wrangler deploy`
4. Deploy. Your link is shown on the Worker's page, for example `https://sit-orientation.<your-subdomain>.workers.dev`. Students use that link, and staff add `/staff.html`.

Every push to the repo redeploys automatically.

### Option B: from your computer
Install Node.js LTS (https://nodejs.org). Open a terminal in the `portal` folder and run:
```bash
npm install
npm run go-live
```
Log in to Cloudflare in the browser window that opens. The script deploys the portal and prints the live link.

**Custom domain:** Worker > Settings > Domains & Routes > Add > Custom domain (for example `orientation.yourcollege.edu.au`). Then set `PORTAL_URL` to that address so links in emails and Teams use it.

**Run it locally:** `npm run dev`, then open http://localhost:8787.

---

## 2. Connect Outlook, Teams and SharePoint

Enter these in **Staff > Settings > API keys** (easiest), or as variables under the Worker's **Settings > Variables and Secrets** (choose *Encrypt* for secrets). Staff > Settings > Integration status shows what is connected.

| Variable | What it does |
|---|---|
| `GRAPH_TENANT_ID` | Your Microsoft 365 tenant (Directory) ID |
| `GRAPH_CLIENT_ID` | App registration (client) ID |
| `GRAPH_CLIENT_SECRET` | App client secret (**encrypt**) |
| `GRAPH_MAIL_FROM` | Mailbox that sends the emails, e.g. `orientation@college.edu.au` |
| `NOTIFY_EMAILS` | Default recipients (Indian team), comma separated. Can also be set in Staff > Settings > Notifications |
| `GRAPH_DRIVE_ID` | *(optional)* SharePoint document library ID where filled documents are saved. If not set, the OneDrive of `GRAPH_MAIL_FROM` is used |
| `GRAPH_FOLDER` | *(optional)* Folder name, default `Orientation Portal` |
| `TEAMS_WEBHOOK_URL` | *(optional)* Teams Workflows webhook URL that posts a card to the team's channel or chat (**encrypt**) |
| `FLOW_WEBHOOK_URL` | *(optional)* Power Automate HTTP flow that receives every submission with the files (**encrypt**) |
| `GOTENBERG_URL` | *(optional)* Alternative PDF converter if you don't use Microsoft 365 for PDFs |
| `PORTAL_URL` | *(optional)* Public address of the portal, used in email and Teams links |

### 2a. Microsoft 365 app (Outlook email, SharePoint copy, exact PDF)
This makes the portal email the filled LLND (PDF + Word) to the Indian team from your own Outlook mailbox. It also saves an editable Word copy in SharePoint/OneDrive. **The PDF is produced by Microsoft Word itself**, so it looks exactly like the original document.

1. Go to https://entra.microsoft.com > **App registrations > New registration**. Name it "Orientation Portal" and choose single tenant. No redirect URI is needed.
2. Copy the **Application (client) ID** and **Directory (tenant) ID**.
3. **Certificates & secrets > New client secret**. Copy the *Value*.
4. **API permissions > Add > Microsoft Graph > Application permissions**: add `Mail.Send` and `Files.ReadWrite.All`. Click **Grant admin consent** (this needs a Microsoft 365 admin).
5. *(Recommended)* Limit the app to the one sending mailbox with an Exchange Online application access policy or RBAC for Applications, so it cannot send as anyone else.
6. Add the `GRAPH_*` variables above in Cloudflare and redeploy. Submit a test LLND, or press **Resend** on an existing one, and check the Outlook inbox.

Until this is set up, the **Word download always works**. The **PDF button** opens a print preview where you can choose *Save as PDF*. For an exact copy before Microsoft 365 is connected, open the Word file and save it as PDF from Word.

### 2b. Teams notification to the Indian team
1. In Teams, open the team channel (or group chat) and choose **⋯ > Workflows**.
2. Pick the template **"Send webhook alerts to a channel"** (or *"…to a chat"*) and finish the wizard.
3. Copy the webhook URL it shows and set it as `TEAMS_WEBHOOK_URL`.

Each submission then posts a card with the student's details and buttons to **Download PDF**, **Download Word**, **Edit in Word** (SharePoint copy) and **Open in portal**.

### 2c. Optional: Power Automate flow
To do something custom, such as saving to a specific SharePoint folder, uploading somewhere else, or emailing from a shared mailbox without an app registration:
1. Create a flow with the trigger **"When an HTTP request is received"**. Copy its URL into `FLOW_WEBHOOK_URL`.
2. The body is JSON: `kind`, `label`, `student {name, email, courseCode, ...}`, `links {pdf, docx, portal}`, `answers` (for the PTR) and `files: [{name, contentType, contentBase64}]`.
3. Use `base64ToBinary(item()?['contentBase64'])` for attachments or file contents.

Note: the HTTP trigger is a Power Automate *premium* connector. The Teams Workflows webhook in 2b is not.

---

## 3. LMS handover message in Teams (typed, not sent)

Microsoft Teams has **no way for any app to place a draft in a chat**. Through the Graph API, a message can only be sent, never left unsent. So the portal uses a **Teams deep link**: staff click **Type in Teams** (on the Dashboard, or the student's Overview). Teams opens the *LMS handover* group chat with the message already typed in the compose box. Staff check it and press Send. The message is also copied to the clipboard, in case Teams doesn't fill the box (the new Teams client sometimes ignores pre-typed text). If that happens, just paste.

Set it up in **Staff > Settings > LMS handover**:
- **Group members' emails**: Teams opens the existing group chat with exactly these people (list everyone in the group except yourself).
- or **Chat link**: right-click the chat in Teams > Copy link. This opens the chat, and staff paste the copied message.
- **Message template**: for example `Hi team, {name} (Student ID: {studentNumber}) has completed orientation and the PTR for {course}. Please proceed with the LMS handover.`

Use **Test** on that page to try it. Staff tick "Mark as typed" so the student leaves the to-do list.

---

## 4. Everyday setup (no code)
Everything below is in **Staff > Settings**:
- **PTR form**: the built-in Pre-Training Review Form is used by default. You can switch to an external link (Zoho or Microsoft Forms) instead.
- **Videos & audio**: the two orientation video links (YouTube, Vimeo, Google Drive or .mp4 play inside the portal; SharePoint/Stream links open in a new tab), and the LLND listening audio.
- **Courses**: add or rename courses. ICT60220 is listed with no LLND form yet.
- **Notifications**: the Indian team's email addresses, and which forms are sent.

## 5. Updating or adding an LLND document
The LLND forms and the Word templates are generated from the original `.docx` files:
```bash
pip install python-docx
python3 tools/build_llnd.py path/to/folder-with-LLND-docx public/llnd
```
The file name must start with the course code and include "level N", for example `ICT60220_LLND_AQF_level_6_Student_Guide.docx`. This rebuilds `public/llnd/forms.json` and `public/llnd/templates/*.docx`. Then rebuild the PDF templates (needs LibreOffice, pdfplumber and the Carlito font):
```bash
python3 tools/build_pdf_templates.py public/llnd/templates public/llnd/pdf public/llnd/forms.json
```
Redeploy afterwards and add the course in Settings.

- **Declaration wording or version**: edit `public/declaration/declaration.json`, then run `python3 tools/build_declaration.py` and `python3 tools/build_pdf_templates.py public/declaration public/declaration`.
- **New PTR version**: `python3 tools/build_ptr.py "completed PTR.docx" public/ptr/template.docx`, then `python3 tools/build_pdf_templates.py public/ptr public/ptr`. All values in the completed form are removed; the header and footer are kept.

## 6. Good to know
- The student pages need no login. Staff pages and all student data need a staff login.
- Uploaded files (digital literacy tasks) can be up to 1.8 MB each. Large photos are shrunk automatically.
- Student progress is saved in the browser, so a student can close the page and continue on the same device.
- If you have many students at once and see "exceeded CPU" errors, switch to the Workers Paid plan ($5/month).

## Project layout
```
public/                  static site (served as-is, no build step)
  index.html             student orientation
  staff.html             staff dashboard
  assets/                CSS + JS
  llnd/forms.json        LLND questions (generated)
  llnd/templates/*.docx  original LLND documents with answer placeholders (generated)
  llnd/pdf/              each LLND rendered page for page + where every answer box sits
  ptr/                   PTR form (form.json), Word template and PDF template
  declaration/           declaration text, letterhead Word template and PDF template
  assets/pdf-fill.js     writes answers onto the PDF templates (in the browser)
  assets/img/            institute logo, emblem and letterhead
src/worker.js            Worker entry: serves public/ and routes /api/* to the API
functions/api/[[path]].js   API (D1 storage, document filling, PDF, email, Teams)
functions/_lib/          docx filler, logins + API keys, Microsoft Graph, Teams/Flow, default settings
schema.sql               database tables
tools/                   scripts that build the LLND forms and templates from .docx files
```
