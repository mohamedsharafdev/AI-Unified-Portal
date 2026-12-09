# Test the portal on your own computer

This runs the whole portal on your computer: the database, a test sign-in page, the demo users and the three demo services in English and Arabic. It is for testing only.

## What you need

- **Docker Desktop** (Windows, Mac or Linux): https://www.docker.com/products/docker-desktop/ . Install it and start it once.
- About 4 GB of free memory and 5 GB of disk.

## Start it

1. Unzip `unified-portal-local.zip` into a folder, for example `Documents\unified-portal`.
2. Open a terminal in that folder:
   - Windows: open the folder in File Explorer, click the address bar, type `powershell` and press Enter.
   - Mac: right-click the folder in Finder and choose **New Terminal at Folder**.
3. Run:
   ```
   docker compose up --build
   ```
   The first start takes 5 to 10 minutes (it downloads and builds everything). It is ready when you see the line `Portal: http://localhost:5173/?tenant=demo`. Leave this window open.

## Open the portal

1. **Once only:** open https://localhost:8443 in your browser. You will see a security warning, because the test sign-in page uses a home-made certificate. Choose **Advanced**, then **Proceed to localhost** (Chrome or Edge), or **Accept the risk** (Firefox). You can close the tab afterwards.
2. Open http://localhost:5173/?tenant=demo
3. On the sign-in page, choose a person. No password is needed.

## Who to sign in as

| Person | Role in the demo |
|---|---|
| Layla Al Mansoori | Staff member: makes requests. Her manager is Omar. |
| Omar Haddad | Line manager and IT reviewer: approves leave, access and equipment requests. |
| Sara Khalil | Finance: approves equipment above 5,000 AED. |
| Yousef Rahman | IT service desk: second approval for system access. |
| Huda Saleh, Khalid Nasser | Huda designs services in the Studio; Khalid is a staff member outside the test group. |
| Faisal Al Harbi | Head of Sales: the department head approver. |
| Mariam Al Qahtani | HR director. |
| Noura Al Shehri | Sales. In the directory (mock AD) only, until you add her from the Studio. |

**Where notifications arrive:** emails go to Mailpit at http://localhost:8025. Teams messages go to the stand-in page at https://localhost:8443/teams.

**Full end-to-end test (Arabic and English):** follow [testing/end-to-end-test.md](testing/end-to-end-test.md). It adds an employee from AD, builds a service with a department head step, and walks a request through approval and rejection while you watch the notifications.

A good first test: sign in as Layla, request a laptop costing 7,500 AED, then sign out and sign in as Omar, then Sara, to approve it. Sign in as Layla again and find it under **Completed**. Switch to Arabic with the button at the top.

## Stop, restart, start fresh

- Stop: press `Ctrl+C` in the terminal window (or run `docker compose down`).
- Start again later: `docker compose up`. Your test requests are kept.
- Start from an empty demo: `docker compose down -v`, then `docker compose up --build`.

## If something goes wrong

- **The sign-in page does not open, or the portal says it cannot sign you in:** do step 1 of "Open the portal" again (accept the certificate).
- **"port is already allocated":** another program uses port 5173 or 8443. Close it, or restart your computer, and run the command again.
- **Anything else:** copy the last 50 lines of the terminal window and send them to me.
