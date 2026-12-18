# Co-op Mart Back-Office

A retail back-office, costing, bank reconciliation, and stock control application designed to pair with a retail POS terminal. Runs both **Online (Cloud Firestore + Google Sign-In)** and **Offline / Local PC (Embedded SQLite + Local Accounts)** on `http://localhost:3000`.

## Dual-Mode Architecture

- **Online Mode (Cloud Firestore)**: Uses Firebase Authentication (Google Sign-In) and Cloud Firestore (`src/services/firestoreRepo.ts`) for multi-device cloud collaboration.
- **Offline / Local PC Mode (SQLite)**: Uses Node's built-in `node:sqlite` (`src/db/sqliteRepo.ts`) storing everything locally in `./data/workspace.db` with salted `scrypt` local user passwords, signed `HttpOnly` session cookies, and full RBAC + RACI governance.
- **Offline-Safe Tools**: Bank statement PDF parsing (`pdfjs-dist`), POS CSV/Excel imports, stock costing, payment matching, reports, and PDF/Excel exports all run locally in the browser with zero internet required.
- **AI When Online**: Server-side `/api/gemini/*` endpoints use `GEMINI_API_KEY` from `.env` (or AI Studio Secrets) automatically whenever an internet connection is available, and report offline state cleanly without breaking non-AI workflows.
- **PC-to-PC Transfer & Cloud Sync**: Under **Admin & Settings → Backup & Restore** (in Local PC Mode), export/import portable `.json` transfer packages (**Add & Merge** or **Replace This PC**), download atomic `.db` snapshots, or sign in with Google anytime online to **Push to Cloud** / **Pull from Cloud** in **Merge** or **Overwrite** mode.

## Local PC Setup & Git Workflow (VS Code)

### First-Time Installation
1. Clone the repository from Git and open it in VS Code.
2. Require **Node.js 22+** (`node -v`).
3. Install dependencies and build the UI:
   ```bash
   npm install
   npm run build
   ```
4. *(Optional, for Gemini AI when online)* Launch **`Co-op Mart Control Panel.exe`** (after building via **`Build-Control-Panel-Exe.bat`**) or **`start.bat`** once to auto-create `.env`, then set `GEMINI_API_KEY="your-key"` if needed.
5. **Windows Desktop `.exe` App with Icon (Recommended)**:
   - Double-click **`Build-Control-Panel-Exe.bat`** (or **`Co-op Mart Control Panel.vbs`**) once to build **`Co-op Mart Control Panel.exe`** with the embedded app icon using Windows' built-in `.NET Framework` compiler (no extra downloads needed).
   - Afterwards, double-click **`Co-op Mart Control Panel.exe`** anytime for the native Windows window + System Tray icon with **Start Server**, **Stop Server**, **Open App**, **Rebuild UI**, **Data Folder**, **Desktop Shortcut**, and live server logs.
6. **Command-line / Batch alternative**: Double-click **`start.bat`** (Windows) or **`start.command`** (macOS) to launch directly, and double-click **`stop.bat`** on Windows to stop and close the background server.
7. On the login screen, pick **Offline / Local PC** to create your first local Super Admin account, or **Online (Cloud)** to sign in with Google.

### Updating Code via `git pull` Without Losing Local Data
`./data/` (`./data/workspace.db`), `*.db`, and `.env` are listed in `.gitignore`, so Git never overwrites your local SQLite database or secrets when pulling updates:
```bash
git pull
npm install
npm run build
```
Then restart the server (`start.bat` / `start.command` or `npm start`).

## Automated Tests & Scripts

- `npm run dev` — Run Express + Vite development server on port 3000.
- `npm run build` — Build frontend bundle (`dist/`) for production/local standalone launch.
- `npm start` — Run the standalone production server (`node server.ts`).
- `npm run lint` — Run TypeScript typechecking (`tsc --noEmit`).
- `bun test` — Run unit tests covering receipt pack/cost math, bank statement parsers & QR detection, payment matching, POS import/tally logic, purchase file import, and stock reconciliation.
