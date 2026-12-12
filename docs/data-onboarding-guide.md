# Internal Onboarding Guide: Working With Our Data

Audience: new WorldDigital.ai team members. Internal use only.

## 1. Where our data lives

| Source | What it holds | Access |
|---|---|---|
| Google Drive (Sheets) | Keyword lists, SEO audits, budgets | Google Workspace account |
| `contacts.xlsx` (this repo) | Contact template: Name, Email, Location | Repo access |

Current Google Sheets in the shared Drive:

- **world digital Ahmad Keywords - Blogs**: blog keyword research
- **worlddigital Pages With Issues**: site pages flagged by the SEO audit
- **Project Budget: worlddigital.ai**: project budget
- **Untitled spreadsheet**: scratch sheet; rename or delete when unused

## 2. Connect to a Google Sheet in Drive

1. Sign in with your WorldDigital.ai Google account and confirm you can open the sheet in Drive.
2. In Claude, make sure the **Google Drive** connector is enabled (Settings > Connectors).
3. Ask Claude to list sheets ("show the Google Sheets in my Drive"), then name the one you want.
4. Claude can read the contents. Edits made through the connector may be refused for files it did not create. If so, edit directly in Drive.

## 3. The contacts sheet

File: `contacts.xlsx`, tab **Contacts**.

| Column | Content | Rules |
|---|---|---|
| Name | Full name | One person per row |
| Email | Work or primary email | Lowercase, no spaces, one per row |
| Location | City, State/Region, Country | Same format on every row |

Conventions:

- Keep the header row (row 1) unchanged; it is frozen.
- No duplicate emails. Check before adding.
- Do not merge cells or add blank rows between records.

## 4. Data handling rules

- Contact data is customer data. Share it only with people who need it.
- Never paste contact lists into external tools or public channels.
- Do not commit real contact data to the repo without approval. Keep real data in Drive; the repo holds the empty template only.
- Use the Drive sharing settings to grant access; never email the file as an attachment.

## 5. Checklist for your first week

- [ ] Google Workspace account working
- [ ] Opened each Drive sheet listed above
- [ ] Connected Google Drive in Claude and listed the sheets
- [ ] Read this guide and the contacts conventions
- [ ] Added one test row to a copy of `contacts.xlsx`, then deleted it

## 6. Questions

Ask Ahmad (ahmad.awwad@worlddigital.ai).
