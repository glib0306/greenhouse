# Greenhouse IIMS — Greenhouse Intelligent Integrated Management System

温室智能综合管理系统 · business management (ERP), production management (MES) and cyber-physical control (CPS) · runs fully offline

Greenhouse IIMS (formerly "GreenHouse Nexus") manages and supervises a greenhouse site from a single local server. It combines:

- **Production execution (MES)**: orders, daily operations, batches and traceability, inventory, quality, maintenance.
- **Cyber-physical supervision (CPS)**: data acquisition, digital twin, climate, irrigation, alarms, automation rules.
- **Business management (ERP)**: sales and customers, purchasing, finance (receivables, payables, P&L, batch profitability), HR and payroll.
- **Value chain linking ERP, MES and CPS**: a sales order is checked against stock and planned production and can generate production orders; production orders explode the crop bill of materials into material demand and purchase suggestions; the greenhouse climate recorded during each batch is scored and gates its harvest; batch cost is set against order revenue.
- **Local analytics**.

Everything runs on one site's own machines. There are no cloud services, external APIs or internet access at run time.

> **Safety principle.** This software *supervises*; it is not the safety system. Field controllers (PLC/ESP32) and hard-wired interlocks must keep the greenhouse safe if the MES, the analytics engine or this server stops. See [Control independence](#control-independence).

---

## 1. Requirements (fixed stack — do not upgrade)

| Component | Version used |
|---|---|
| Node.js | 12.x (backend code avoids `?.` / `??`) |
| Next.js / React / TypeScript | 12.3.4 / 18.2.0 / 4.9.5 |
| MySQL | 5.6-compatible SQL. Developed on MariaDB 10.4 from XAMPP |
| Python | 3.7, standard library only |

### Shared `node_modules` — do not run `npm install`

The backend and frontend both use the single `node_modules` folder in the project root. **Do not run `npm install` in this project.** npm 6 would prune packages from that folder (Electron, for example).

#### Adding libraries

1. Install the packages with npm in a separate, empty staging folder.
2. Merge them into the shared folder:

   ```bat
   node scripts\merge-modules.js <stagingDir>            :: dry run: lists new / present / conflicting packages
   node scripts\merge-modules.js <stagingDir> --apply    :: copy
   node scripts\merge-modules.js --revert                :: remove everything the script ever added
   ```

The merge works like this:

- **Nothing that exists is replaced.** New packages are copied in alongside the existing ones.
- **Version conflicts are nested.** Every dependency is resolved the way Node resolves it. If the result doesn't satisfy the declared semver range, the staged version is nested under the package that needs it.
- **Every write is recorded** in `node_modules/.ghn-added.json`, which `--revert` uses.

#### Libraries added this way (2026-12-11)

Every library below was checked under Node 12.22.12 or Python 3.7.9:

| Library | Version | Purpose | Verified by |
|---|---|---|---|
| express | 4.18.2 | HTTP framework (available; the API still uses `lib/http.js`) | load |
| ws | 8.14.2 | WebSocket | echo round trip |
| mqtt | 4.3.8 | MQTT client (5.x needs Node 16) | load |
| node-opcua | 2.60.0 | OPC UA client/server | server + client read |
| modbus-serial | 8.0.11 | Modbus RTU/TCP (8.0.16 uses syntax Node 12 can't parse) | load |
| serialport | 10.5.0 | RS485 / serial (native) | load |
| better-sqlite3 | 7.6.2 | SQLite, edge buffer (native) | in-memory insert and select |
| @influxdata/influxdb-client | 1.33.2 | InfluxDB client | load |
| onnxruntime-node | 1.14.0 | Local AI inference (native) | load |
| node-red | 2.2.3 | Automation engine (3.x needs Node 14) | runtime + editor served |
| three / @types/three | 0.152.2 | 3D digital twin | Next 12 compile + typecheck |
| @react-three/fiber | 8.13.7 | React renderer for three.js | Next 12 compile + typecheck |
| leaflet / react-leaflet | 1.9.4 / 4.2.1 | 2D greenhouse map (local images, no tile servers) | Next 12 compile + typecheck |

Python libraries live in **`server/analytics/pylib`**, installed with `pip --target`; the system Python is untouched. Scripts put that folder at the front of `sys.path`.

| Library | Version | Verified by |
|---|---|---|
| numpy | 1.21.6 | polyfit |
| scipy | 1.7.3 | ODE solver (crop-growth models) |
| opencv-python-headless | 4.8.1.78 | colour segmentation |
| onnxruntime | 1.14.1 | CPU provider |

**Not included:**

- **Servers, not libraries.** An MQTT broker (e.g. Mosquitto) and an InfluxDB server are separate programs to install on the site server.
- **YOLO training.** Ultralytics/PyTorch was not added. YOLO models exported to `.onnx` run with ONNX Runtime and OpenCV.
- **Trained models.** No YOLO pest or disease detector is included. The leaf-symptom segmentation model on the Crop Vision page is trained locally (§5) and, until real labelled photos exist, only on synthetic images.

#### Built-in replacements still in use

Before the additions above, the project used its own small implementations built on Node built-ins. They are still what the code uses:

| Usual package | Used instead | File |
|---|---|---|
| express | Minimal router and JSON body handling | `server/src/lib/http.js` |
| mysql2 | MySQL text-protocol client and pool (`mysql_native_password`) | `server/src/lib/mysql.js` |
| jsonwebtoken / bcrypt | HS256 tokens and scrypt password hashing (`crypto`) | `server/src/lib/auth.js` |
| ws / socket.io | Server-Sent Events | `server/src/lib/sse.js` |

Packages used from the shared folder:

- `next`, `react`, `typescript`, `dotenv`, `lucide-react`
- `qrcode` (batch labels)
- `xlsx` (reports)

## 2. Database

Any MySQL 5.6+ or MariaDB server works. The development setup uses a project-local MariaDB instance on **port 3310**, with its data in `.dbdata/`. It runs separately from any other MySQL services on the machine.

```bat
C:\xampp\mysql\bin\mysqld.exe --no-defaults --datadir="%CD%\.dbdata\data" --port=3310 ^
  --innodb-flush-log-at-trx-commit=2 --character-set-server=utf8mb4
```

`--innodb-flush-log-at-trx-commit=2` is required on this machine. Without it, commits stall.

Connection settings live in `.env` (documented in `.env.example`): `GHN_DB_HOST`, `GHN_DB_PORT`, `GHN_DB_USER`, `GHN_DB_PASSWORD`, `GHN_DB_NAME`, and `GHN_MYSQL_BIN` (used by backup and restore).

```bat
npm run db:init     :: create database and schema (server/database/schema.sql, 78 tables)
npm run db:seed     :: demo data: 4 greenhouses, 60 days of simulated readings, 2 years of simulated AI training history
npm run db:reset    :: drop + init + seed
```

## 3. Run

```bat
npm run dev         :: API on :4000 and UI on :3100 together (server/tools/dev.js)
npm run backend     :: API only
npm run frontend    :: UI only (next dev)
npm run build       :: production build of the UI, then:  npm start
npm run typecheck   :: tsc --noEmit for the UI
npm test            :: backend smoke test (414 checks against a running API; add --slow for the disconnect/recovery test)
npm run test:adapters :: Modbus TCP/RTU, MQTT and OPC UA adapters against in-process test peers (no database)
```

### Verification (15 December 2026)

After the SRS v1.0 steps 1–5, each on a freshly created and seeded database:

| Check | Result |
|---|---|
| `npm test` smoke test, including roles, farm level, ledger, recalls, training and safety, encrypted backups, PDF reports, HTTPS, device sync and image diagnosis, signed updates | 414 / 414 passed |
| `npm run test:adapters` | 32 / 32 passed |
| Endpoint sweep: every GET route (179) as admin, as viewer and without a token | 525 / 525 passed |
| Android field app (`npm run build:android`): 9 sync-engine tests and 2 live tests against the server over HTTPS | 11 / 11 passed |
| Encrypted backup: restore end to end; a copy with one byte changed is refused before the database is touched | as expected |
| Desktop build started against an existing database | upgraded automatically (new tables, 16 roles, 22 ledger accounts, sync triggers); HTTP and HTTPS answer |

The user guide (rev. 5.0), the thesis and the journal manuscript describe these additions.

### Verification (14 December 2026)

On a freshly seeded database (`npm run db:reset`, then `npm run backend`):

| Check | Result |
|---|---|
| `npm test` smoke test: RBAC, MES, CPS modes and interlocks, irrigation, alarms, ERP, value chain, AI, energy, crop vision, and the modules completed last (planning, fertigation, treatments and harvest, site map, Automation Studio) | 293 / 293 passed |
| `npm run test:adapters`: Modbus TCP/RTU, MQTT, OPC UA against in-process peers | 32 / 32 passed |
| Endpoint sweep (evaluation script): every GET route (150) as admin, as viewer and without a token | 444 / 444 passed after one fix (malformed greenhouse id on `/fertigation/live` returned 500, now 404) |
| `npm run typecheck` | no errors |
| Fertigation closed loop: one 3-min dosed run per greenhouse, simulated dosing units | model-predictive setpoint in all 4 runs; supply EC within tolerance in 48 / 48 settled samples; end drain EC within 0.06 mS/cm of the prediction |

The fertigation result is a consistency check, not a field validation: the simulated root zone uses the same equations the root-zone model was trained on. It also exposed a weakness: a 3-minute run applies only about 0.24 L/m², for which the model predicts nearly the same drain EC for every candidate supply EC, so the chosen setpoint landed on a recipe limit by noise. The setpoint step should keep the recipe target when the predictions differ by less than the model error (open item). The PhD thesis, the journal manuscript and the user guide in the top folder (`PHDthesis.docx`, `SCIjournal.docx`, `userguide.docx`) report these results in full.

Open http://localhost:3100. The UI uses port 3100 (`GHN_WEB_PORT`) because EagleServer on this machine already listens on 3000. Demo accounts:

- Users: `admin`, `manager`, `agronomist`, `operator`, `technician`, `accountant`, `viewer`.
- Password for all of them: `Admin@2025`.
- A password change is required on first login.

#### Forgotten password (works offline)

- **Recovery codes.** Under Settings → Sign-in & Recovery, each user can create 10 one-time codes. The current password is needed, and the codes are shown only once. Only scrypt hashes are stored, and a new set replaces the old one. On the sign-in page, **Forgot password?** asks for the username, one code and a new password. This changes the password, signs out every other session and signs the user in. Wrong codes count towards the normal lockout (5 attempts, then 15 minutes), and requests are rate-limited. Settings → Users & Roles shows how many codes each user has left.
- **Administrator reset.** An administrator edits the user under Users & Roles and sets a new password. The user must change it at the next sign-in.
- **No administrator can sign in.** On the server PC, run `npm run user:reset-password -- <username>` (`--list` shows the users). It prints a temporary password, unlocks the account and signs out its sessions. For the desktop app's database, first run `set "GHN_ENV_FILE=%APPDATA%\Greenhouse IIMS\config.env"` (the same line is in the script's header).

### Windows desktop build (.exe)

```bat
npm run build:desktop   :: exports the UI, stages the server with Node 12, packages with Electron
```

Output in `release\`:

- `Greenhouse IIMS-Setup-1.0.0.exe` — installer (per user, desktop and Start-menu shortcuts, English/Chinese).
- `win-unpacked\Greenhouse IIMS.exe` — portable, runs without installing.

The build runs offline. It uses the Electron and electron-builder copies in `node_modules` and the electron-builder cache in `%LOCALAPPDATA%\electron-builder\Cache`.

How the desktop app works:

- The app starts its own API (bundled Node 12) and loads the UI from the same port (`GHN_API_PORT`, default 48620, so it does not collide with the development API on 4000). If a Greenhouse IIMS server for the same database already serves the UI on that port, the app connects to it; an API-only server on the same database (e.g. `npm run dev`) must be stopped first, so that only one CPS engine runs.
- **MySQL/MariaDB is not bundled.** On first start the app creates `%APPDATA%\Greenhouse IIMS\config.env` and asks for the database connection. Edit it, then press **Retry**.
- If the database is empty, the start screen offers **Create database with demo data**.
- To start a local MariaDB automatically, set `GHN_DB_AUTOSTART=true`, `GHN_MYSQL_BIN` and `GHN_DB_DATADIR`.
- Data, backups and reports go to `%APPDATA%\Greenhouse IIMS\data`. The server log is `logs\api.log`.
- Python 3.7 is optional; it is only needed for analytics forecasts (`GHN_PYTHON`).
- Closing the window stops the API and the CPS engine. Field controllers and hard-wired interlocks keep running.

## 4. Data honesty

- **Source on every reading.** Each reading and resource record has `source` = `simulated`, `measured` or `derived`. The UI shows these as **SIM**, **LIVE** and **CALC**. A demo-data banner appears wherever simulated data is shown.
- **Missing values show "—".** They are never filled with placeholder numbers. Readings outside a sensor's valid range are stored as `quality = bad` and left out of charts and statistics.
- **Unverified values are labelled.** Climate profiles, the outdoor simulator model and the carbon emission factor (`carbon.kg_per_kwh`) are placeholders. Replace them with verified local data in Settings.
- **Model output is labelled.** Scenarios, optimiser results and crop-model yields carry `source: 'model'`. The vision model trained on synthetic images is marked synthetic.
- **Forecasts are statistical trends only.** The Analytics forecast uses an OLS trend with a 90% interval. The AI yield model (§5, Local AI) learns from harvested batches; its metrics on a seeded database come from the demo generator and say nothing about a real site until it has been retrained on real harvests.

## 5. Implementation status against the Greenhouse IIMS module list

Legend:

- ✅ implemented and tested
- 🟡 partial (the "Status" column says what is missing)
- ⛔ not implemented

### MES modules

| # | Module | Status | Where / notes |
|---|---|---|---|
| 1 | Dashboard | ✅ | `/` — KPIs, digital twin, live environment, irrigation progress, events |
| 2 | Greenhouse Management | ✅ | `/greenhouse`, Settings → Facilities (greenhouses, zones) |
| 3 | Production Planning | ✅ | `/planning` — annual/seasonal plans (draft → approved → active → closed) with plan lines per crop, greenhouse and zone; capacity check, then production orders generated from the lines (`production_orders.plan_line_id`); ordered / completed / harvested progress per line and plan; season timeline per greenhouse. Orders and the 6-week timeline stay on `/production`, `/production-orders` |
| 4 | Production Daily | ✅ | `/operations` — daily work orders, execution tracking, labour hours |
| 5 | Cultivation Process | ✅ | Growth stages per crop; batch stage events from seed to dispatch |
| 6 | Crop Management | ✅ | `/crops` — crops, varieties, stages, climate profiles |
| 7 | Greenhouse Map | ✅ | `/site-map` — to-scale 2D SVG site plan (rotated greenhouses with zones, grid, scale bar, north arrow), live layers (temperature, humidity, CO₂, alarms, crops & batches, control mode), hover values, click to the greenhouse and its 3D twin; edit mode to drag / rotate greenhouses and save `site_x_m`, `site_y_m`, `site_rotation_deg` (audited) |
| 8 | Resource Allocation | ✅ | Employee assignment and material issue against orders/batches, and capacity planning (`/planning` → Capacity): area per greenhouse and zone per week (growing batches, open orders, unordered plan lines) and labour hours per week (scheduled tasks + estimates from recorded labour history) against available hours, with over-allocation warnings before orders are generated. Labour rates without history use stated default assumptions (editable) |
| 9 | Irrigation Management | ✅ | `/irrigation` — plans, runs, water and nutrient consumption |
| 10 | Fertilizer Management | ✅ | `/fertigation` → Fertilizer Recipes: recipes per crop and stage (target EC/pH, tolerance, A:B ratio, stock concentration, acid) with stock-tank items from inventory materials, cost per m³; irrigation plans link a recipe and each run books the fertilizer it used against inventory |
| 11 | Pest & Disease | ✅ | `/pests` — scouting log, climate-based risk, Crop Vision symptom detection, and treatment / spray records (chemical, biological, cultural, mechanical) with product stock booked from inventory, re-entry and pre-harvest intervals (REI/PHI board; a harvest inside a PHI is refused unless overridden with an audited reason) and efficacy from scouting before vs after |
| 12 | Harvest Management | ✅ | `/harvest` — harvest-ready board with PHI/REI status, partial harvests per batch (kg, grade, crew, labour hours, destination) rolled up into the batch, harvest log, yield per m² and grade charts, and a yield and harvest-date forecast from a trained ONNX model (see Trained models) |
| 13 | Quality Control | ✅ | `/quality` — inspections judged against standards; failed inspections open an NCR; CAPA |
| 14 | Equipment Management | ✅ | `/equipment`, `/maintenance` — devices, work orders, PM plans, calibration |
| 15 | Energy Management | ✅ | `/energy` — time-of-use tariff, energy optimiser, scenarios (see Energy, scenarios and crop models below); kWh, cost and CO₂ also in Analytics. No fuel metering |
| 16 | Traceability | ✅ | `/batches` — backward and forward trace, lot search, QR labels |
| 17 | Reports | ✅ | `/reports` — 7 report types, XLSX/CSV, EN/ZH, preview |
| 18 | Settings | ✅ | `/settings` — general, costs, users and roles, backup and restore, audit log |

### CPS modules

| # | Module | Status | Where / notes |
|---|---|---|---|
| 1 | Dashboard | ✅ | Live values over SSE |
| 2 | Digital Twin | ✅ | three.js scene built from the greenhouse's dimensions and zones: frame, glass, Venlo roof spans, crop rows, devices at their registered positions with live state (fans spin, roof vents open and shade screen closes by level, lights and heaters glow). Zone overlay of the current temperature, humidity, CO₂ or soil-moisture average, with "no data" zones shown as such. Top/side/3D views, roof toggle, hover and click. Falls back to a canvas renderer without WebGL |
| 3 | Climate Control (incl. VPD) | ✅ | `/climate` — setpoints vs actual, VPD (derived), actuators, rules, history |
| 4 | Irrigation Control | ✅ | Pumps and valves. Protections: timeout, dry-run, pressure, no-flow, leak. Irrigation map: 2D Leaflet plan and 3D three.js view of zones, pipes, tanks, pumps, valves and soil sensors with live flow; click a zone to run it |
| 5 | Fertigation Control (EC/pH) | ✅ | `/fertigation` — supply and drain EC/pH sensors (simulated), dosing pumps A/B and acid pump interlocked to the irrigation pump, closed-loop dosing to the recipe target (model-predictive setpoint from a trained ONNX root-zone model, then feedforward + PI), protections (sensor fault → dosing stop, no flow → pause, out of tolerance → alarm), per-run log and inventory booking |
| 6 | Lighting Control (PAR/DLI) | ✅ | PAR from lux (`control.lux_to_ppfd`), DLI accumulated per greenhouse, a DLI target and photoperiod per crop and growth stage. Grow lights follow the DLI schedule (`dli_lag`); shading closes above the crop light maximum. `/energy` → Light & CO₂ |
| 7 | CO₂ Control | ✅ | Sensor, doser, rules |
| 8 | Ventilation Control | ✅ | Fans, roof vents, side windows (open, close, set %) |
| 9 | Heating & Cooling | ✅ | Heater and cooling pad with mutual interlock |
| 10 | Crop Growth (image) | ✅ | Thermal-time growth model with a 3D view, and canopy cover from photos (`/vision`, ONNX Runtime + OpenCV). See Crop vision below |
| 11 | Yield Simulation | ✅ | Learned yield model with retraining and self-learning, and a mechanistic light-use-efficiency crop model (see below). Statistical trend forecast still in Analytics |
| 12 | Disease Detection | ✅ | Climate-based pest and disease risk with a scouting log, and leaf-symptom segmentation of photos (chlorosis, necrosis, powdery) with a locally trained ONNX model. The model is trained on synthetic images until real labelled photos exist |
| 13 | Energy Optimization | ✅ | Optimiser picks setpoints inside the crop-stage ranges, the light window and CO₂ level for the lowest cost minus crop value, keeping temperature compliance. Preview or apply as 26 h corrections |
| 14 | Devices & Integration | ✅ | Simulated, Modbus TCP, Modbus RTU (RS485 serial port or transparent RS485-to-Ethernet gateway), MQTT, OPC UA, HTTP push for ESP32 with per-device keys. "Test connection" button on each field device. See §9. Raw non-Modbus serial protocols are not supported |
| 15 | Data Acquisition | ✅ | Polling, range validation, 60 s history, offline detection and recovery. Field devices are read concurrently with an 8 s deadline, so one unreachable PLC does not stall the control loop |
| 16 | Automation Studio | ✅ | `/automation` — visual rule editor: sensor → condition → actuator nodes on a canvas, drag to connect, inspector, live validation (conflicts, missing hysteresis, unknown metrics), priority ordering, and a dry run against live or what-if values with the engine's own decision code (no command sent). Saves ordinary automation rules, so the live engine runs them unchanged. Rules have no time-of-day window (the engine has none); irrigation schedules stay on `/irrigation` |
| 17 | Scenarios | ✅ | `/energy` → Scenarios: outdoor weather shifts, target shifts and disabled actuators simulated against a baseline with the engine's own rules. Results are model output |
| 18 | Alarms & Events | ✅ | `/alarms` — rules, acknowledge/clear, history, event log, live push |
| 19 | Reports | ✅ | Environmental and equipment reports |
| 20 | Settings | ✅ | Calibration records, simulator model, settings whitelist |

### ERP modules

Not part of the 18 + 20 module list; added so the system covers the business side of the site.

| # | Module | Status | Where / notes |
|---|---|---|---|
| 1 | Sales & Customers | ✅ | `/sales` — customers with credit limits and payment terms; sales orders draft → confirmed → delivered → invoiced. Confirmation checks the credit limit (override is audited). Lines can sell a harvested batch: delivery records the customer on the batch (forward traceability) and the batch's unsold quantity is tracked |
| 2 | Purchasing | ✅ | `/purchasing` — purchase orders draft → ordered → partial/received → closed. Goods receipts post stock receipts in Inventory (lot, supplier, unit cost) with a 10% over-delivery tolerance. Reorder suggestions from minimum stock net of open orders. Supplier bill for the received value |
| 3 | Finance | ✅ | `/finance` — AR/AP invoices, part payments, aging, cash in/out, operating expenses, management P&L (accrual: invoiced revenue; materials issued, metered utilities, approved payroll, expenses), six-month trend, batch profitability (MES batch cost vs. sales). No general ledger or double-entry bookkeeping; export to the site's accounting package for statutory accounts |
| 4 | HR & Payroll | ✅ | `/hr` — time cards (regular/overtime from clock times), attendance summary, share of hours booked to work orders, payroll runs draft → approved → paid. No leave balances or tax tables: deductions are one configurable percentage |

ERP defaults (VAT rate, payment terms, standard day, overtime multiplier, deduction rate) are in Settings → Costs. Permissions: `sales`, `purchasing`, `finance`, `hr` (read / write / *). An existing database gets the ERP tables, the Accountant role and default ERP rights for the manager, agronomist and viewer roles when the API starts; the rights are added once and never re-added after an administrator removes them.

### SRS v1.0 additions (step 1, 15 December 2026)

| Area | Where | What it does |
|---|---|---|
| Farm level (SRS GHM-001..003) | Settings → Facilities | Organisation → farm → site → greenhouse → zone. A site takes its organisation from its farm. Existing sites are put on one farm per organisation by the migration. |
| Roles (SRS 7) | Settings → Users & Roles | 9 roles added to the 7 existing ones: Organization Administrator, Farm Manager, Greenhouse Manager, Climate Engineer, Irrigation Engineer, AI Specialist, Warehouse Manager, Quality Inspector, Auditor. The Auditor holds only `:read` permissions, including the audit log. All can be edited like the others. |
| Training and safety (SRS 3.11) | HR & Payroll → Training, Safety | Courses and certificates per employee with expiry warnings (60 days); safety incidents and near misses (SI-YYYY-NNNN) with lost days. Closing an incident needs a corrective action. |
| Recall management (SRS 3.17) | Quality → Recalls | Recall or mock-recall drill over chosen batches. The forward trace lists every customer order line that carries them; the backward trace shows seed lot and supplier, treatments and material lots. Draft → open (batch events written) → closed. Closing needs every customer notified, a root cause and a corrective action. Effectiveness = recovered / traced quantity. |
| General ledger (SRS 3.15) | Finance → General Ledger | Chart of accounts (22 default accounts), double-entry journals, trial balance, account ledgers, income statement and balance-sheet check. "Post operations" turns invoices, payments, expenses and approved or paid payroll into journals once each; automatic journals are locked, manual journals can be voided with a reason. Material issues are not posted, so the management P&L can differ from the ledger. |
| PDF reports (SRS 10.2) | Reports → Generate → PDF | The report is laid out as HTML and printed by the Edge or Chrome already on the PC (headless, offline). Without one, choose XLSX or CSV, or set `GHN_PDF_BROWSER`. |
| Encrypted backups (SRS 8.3) | Settings → Backup & Restore | New backups are AES-256-GCM files (`.sql.enc`); see section 8. |

Verified on a freshly created and seeded database: `npm test` 343 / 343 (the 293 earlier checks plus 50 for these features), an encrypted backup restored end to end, a tampered encrypted backup refused, and a Chinese PDF report rendered.

### SRS v1.0 step 2: HTTPS and offline sync (15 December 2026)

**HTTPS on the local network (SRS 8.3).** The API also listens on HTTPS, by default on the API port + 1 (desktop: 48621). On first start it creates a private certificate authority in `data/tls` (10 years) and a server certificate signed by it for localhost, the host name, `<host>.local`, 127.0.0.1, every LAN IPv4 address and anything in `GHN_TLS_HOSTS`. Install the CA certificate once on each client (Settings → Network & Sync → Download CA certificate; check the fingerprint shown there). The server certificate is reissued automatically, with the same CA, when the PC gets a new address or it nears expiry, so clients keep trusting it. Plain HTTP stays open for existing clients and field devices; when every client uses HTTPS, set `GHN_HTTP_LAN=off` so HTTP answers only on the PC itself. Keep `data/tls` private: it holds the private keys and is not part of database backups.

**Offline synchronisation (SRS 3.20), protocol v1.** For the Android app and edge PCs. Triggers on 16 tables write a change log; its sequence number is the data version.

| Step | Call | Notes |
|---|---|---|
| Register | `POST /api/sync/devices` | Signed in as a user; the device sends `X-Device-Id` on every sync call. A revoked device is refused. |
| First load | `GET /api/sync/snapshot?table=&after_id=` | Table by table in id order; keep `seq` from the first page. |
| Incremental | `GET /api/sync/pull?since=seq` | Latest version of each changed row, or a delete. `410` means take a new snapshot (log pruned after 90 days, or the server was restored from a backup). |
| Send changes | `POST /api/sync/push` | Offline changes as API calls, each with a `client_uid` (a retry is answered from the inbox, never applied twice). Updates carry `base_seq`; if someone else changed the row since, the update becomes a conflict. |
| Resolve | Settings → Network & Sync | An administrator applies the device change or keeps the server version; both versions are shown side by side. |

Pushed changes run through the normal API under the user's own account: the same permissions, validation, pre-harvest checks and audit log as online. Only field work can be pushed (tasks, scouting, attendance, harvest records, batch events, inspections); equipment commands and control modes never sync, so a device that was offline can never replay an actuator command. Pay rates, phone numbers and unit costs are never sent to devices.

Verified on a freshly created and seeded database: `npm test` 375 / 375 (32 new checks), including an HTTPS request verified against the CA, a client without the CA refused, conflict detection and both resolutions, idempotent retries, permission checks on pushes, delete propagation and device revocation.

### SRS v1.0 step 3: Android field app (15 December 2026)

`client/android` is a Java Android app (Android 5.0+) for greenhouse workers: open tasks (start, complete, labour hours, notes), scouting records, harvest records, and a Sync tab that lists every change made on the phone with the server's answer. It works offline on a local SQLite copy and syncs with protocol v1 when the server is reachable. With an `https://` address the app downloads the server's CA once, shows its fingerprint for the user to compare with Settings → Network & Sync, and from then on trusts the server only through that CA. Details: [client/android/README.md](client/android/README.md).

`npm run build:android` builds it offline (Gradle 5.4.1 and Android Gradle Plugin 3.4.0 from the local Gradle cache, JDK 11 from Android Studio) into `release/Greenhouse IIMS-Field-1.0.0-debug.apk` and runs the unit tests. Verified: 9 sync-engine tests against an in-memory protocol server, and 2 live tests of the app's own code against a running server over HTTPS (pinned CA accepted, a different real CA refused, snapshot, task update, batch event, conflict). Not verified: the screens on a phone or emulator (none on this PC). The APK is debug-signed.

### SRS v1.0 step 4: diagnosis from photos (15 December 2026)

Crop Vision → **Diagnosis from photos** names the disease, pest, nutrient deficiency or other problem a photo most likely shows (SRS 3.7, 4.2, 4.3). **No diagnosis model ships with the system**: a useful model must be trained on real, labelled photos of the crops grown here, and none exist yet. What is in place is everything around the model:

| Part | What it does |
|---|---|
| Confirming photos | For each photo a person records what is really on the plant: healthy, a pest or disease from the catalogue, a deficiency (N, P, K, Ca, Mg, Fe, Mn, B), abiotic damage or not identified. Confirmed photos are the ground truth for validation and training. |
| Training set export | Confirmed photos are written to `data/exports/diagnosis-<time>/<label>/<id>.png` with `labels.csv`, for training an image classifier (e.g. MobileNet, EfficientNet) on another machine. |
| Model packages | A model arrives as one signed `.ghnmodel` file (ONNX model, model card with crops, labels, input size and normalisation, the publisher's training and validation figures, Ed25519 signature) on a USB stick or in `data/model-inbox`. `server/tools/model-package.js` creates publisher keys, signs and verifies packages. Only packages signed by a key listed under Trusted publishers (added by a user with settings:write) are accepted; unsigned, tampered or unknown-publisher packages are refused. |
| Local validation | Before use, the model is run on every photo confirmed on this site: accuracy, per-label precision and recall, confusion matrix. Activation needs at least `ai.diagnosis_min_validation` photos (30) and `ai.diagnosis_min_accuracy` (85 %); otherwise only with an override and a written reason, which is recorded and shown with every result. |
| Results | Top label and two alternatives with probabilities, "uncertain" below `ai.diagnosis_uncertain_p` (0.6) or when the top two are close, a warning when the crop is not among the model's crops, and how to verify on the plant. Nothing is treated or recorded automatically; the person confirms. |

The smoke test checks the whole pipeline with a TEST-ONLY package built by `model-package.js test-model`: it classifies by the average colour of a photo, is marked as a test model everywhere it appears, and is never installed by the system. Verified on a freshly created and seeded database: `npm test` 400 / 400 (25 new checks).

### SRS v1.0 step 5: signed software updates (15 December 2026)

Updates are installed offline from a USB stick or `data/update-inbox` (SRS 8.3, 8.5). A release is the installer plus `RELEASE-MANIFEST.json`, which lists each file with its size and SHA-256 and is signed with an Ed25519 release key. **Settings → System Info → Software updates** verifies the signature against the release keys an administrator has trusted, recomputes every file hash and compares the version; only a verified installer can be copied (and checked again) and started by the desktop application.

- `node server/tools/release-sign.js keygen <name>` creates a release key (keep the private key off the servers); `... sign --key <name>.private.pem --dir release <files>` writes the manifest; `... verify release/RELEASE-MANIFEST.json --pub <name>.public.pem` checks it.
- `npm run build:desktop` signs the installers itself when `GHN_RELEASE_KEY` names the private key.
- This is not Windows code signing: without a commercial Authenticode certificate, SmartScreen may still warn.

Verified with 14 smoke checks: untrusted key, changed installer, manifest edited after signing and revoked key are refused; a verified installer is copied and re-checked; it can be started only by the desktop application; an older release is not offered as newer.

### ISO 9001 records (API only)

The ISO 9001 Compliance page has been removed from the interface. The backend part is unchanged: the `qms_*` tables, the `/compliance` API routes and the `compliance` / `compliance:approve` permissions remain, so existing records are kept and the page can be restored later.

### Value chain: ERP ↔ MES ↔ CPS

`/value-chain` (sidebar: Value Chain; needs `sales:read`) follows each sales order through six steps: customer order → supply plan → production → growing climate → delivery → invoice and cash. Each step is marked done, in progress, needs attention or blocked. The KPI strip lists where the chain is stuck: orders short of supply, production finishing after the delivery date, material shortages, growing batches at climate risk, delivered orders not invoiced, and overdue invoices.

| Link | Rule | Where |
|------|------|-------|
| ERP → MES | Supply check per order line: traced batch, then fresh harvested stock (kg, last 30 days, net of other confirmed orders), then production orders planned for the order. Confirming an order reports any shortfall. **Plan production** creates production orders for the shortfall (kg converted to trays with the crop's historical yield) and schedules them back from the requested delivery date by the crop cycle. Orders that would finish late are flagged high priority. | Sales order detail, Value Chain |
| MES → ERP | Bill of materials per crop and production unit (`crop_materials`). Open production orders produce material requirements net of what was already issued. **Issue materials** books the remainder to the order and its batch once it is released. The unissued demand feeds purchase suggestions: suggested = demand + 2 × minimum − stock − on order. | Crops (Bill of Materials), Production Orders (materials), Purchasing → Reorder suggestions |
| CPS → MES | Climate compliance of a batch = share of growing hours whose greenhouse temperature and humidity are within the growth stage range for that day (crop range otherwise), with a tolerance of ±2 °C / ±5 %RH (settings `cps.climate_tolerance_temp` and `cps.climate_tolerance_hum`). Good ≥ 90 %, watch ≥ 75 %, at risk below that (defaults; settings `cps.climate_good_pct` and `cps.climate_watch_pct`). Harvesting an at-risk batch needs a passed final inspection or a recorded override. The score is stored on the batch at harvest. | Batches (Climate compliance tab), Value Chain |
| MES/CPS → ERP | Batch cost (issued materials, labour, metered energy and water) is attributed to the order: the share of the harvest sold on it, or the whole batch when it was produced for it. Margin is calculated on the revenue whose cost is traced. | Value Chain (order economics) |

### Local AI: yield, pest and disease risk, crop growth

`/ai` (sidebar: AI Insights; needs `ai:read`). Everything runs inside the API in plain JavaScript (`server/src/lib/ml.js`, `server/src/lib/ai.js`), so it works offline in the desktop app with no Python or GPU. Models and predictions are stored in the database (`ml_models`, `ml_predictions`).

| Part | How it works |
|---|---|
| Climate history | Sensor readings are rolled up per greenhouse and day into `climate_daily`: mean/min/max temperature and humidity, DLI, degree-days (base 4 and 10 °C), hours of high humidity and of disease-favourable weather. |
| Yield model | Predicts kg/m² for each growing batch from season, cycle length, area, the batch's climate so far, climate compliance, pest pressure, crop and variety. Candidates: crop-mean baseline, ridge regression and gradient-boosted trees, tested on the most recent 20 % of harvests (time split, never random). The best candidate is kept. Each prediction shows an 80 % range (from errors on recent harvests) and its main drivers. Predictions are compared with the actual yield when the batch is completed. |
| Re-study | **Retrain** trains a new version on all harvests. It goes live only if it beats the active model on the most recent harvests by `ai.promote_margin`; otherwise it is kept as "not better". Every version is kept and any one can be activated to roll back. |
| Self-learning | Every hour the API rolls up the climate and retrains on its own after `ai.min_new_batches` new harvests, after `ai.min_new_scouting` new scouting records, or when the live error exceeds `ai.drift_factor` × the tested error. Turn it off with `ai.auto_retrain`. |
| Pest and disease risk | The catalogue is the `pests` table (Settings → Catalogues); the defaults are grey mould, downy mildew, powdery mildew, damping-off, aphids, whitefly, thrips and spider mites. Each starts with a rule index from the last 7 days of climate (IPM thresholds) and whether a host crop is growing. Once the scouting log has enough observations, a logistic model is trained per pest and replaces the rule if it is better calibrated (Brier score) and AUC ≥ 0.6. Risk 0–100 with the reasons and advice. |
| Scouting log | A scouting round records every pest checked (severity 0–4, incidence %, trap count, action). "None found" is kept too: the models learn from it. Severity ≥ 2 logs an event. |
| Crop growth | Degree-days since sowing against the thermal time the crop needs, learned from harvested batches of that crop (from the planned cycle until 3 batches exist). Gives the growth stage and an expected ready date versus the plan. The 3D view shows the plant bed at any day of the cycle. |
| Dashboard | Leaflet site map (temperature, humidity, alarms or pest risk per greenhouse) and the 3D growth of a selected batch. |

API: `GET /ai/overview`, `/ai/yield`, `/ai/models?kind=yield|pest`, `/ai/pest-risk`, `/ai/growth`, `/ai/site`, `/scouting/catalog`, `/scouting-records`; `POST /ai/yield/train`, `/ai/pests/train`, `/ai/models/:id/activate`, `/ai/self-study`, `/scouting/rounds`. Permissions: `ai` and `scouting` (read / write / *).

**Demo data.** `npm run db:seed` adds two years of simulated climate, batches, harvests and weekly scouting (`server/scripts/seed-ai.js`, which documents the rules that generate them) and trains the first models on them. Those models are marked DEMO; they only show that the pipeline works. On a real site, delete them or let self-learning replace them once real harvests and scouting rounds are recorded. An existing database gets the new tables when the API starts. They stay empty until enough real data exists: the yield model needs at least 20 harvested batches.

### Database-held catalogues

Business values that an operator may need to change are stored in the database and edited in the UI. The code holds only first-install defaults (`server/src/catalogs.js`). Every migration writes them where nothing is stored yet, and never overwrites an edit.

| Catalogue | Stored in | Edited in | Used by |
|---|---|---|---|
| Pests and diseases: host crop categories, rule weights, advice (EN/ZH) | `pests` | Settings → Catalogues | Scouting rounds, pest risk, pest model training. An entry used in the scouting log can be deactivated but not deleted. |
| Crop categories, expense categories | `lookups` (lists `crop_category`, `expense_category`) | Settings → Catalogues | Crop and expense forms, filters and labels. A value in use can be renamed or deactivated, not deleted. |
| Plant form and growing system of a crop | `crops.plant_form`, `crops.growing_system` | Crops & Varieties → Edit | The 3D growth view. A generic crop is drawn in its growing system's typical form. |
| Crop photos | `crop_photos` (JPEG/PNG/WebP, ≤ 1.2 MB) | Crops & Varieties → crop details | Crop library and growth view. The 12 starter photos (`server/database/crop-photos`, Wikimedia Commons, credits in CREDITS.md there) are loaded once. |
| Climate compliance cut-offs | settings `cps.climate_good_pct`, `cps.climate_watch_pct` | Settings → Costs & Budgets | Batch climate status, harvest gate, value chain. |
| Valid sensor ranges | setting `cps.valid_ranges`; per device `devices.valid_ranges` | Settings → Costs & Budgets; Equipment → device | CPS engine: a reading outside is stored as `quality = bad` and raises a minor alarm. The device override wins over the site range. |

API: `GET/POST /lookups`, `PUT/DELETE /lookups/:id`; `GET/POST /pests`, `PUT/DELETE /pests/:id`; `GET/PUT/DELETE /crops/:id/photo`.

### Closed-loop production control

The crop data drives the controls, not only the reports. All switches and limits are in Settings → Costs & Budgets → Closed-Loop Automation.

| Loop | What it does | Where it shows |
|---|---|---|
| Crop-stage climate targets | Every 5 minutes (and at once after a batch, crop, stage, profile or setting change) `cps/targets.js` works out each greenhouse's target from the batches growing in it: the crop's growth stage by day, or the crop range. Several crops give the overlap of their ranges; ranges that do not overlap give their average and a warning. With nothing growing, the setpoint profile is used. Results are kept in `climate_targets`. | Climate Control → Active Climate Target; tiles and history bands |
| Rules follow the target | A temperature or humidity rule with `track_target` (`temp_max`, `temp_min`, `hum_max`, `hum_min`) fires at the target plus `track_offset`; its fixed threshold is the fallback when no target exists. The first migration links the seeded rules and keeps their spacing as offsets (e.g. the roof vent opens 1 °C above the fan). | Climate Control → Automation Rules (Condition shows the effective value) |
| Irrigation decisions | A scheduled run is skipped when nothing is growing (`irrigation.skip_empty`) or substrate moisture is at the top of the band, scaled by the crop's growth (50 % for young crops up to 100 % at 40 % of the cycle, `irrigation.stage_scaling`), lengthened 25 % when the substrate is dry, and stopped early when moisture passes the band by 5 points. The band comes from the crop (`crops.soil_moisture_min/max`) or the site default. Each run stores its reason in `irrigation_runs.decision`. | Irrigation → schedule (Decision column) |
| Pest risk → action | Hourly, a pest or disease at or above `ai.action_risk_pct` on a host crop creates a scouting task for the next morning (one open task per pest and greenhouse). A humidity-driven disease also lowers the humidity ceiling by `ai.disease_hum_delta` for 48 h (`climate_adjustments`; corrections from several diseases do not add up). | Operations (tasks); Climate Control (corrections) |
| Light and CO₂ per stage | The target also carries the stage's DLI target and photoperiod and the CO₂ band (stage, else crop, else profile). Grow lights run when the DLI is behind a linear schedule inside the photoperiod (metric `dli_lag`, starting at `control.lights_start`). CO₂ dosing tracks `co2_min` and is held off while vents are open above `control.co2_vent_inhibit` or light is below `control.co2_min_lux`. | Climate Control → Active Climate Target; Energy → Light & CO₂ |
| Cooling and shading | Tracked rules: the cooling pad runs above `temp_max` + 2 °C; the shade screen goes to 70 % above `temp_max` + 1 °C and to 50 % above the crop's `light_max`. | Climate Control → Automation Rules |
| Energy-aware targets | Nightly at `energy.optimise_hour` (when `energy.auto_apply` is on) or on request, the optimiser shifts targets inside the crop range and stores them as `climate_adjustments` with source `energy:opt` for 26 h. | Energy → Energy optimiser; Climate Control (corrections) |
| Anti-short-cycling | After the rules switch an actuator group, it is not switched again automatically for `control.min_dwell_s` seconds (default 300, 0–3600; 0 turns it off). Without it, grow lamps whose own light lifts the reading past the release threshold switched every cycle. Manual commands, interlocks and irrigation protections are not delayed. | Settings → Costs & Budgets → Closed-Loop Automation |
| Supply automation | The supply check counts batches already growing at their forecast yield and ready date. Confirming an order that is still short plans production orders at once (`erp.auto_plan_production`). Hourly at :05, materials short for production are drafted into one purchase order per supplier (`erp.auto_purchase_drafts`); drafts are never sent automatically. | Value Chain (From growing crop); Sales (toast); Purchasing → Reorder Suggestions → Auto-draft |

Value-chain and AI results (growing batches, climate compliance, pest risk, growth, crop model) are cached between engine cycles (`server/src/lib/cache.js`); any change made through the API or a climate roll-up clears the cache. `GET /system/cache` shows hits and misses.

API: `GET /climate-targets[?refresh=1]`, `GET /light-plan`, `POST /ai/pest-actions`, `POST /purchasing/auto-drafts`.

### Energy, scenarios and crop models

`/energy` (sidebar: Energy & Crop Models; needs `climate:read`). Everything here is model output, labelled as such.

| Part | How it works |
|---|---|
| Scenario simulator | `cps/scenario.js` runs the greenhouse model with the site's rules, dwell and interlocks, without noise, for 1–14 days. It reports energy per actuator, cost from the time-of-use tariff (`energy.tariff`), CO₂ gas, climate compliance, DLI and crop gain, against a baseline. |
| Energy optimiser | `cps/energy.js` tries 144 combinations of heating and venting margins inside the crop range, DLI cut (up to `energy.max_dli_cut_pct`), light window (configured or cheapest hours) and CO₂ level. Objective: cost minus crop value (`energy.produce_value_kg`), with temperature compliance kept at the good level or the baseline. |
| Mechanistic crop model | `lib/cropModel.js`: light-use efficiency with Beer's-law interception, temperature and CO₂ response, Q10 maintenance respiration and LAI growth, then harvest index and dry-matter content for fresh yield. Light-use efficiency is calibrated per crop on harvests with measured climate (at least 3); otherwise literature defaults are used. |

API: `GET /energy/overview`, `POST /energy/optimise`, `DELETE /energy/corrections/:gid`, `GET/POST /scenarios`, `POST /scenarios/run`, `DELETE /scenarios/:id`, `GET /crop-model`, `POST /crop-model/calibrate`, `GET /system/cache`.

### Crop vision

`/vision` (sidebar: Crop Vision; needs `ai:read`, `ai:write` to upload or train). Photos (PNG/JPEG ≤ 1 MB, scaled to 640 px in the browser) are segmented per pixel into background, healthy leaf, chlorosis, necrosis and powdery mildew by a small convolutional network run with ONNX Runtime. OpenCV cleans the masks and counts lesions. The result gives canopy cover and the share of each symptom; at or above `vision.alert_pct` it proposes a scouting record.

- **Training is local.** `server/analytics/vision.py` trains in NumPy and writes the ONNX graph itself; a new version goes live only if it beats the active one on mIoU. Label photos with the brush on the page.
- **Synthetic start.** **Generate synthetic training set** draws leaves with painted symptoms so the pipeline can be tested. A model trained on them is marked synthetic and says nothing about real crops.
- **Without Python** (desktop build) PNG photos are analysed by `onnxruntime-node`; training needs Python 3.7 with `server/analytics/pylib`.

API: `GET /vision/overview`, `GET/POST /vision/images`, `GET/DELETE /vision/images/:id`, `POST /vision/images/:id/analyse`, `PUT /vision/images/:id/label`, `POST /vision/images/:id/scouting`, `POST /vision/synthesize`, `POST /vision/train`.

### Trained models (ONNX)

Three models ship as ONNX files in `server/analytics/models/`, each with a JSON card saying what it was trained on and its held-out metrics. They are trained offline in Python (`server/analytics/*.py`, NumPy, hand-written ONNX export checked against ONNX Runtime), run inside the API with onnxruntime-node (desktop build included, no Python needed), and are registered in the model registry (AI Insights → Models; a changed file becomes a new active version). None is trained on field measurements - outputs are labelled model estimates.

| Model | File | Trained on | Held-out result | Used by |
|---|---|---|---|---|
| Leaf-symptom segmentation (CNN) | `leafseg-starter.onnx` | synthetic leaf images | mIoU 0.668 | Crop Vision |
| Harvest yield & date (MLP 24-32-16-2) | `harvest-yield.onnx` | 1,920 batches simulated with the calibrated LUE crop model + 212 demo-database harvests | yield R² 0.93 (MAE 0.68 kg/m²), days R² 0.95 (MAE 5.8 d) | Harvest → Forecast, harvest-ready board |
| Root-zone EC/pH response (MLP) | `fertigation-ec.onnx` | synthetic root-zone mass-balance simulation (24,000 runs) | drain EC MAE 0.079 mS/cm, drain pH MAE 0.032 (R² 0.995) | Fertigation dosing setpoint |

Retrain: `node server/scripts/harvest-sim.js --out X.csv && python server/analytics/harvest.py train --csv X.csv`; `python server/analytics/fertigation.py train` (see the script headers), or Fertigation → Root-zone Model → Retrain (replaces the active model only if it is no worse). Demo data for planning, recipes, treatments, harvests and the site layout: `npm run db:seed-modules` (idempotent; part of `npm run db:seed`).

### Appearance

Settings → Appearance, or the palette button in the top bar: eight colour themes (Ocean, Forest, Lagoon, Violet, Harvest, Ruby, Graphite, Sakura), each with a dark and a light variant; dark, light or follow the system; side navigation left, right, icons only or hidden behind a menu button; module bar with icons, labels or both; compact, comfortable or spacious density; full, wide or centred content; sharp, rounded or extra-round corners; four text sizes. Choices apply at once and are kept on the computer (`localStorage`); dark/light is also saved to the user account.

### Recommended technologies

The libraries are installed and verified (§1). The device-integration libraries, three, leaflet and onnxruntime are used by the code.

| Recommended | Library | Used by the code yet? |
|---|---|---|
| Electron desktop app | electron 22.3.27 | Yes — `client/desktop/` shell, built by `npm run build:desktop` |
| Express | express 4.18.2 | No (built-in router) |
| WebSocket | ws 8.14.2 | No (SSE) |
| MQTT | mqtt 4.3.8 | Yes — `server/src/cps/mqttAdapter.js`. Needs a broker on the site network (none bundled) |
| SQLite / InfluxDB | better-sqlite3 7.6.2, influxdb-client 1.33.2 | No — InfluxDB also needs its server |
| Three.js / R3F | three 0.152.2, @react-three/fiber 8.13.7 | three: yes (digital twin, irrigation 3D view, 3D crop growth; plain three.js for explicit lifecycles). R3F: not used |
| Leaflet map | leaflet 1.9.4, react-leaflet 4.2.1 | leaflet: yes (dashboard site map, irrigation plan), with `CRS.Simple` in metres so no map tiles or internet are needed. react-leaflet: not used |
| OpenCV / ONNX | opencv 4.8.1, onnxruntime (Node 1.14.0, Python 1.14.1) | Yes — the three trained models in `server/analytics/models/` (Crop Vision segmentation, harvest forecast, fertigation root-zone model) |
| NumPy / SciPy | numpy 1.21.6, scipy 1.7.3 | NumPy: yes (vision training). SciPy: no (forecast uses stdlib) |
| Node-RED | node-red 2.2.3 | No — the built-in Automation Studio is the visual rule editor |
| Modbus RTU / RS485 | modbus-serial 8.0.11 (uses serialport 10.5.0) | Yes — `modbusRtuAdapter.js`. Modbus TCP stays on raw sockets in `adapters.js` |
| OPC UA | node-opcua 2.60.0 | Yes — `opcuaAdapter.js` (client) |

### Also not implemented

- Android app (SRS: Java Android)
- Server-to-server replication between sites; a release-signed Android build
- A trained diagnosis model (needs labelled photos of the crops grown here; the pipeline to confirm, export, import, validate and use one is in place) and fruit counting
- Windows code signing (Authenticode) of the installer
- Robotics
- Email notifications

## 6. Control independence

- **Supervisory only.** The CPS engine (`server/src/cps/engine.js`) supervises. It applies threshold rules only in *Automatic* mode, refuses manual commands in *Automatic* mode (irrigation devices excepted) and enforces software interlocks:
  - heater ↔ cooling pad;
  - pump dry-run protection on low or missing tank level;
  - fertigation only while the irrigation pump runs.
- **Software interlocks don't replace hardware interlocks.** Field controllers must implement the same interlocks, plus frost and over-temperature fallbacks, using local setpoints. They must stay in a safe state if communication with this server is lost.
- **The "Irrigation E-Stop" is not an emergency stop.** It aborts runs and switches off pumps and valves through software. It is not a substitute for a hard-wired emergency stop.
- **Offline devices are fenced off.** A device that misses 3 polls is marked offline and raises an alarm. Its last reading is removed, so stale values are never shown as current.
- **Edge devices pull commands.** ESP32/PLC edges fetch their commands (`GET /api/ingest/commands`), so field networks only make outbound connections.

## 7. Layout

```
client/                 everything the user sees
  pages/ components/ lib/ styles/   Next.js UI (static export in the desktop app)
  desktop/              Electron shell (main.js, preload, config template, icon)
  android/              Android field app (Java; offline SQLite copy + sync protocol v1)
server/                 everything that runs behind the API
  src/                  API, CPS engine, adapters, simulator, ONNX inference
  scripts/              init-db, seed, smoke-test (incl. ERP, value chain and ISO 9001 flows), simulators
  analytics/            Python 3.7 trainers (forecast, vision, harvest, fertigation); models/ (ONNX + JSON cards); pylib/ (local pip --target, not in git)
  database/             schema.sql; greenhouse.sql (demo database dump, import with mysql < greenhouse.sql); crop-photos/ (starter crop photos)
  tools/                dev.js (API + UI together), build-desktop.js, build-android.js, merge-modules.js
node_modules/           one shared dependency tree for client and server
data/                   backups/, reports/, logs, tls/ (HTTPS keys), generated JWT secret and backup key (keep private)
```

## 8. Backup and restore

- **Backups** are `mysqldump` files in `data/backups`, each with a `.sha256` file next to it. They are created automatically every day (Settings → General) or on demand.
- **Restore** checks the hash first and takes a safety backup before replacing the database. You must type `RESTORE` to confirm.
- **Copy backups off the machine regularly.** They are only as safe as the disk they sit on.
- **Encryption.** New backups are encrypted with AES-256-GCM (`ghn_<time>.sql.enc`). The key is `GHN_BACKUP_KEY` (64 hex characters) or, if that is not set, a random key created in `data/.backup_key`. Settings → Backup & Restore → **Show backup key** displays it (the view is audited). **Store the key away from this PC**: without it an encrypted backup cannot be restored, also not on a new PC. To restore elsewhere, set `GHN_BACKUP_KEY` to the saved value. A restore first decrypts the whole file to check it, so a wrong key or a damaged file is refused before the database is touched. Turning encryption off writes plain `.sql` dumps; older plain backups stay restorable.

## 9. Connecting field devices

Register the device in **Equipment → Register Device**, choose the protocol, and fill in **Address** and the **point map** (`register_map`, JSON). The map is checked when you save. Then open the device and press **Test connection**: it does one read and stores nothing. After that the engine polls the device every tick (5 s) and stores its values as `measured` (shown as LIVE).

A sensor's `metric` names must match the names the rest of the system uses (`temperature`, `humidity`, `co2`, `light`, `soil_moisture`, `tank_level`, `water_flow`, …) for its values to count toward greenhouse averages, alarm rules and automation.

| Protocol | Address | Point map |
|---|---|---|
| `modbus_tcp` | `host:port` (port defaults to 502) | `{"unit":1,"read":[{"metric":"temperature","register":0,"type":"int16","scale":0.1,"unit":"°C"}],"write":{"type":"coil","address":0}}` |
| `modbus_rtu` | `COM3` / `/dev/ttyUSB0`, or `rtu-tcp://host:port` for an RS485-to-Ethernet gateway in transparent mode | As Modbus TCP, plus `baud` (9600), `parity` (`none`/`even`/`odd`), `data_bits` (8), `stop_bits` (1), `timeout_ms` (1000) |
| `mqtt` | not used | `{"broker":"mqtt://192.168.1.10:1883","max_age_s":60,"read":[{"metric":"temperature","topic":"gh01/z1/th1","json_path":"temp","unit":"°C"}],"write":{"topic":"gh01/fan1/set","payload":"text","values":{"on":"ON","off":"OFF"}}}` |
| `opcua` | not used | `{"endpoint":"opc.tcp://192.168.1.20:4840","security_mode":"None","read":[{"metric":"temperature","node_id":"ns=2;s=GH01.Z1.Temp","unit":"°C"}],"write":{"node_id":"ns=2;s=GH01.Fan1.Cmd","data_type":"Boolean"}}` |
| `http` | not used | none: generate an API key; the device POSTs to `/api/ingest` |

Modbus details:

- `fc`: 3 (holding registers, the default) or 4 (input registers).
- `type`: `uint16` (default), `int16`, `uint32`, `int32` or `float32`.
- `word_order`: `BE` (high word first, the default) or `LE`, for 32-bit values.
- Each value is `raw × scale + offset`.
- `write.type`: `coil` (FC05) or `register` (FC06). A `set` command writes `value / scale`.
- Every device on one serial port or gateway shares one bus, and requests on it are queued. Gateways that convert to Modbus TCP use `modbus_tcp`.

MQTT details:

- `json_path` is a dot path into a JSON payload. Without it the payload must be a plain number (`ON`/`OFF`/`true`/`false` count as 1/0).
- A value older than `max_age_s` is not reported. If no value is fresh, the device goes offline after 3 polls instead of showing a stale value.
- `write.payload` is `text` (the `values` mapping, or the number for `set`) or `json` (`{command, value, device, at}`). Writes use QoS 1 unless `qos` is 0.

OPC UA details:

- `write.data_type`: `Boolean` (default for on/off), `Double` (default for `set`), `Float`, or an integer type.
- `on_value`/`off_value` override what on/off write; `scale` divides `set` values.
- Values whose status is not Good are skipped. If every value is bad, the read fails.

**Credentials and certificates never go in the point map.** Anyone who can view devices can read it. Set them as environment variables (in `.env`) on the server:

| Variable | Purpose |
|---|---|
| `GHN_MQTT_URL` | Default broker when the map has no `broker` |
| `GHN_MQTT_USERNAME`, `GHN_MQTT_PASSWORD` | Broker login |
| `GHN_OPCUA_USERNAME`, `GHN_OPCUA_PASSWORD` | OPC UA user identity (anonymous if unset) |
| `GHN_OPCUA_TRUST_UNKNOWN` | `true` trusts any server certificate. Leave it unset in production and move the server certificate from `data/pki/opcua/rejected` to `data/pki/opcua/trusted/certs` instead |

**Not bundled:** an MQTT broker (install Mosquitto or similar on the site server) and the OPC UA servers (these are your PLCs or SCADA). Without real hardware the adapters have been tested only against the in-process test peers in `server/scripts/adapter-test.js`.
