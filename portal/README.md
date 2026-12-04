# Student Orientation Portal

A no-login web portal for student orientation, built for **Cloudflare Pages** (static site + Pages Functions + D1 database).

**Students** open the site, enter their details, choose their course, then complete:
1. **Pre-Training Review (PTR)**: a placeholder form for now. Swap in your PTR link or questions under Staff > Settings > PTR form.
2. **LLND assessment**: one form per course, built from your 10 LLND Student Guides, with the same pages as your Zoho form (Instruction, Questions, Digital Literacy, Oral Communication, Student Declaration with signature).
3. **Attendance & assessment extension declaration**: attendance is mandatory, and each assessment extension costs $350 per unit. The student signs it.
4. **Two orientation videos**: placeholders until you add the links in Settings.

**Staff** (`/staff.html`) can:
- **Download completed LLNDs as PDF or Word.** The download is the original LLND document with the student's answers, signature and assessor marking filled in, so the layout matches the original.
- Mark the LLND online. The question outcomes (Yes/No), ACSF levels, support plan and assessor declaration are written into the same document.
- Send every submission to the Indian team automatically through **Outlook email** (PDF and Word attached, plus any uploaded files) and/or a **Teams** card with download links.
- **LMS handover**: when a student submits the PTR, a "Type in Teams" button opens the *LMS handover* chat with the message already typed but **not sent** (see the note below).
- Keep student records: details, enrolment dates, linked **timetable** (downloadable as PDF or a calendar file), **payment plans** built from the student's request, and **compulsory/key dates**.
- Download **CSV reports** (students, submitted forms and LLND levels, PTR answers, payment instalments, key dates). There are no logins, so anyone with the link can do this.

---

## 1. Deploy to Cloudflare (about 10 minutes)

You need a free Cloudflare account and Node.js 18+.

```bash
npm install
npx wrangler login

# create the database and copy the printed database_id into wrangler.toml
npx wrangler d1 create orientation-portal

# create the tables
npm run db:init

# deploy (the first run creates the Pages project)
npm run deploy
```

Then, in the Cloudflare dashboard, go to **Workers & Pages > orientation-portal > Settings > Bindings** and check that the D1 binding is `DB` pointing at `orientation-portal`. `wrangler.toml` normally sets this for you.

**Deploy from GitHub instead (optional):** push this folder to a repo. In Cloudflare, go to Workers & Pages > Create > Pages > Connect to Git. Leave the build command empty and set the build output directory to `public`. Add the D1 binding `DB` under Settings > Bindings, and run `npm run db:init` once.

**Custom domain:** Pages project > Custom domains (for example `orientation.yourcollege.edu.au`). Then set `PORTAL_URL` to that address (see section 2) so links in emails and Teams use it.

**Run it locally:** `npm run db:init:local && npm run dev`, then open http://localhost:8788.

---

## 2. Connect Outlook, Teams and SharePoint

All settings are **environment variables**. Add them under Pages project > **Settings > Variables and Secrets** (choose *Encrypt* for secrets), then redeploy. Staff > Settings > Integration status shows what is connected.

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
- **PTR form**: paste your PTR link (Zoho or Microsoft Forms), or edit the questions of the built-in form. If you send the PTR document, it can be turned into these fields.
- **Videos & audio**: the two orientation video links (YouTube, Vimeo, Google Drive or .mp4 play inside the portal; SharePoint/Stream links open in a new tab), and the LLND listening audio.
- **Courses**: add or rename courses. ICT60220 is listed with no LLND form yet.
- **Notifications**: the Indian team's email addresses, and which forms are sent.

## 5. Updating or adding an LLND document
The LLND forms and the Word templates are generated from the original `.docx` files:
```bash
pip install python-docx
python3 tools/build_llnd.py path/to/folder-with-LLND-docx public/llnd
```
The file name must start with the course code and include "level N", for example `ICT60220_LLND_AQF_level_6_Student_Guide.docx`. This rebuilds `public/llnd/forms.json` and `public/llnd/templates/*.docx`. Redeploy afterwards and add the course in Settings. To change the attendance declaration wording, edit `public/declaration/declaration.json` and run `python3 tools/build_declaration.py`.

## 6. Good to know
- **No logins** (as requested): anyone who has the portal address can open the staff pages and student data. To restrict staff pages to people in your organisation later without changing any code, add **Cloudflare Zero Trust > Access** for the paths `/staff.html` and `/api/staff/*` with your Microsoft 365 email domain. The free plan covers up to 50 users. Leave `/` and `/api/public/*` open for students.
- Uploaded files (digital literacy tasks) can be up to 1.8 MB each. Large photos are shrunk automatically.
- Student progress is saved in the browser, so a student can close the page and continue on the same device.
- If you have many students at once and see "exceeded CPU" errors, switch the project to the Workers Paid plan ($5/month).

## Project layout
```
public/                  static site (served as-is, no build step)
  index.html             student orientation
  staff.html             staff dashboard
  assets/                CSS + JS
  llnd/forms.json        LLND questions (generated)
  llnd/templates/*.docx  original LLND documents with answer placeholders (generated)
  declaration/           attendance & extension declaration text + Word template
functions/api/[[path]].js   API (D1 storage, document filling, PDF, email, Teams)
functions/_lib/          docx filler, Microsoft Graph, Teams/Flow, default settings
schema.sql               database tables
tools/                   scripts that build the LLND forms and templates from .docx files
```
