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
| serialport | 10.5.0 | RS485 / serial (native); USB-serial text lines | load |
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

Any MySQL 5.6+ or MariaDB server works. The application uses the XAMPP MariaDB on **port 3306**, database **`greenhouse`**, loaded from `server/database/greenhouse.sql`:

```bat
C:\xampp\mysql\bin\mysql.exe -u root -p < server\database\greenhouse.sql
```

Use the `mysql` command line for this. XAMPP allows 1 MB per statement (`max_allowed_packet=1M`) and the crop-photo rows are about 0.5 MB each; Navicat's "Execute SQL File" sends several statements at once, goes over the limit and loses the connection (thousands of follow-on errors). To use Navicat anyway, first run `SET GLOBAL max_allowed_packet = 67108864;`, reconnect, and untick "Run multiple queries in each execution".

The tests (`npm test`, the endpoint sweep, `npm run test:restore`) run against a separate project-local MariaDB instance on **port 3310**, with its data in `.dbdata/`, so they never touch the application database:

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
npm run db:seed-usage :: with the API running on the freshly seeded demo database (--port=): DEMO use of the system through the API, so that
                       journals, budgets, requisitions, recalls, training, incidents, sync, replication, reports, backups etc. are not empty
```

## 3. Run

```bat
npm run dev         :: API on :4100 and UI on :3100 together (server/tools/dev.js)
npm run backend     :: API only
npm run serve       :: API under the supervisor: restarted automatically after a crash or hang (server/tools/supervise.js)
npm run frontend    :: UI only (next dev)
npm run build       :: production build of the UI, then:  npm start
npm run typecheck   :: tsc --noEmit for the UI
npm test            :: backend smoke test (930 checks against a running API; add --slow for the disconnect/recovery test)
npm run test:restore :: backup -> change -> restore -> verify against a running API (replaces the database: test systems only)
npm run test:load   :: read-only load test, default 25 users for 30 s (--users= --seconds=), against the SRS 8.1 response targets
npm run test:adapters :: Modbus TCP/RTU, MQTT, OPC UA and serial-line adapters against in-process test peers (no database)
npm run test:unit   :: unit tests (75): Modbus codec, tokens and passwords, signed manifests, report schedules and datasets, router, metrics, sensor fault rules, file import (CSV, JSON, XML), worker pool, supervisor restart (no database)
```

### Verification (16 December 2026)

After the completion pass below, on a freshly created and seeded database:

| Check | Result |
|---|---|
| `npm test` smoke test (all earlier checks plus the completion pass) | 930 / 930 passed |
| `npm run test:unit` | 75 / 75 passed |
| `npm run test:adapters` | 46 / 46 passed |
| Endpoint sweep: every GET route (298) as admin, as viewer and without a token | 876 / 876 passed |
| `npm run test:restore`: backup, two changes, refusals (no confirmation, unknown file, copy with one byte changed), restore in 32 s, changes gone, record counts equal, sign-in and health after the restore, restore in the audit log | 15 / 15 passed |
| `npm run test:load`, 25 users for 30 s, no think time, engine polling meanwhile | 6,303 requests, 209 req/s, no errors; 95th percentile within target on all 12 endpoints (dashboards 2 s, ordinary queries 500 ms) |
| `npm run typecheck` | no errors |

The first load run failed: the executive dashboard needed 5-6 s at the 95th percentile with 25 users (0.5 s alone). It is now shared for 15 s per permission set and site (any write invalidates it), which also raised the throughput from 74 to 209 requests per second. The pass also found that the API never enforced the maximum of integer fields (for example scouting severity 0-4 accepted 9); fixed in `lib/resource.js` for every route.

### Verification (15 December 2026)

After the SRS v1.0 steps 1–5, the image-model tasks and two-way replication between sites, each on a freshly created and seeded database:

| Check | Result |
|---|---|
| `npm test` smoke test, including roles, farm level, ledger, recalls, training and safety, encrypted backups, PDF reports, HTTPS, device sync, image diagnosis, maturity and counting models, two-way replication between sites, signed updates, multiple currencies, budgets, cash flow, greenhouse profitability, purchase requisitions, packing, cold rooms, shipments, food safety records, stock locations, lots and expiry, transfers, stock counts, greenhouse beds and plantings, crop work, greenhouse history, crop rotation, crop library, day/night climate strategy, irrigation performance, fertilizer composition, stock-solution preparation, nutrient analyses, nutrient-use efficiency, soil tests, drain checks, substrate replacement, energy by end use, solar and battery balance, peak demand, energy cost allocation, efficiency and forecast, executive dashboard, greenhouse performance, labour productivity, period summary, custom and scheduled reports, JSON and XML export, API reference, performance metrics, WebSocket channel, settings history and rollback, sensor health and test faults, CSV/XLSX import of master data and sensor history, site clocks, device communication log, IP camera capture, weed / plant identification / fruit size / plant height models, disease progression | 810 / 810 passed |
| `npm run test:adapters` (now with the USB-serial line adapter) | 46 / 46 passed |
| `npm run test:unit` | 61 / 61 passed |
| Endpoint sweep: every GET route (280) as admin, as viewer and without a token | 822 / 822 passed |
| Replication between two servers with separate certificate authorities: full copy, a change made while the head office was down sent when it came back, head-office figures from the copy equal the site's own; scheduled run every minute; changes from the head office (a crop note, a new supplier, later deleted) applied at the site and back in the head office's copy in the same run, and a customer the site had changed in the meantime reported as a conflict with the site's value kept | as expected |
| Signing: installers and executables signed (Authenticode, SHA-256) with a self-signed test certificate | as expected |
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

**Code signing (Authenticode).** Set `GHN_SIGN_PFX` (a code-signing certificate as .pfx) and `GHN_SIGN_PASSWORD` before `npm run build:desktop` to sign every executable and the installers with SHA-256 (the bundled `node.exe` is re-signed with the same certificate). Add `GHN_SIGN_TIMESTAMP=<RFC 3161 server URL>` to timestamp the signatures (needs internet while building); without a timestamp the signatures stop being valid when the certificate expires. Windows SmartScreen only recognises the publisher with a certificate from a public certification authority, which has to be bought by whoever distributes the software. `GHN_RELEASE_KEY` additionally writes the signed `RELEASE-MANIFEST.json` for offline updates.

How the desktop app works:

- The app starts its own API (bundled Node 12) and loads the UI from the same port (`GHN_API_PORT`, default 48620, so it does not collide with the development API on 4100). If a Greenhouse IIMS server for the same database already serves the UI on that port, the app connects to it; an API-only server on the same database (e.g. `npm run dev`) must be stopped first, so that only one CPS engine runs.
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
| 1 | Dashboard | ✅ | `/` — Operations view (KPIs, digital twin, live environment, irrigation progress, events) and Executive view (farms, greenhouses, crop cycles, climate, water and nutrients, production, harvest forecast, AI crop health, equipment, energy, finance) |
| 2 | Greenhouse Management | ✅ | `/greenhouse`, Settings → Facilities (greenhouses, zones) |
| 3 | Production Planning | ✅ | `/planning` — annual/seasonal plans (draft → approved → active → closed) with plan lines per crop, greenhouse and zone; capacity check, then production orders generated from the lines (`production_orders.plan_line_id`); ordered / completed / harvested progress per line and plan; season timeline per greenhouse. Orders and the 6-week timeline stay on `/production`, `/production-orders` |
| 4 | Production Daily | ✅ | `/operations` — daily work orders, execution tracking, labour hours |
| 5 | Cultivation Process | ✅ | Growth stages per crop; batch stage events from seed to dispatch |
| 6 | Crop Management | ✅ | `/crops` — crops, varieties, stages, climate profiles |
| 7 | Greenhouse Map | ✅ | `/site-map` — to-scale 2D SVG site plan (rotated greenhouses with zones, grid, scale bar, north arrow), live layers (temperature, humidity, CO₂, alarms, crops & batches, control mode), hover values, click to the greenhouse and its 3D twin; edit mode to drag / rotate greenhouses and save `site_x_m`, `site_y_m`, `site_rotation_deg` (audited) |
| 8 | Resource Allocation | ✅ | Employee assignment and material issue against orders/batches, and capacity planning (`/planning` → Capacity): area per greenhouse and zone per week (growing batches, open orders, unordered plan lines) and labour hours per week (scheduled tasks + estimates from recorded labour history) against available hours, with over-allocation warnings before orders are generated. Labour rates without history use stated default assumptions (editable) |
| 9 | Irrigation Management | ✅ | `/irrigation` — plans, runs, water and nutrient consumption |
| 10 | Fertilizer Management | ✅ | `/fertigation` → Fertilizer Recipes: recipes per crop and stage (target EC/pH, tolerance, A:B ratio, stock concentration, acid) with stock-tank items from inventory materials, cost per m³; irrigation plans link a recipe and each run books the fertilizer it used against inventory |
| 11 | Pest & Disease | ✅ | `/pests` — scouting log, climate-based risk, Crop Vision symptom detection, and treatment / spray records (chemical, biological, cultural, mechanical) with product stock booked from inventory, re-entry and pre-harvest intervals (REI/PHI board; a harvest inside a PHI is refused unless overridden with an audited reason) and efficacy from scouting before vs after; disease progression per greenhouse and pest (Progression tab, see below) |
| 12 | Harvest Management | ✅ | `/harvest` — harvest-ready board with PHI/REI status, partial harvests per batch (kg, grade, crew, labour hours, destination) rolled up into the batch, harvest log, yield per m² and grade charts, and a yield and harvest-date forecast from a trained ONNX model (see Trained models) |
| 13 | Quality Control | ✅ | `/quality` — inspections judged against standards; failed inspections open an NCR; CAPA |
| 14 | Equipment Management | ✅ | `/equipment`, `/maintenance` — devices, work orders, PM plans, calibration |
| 15 | Energy Management | ✅ | `/energy` — consumption by end use, solar and battery, peak demand, cost allocation to greenhouses and batches, efficiency and forecast, time-of-use tariff, energy optimiser, scenarios (see Energy, scenarios and crop models below). No fuel metering |
| 16 | Traceability | ✅ | `/batches` — backward and forward trace, lot search, QR labels |
| 17 | Reports | ✅ | `/reports` — 13 report types including the period summary written from the data, custom reports with schedules, XLSX/CSV/PDF/JSON/XML, EN/ZH, preview |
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
| 10 | Crop Growth (image) | ✅ | Thermal-time growth model with a 3D view, and canopy cover from photos (`/vision`, ONNX Runtime + OpenCV). Plant height and fruit size from photos are model slots that need locally trained models (Package I). See Crop vision below |
| 11 | Yield Simulation | ✅ | Learned yield model with retraining and self-learning, and a mechanistic light-use-efficiency crop model (see below). Statistical trend forecast still in Analytics |
| 12 | Disease Detection | ✅ | Climate-based pest and disease risk with a scouting log, and leaf-symptom segmentation of photos (chlorosis, necrosis, powdery) with a locally trained ONNX model. The model is trained on synthetic images until real labelled photos exist |
| 13 | Energy Optimization | ✅ | Optimiser picks setpoints inside the crop-stage ranges, the light window and CO₂ level for the lowest cost minus crop value, keeping temperature compliance. Preview or apply as 26 h corrections |
| 14 | Devices & Integration | ✅ | Simulated, Modbus TCP, Modbus RTU (RS485 serial port or transparent RS485-to-Ethernet gateway), MQTT, OPC UA, HTTP push for ESP32 with per-device keys. "Test connection" button on each field device. See §9. Text-line instruments on USB or RS232 (`serial`, key=value, JSON or CSV lines, polled or streaming) |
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
| 2 | Purchasing | ✅ | `/purchasing` — purchase orders draft → ordered → partial/received → closed. Goods receipts post stock receipts in Inventory (lot, expiry date, receiving location, supplier, unit cost) with a 10% over-delivery tolerance. Reorder suggestions from minimum stock net of open orders. Supplier bill for the received value |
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
| General ledger (SRS 3.15) | Finance → General Ledger | Chart of accounts (23 default accounts), double-entry journals, trial balance, account ledgers, income statement and balance-sheet check. "Post operations" turns invoices, payments, expenses and approved or paid payroll into journals once each; automatic journals are locked, manual journals can be voided with a reason. Material issues are not posted, so the management P&L can differ from the ledger. |
| Multiple currencies (SRS 8.4) | Finance → Currencies | One base currency for the ledger, reports, stock values and credit limits (CNY by default; it can be changed only before any foreign document or rate exists). 36 ISO currencies, activated as needed; exchange rates entered by day (1 unit = ? base). Sales and purchase orders, invoices and expenses can be in any active currency (customers and suppliers have a default); each document keeps the rate of its date, and a document without a rate on or before its date is refused. A payment takes the rate of its day or the bank's actual rate: the ledger books the bank at that rate, the receivable or payable at the invoice rate and the difference to 4950 Exchange gains and losses, which the P&L also shows. Goods receipts value stock at the order price × the order's rate. |
| Budgets (SRS 3.15) | Finance → Budgets | Yearly budgets with monthly amounts per revenue or expense account, for the whole farm or per greenhouse (one or the other for each account). A draft can be filled from a year's posted actuals plus a percentage. Approval (finance:approve) locks it; it can be reopened or closed. The comparison takes actuals from the posted ledger: budget, actual and variance to date (positive = favourable), share of the year's budget used, net result by month, the expense accounts most over budget, and posted accounts that have no budget. |
| Cash-flow statement (SRS 3.15) | Finance → Cash Flow | Direct method over the chosen period: receipts from customers, payments to suppliers, operating expenses and net wages paid, in the base currency, by month with a cumulative line, by payment method and by expense category. The bank account 1000 of the posted ledger is shown beside it. Asset purchases, loans, capital and tax remittances are not recorded in the system, so investing and financing activities are empty. |
| Greenhouse profitability (SRS 3.15) | Finance → Profitability → By greenhouse | For the chosen period, per greenhouse: invoiced revenue traced through the order lines to the batch's greenhouse, materials issued, task labour, metered electricity, heating and water, expenses booked to it, contribution, overhead shared by floor area (expenses without a greenhouse and payroll not costed through task hours), profit, margin, profit per m² and cost per kg harvested. Revenue that cannot be traced (lines without a batch, manual invoices) is shown separately, not guessed. |
| Purchase requisitions (SRS 3.16) | Purchasing → Requisitions, Inventory → Requisitions | Anyone who handles stock asks for materials (PR-YYYY-NNNN) with quantity, estimated price, supplier and need date. A purchasing approver other than the requester approves or rejects (a reason is required); a rejected request can be edited and submitted again. An approved request becomes draft purchase orders, one per supplier (the line's or the material's usual one), priced at the estimate or the last cost and converted to the supplier's currency; each line keeps a link to its order. |
| Packing and cold storage (SRS 3.16) | Production → Packing & Logistics → Packing & Stock, Cold Rooms | Harvest recorded in the last 30 days is packed into lots (LOT-YYMMDD-NNN) of one grade and pack format; a batch cannot be packed beyond its recorded harvest, each pack takes its packaging material from stock, and the best-before date follows the format's shelf life. Lots are stored in cold rooms, moved between them or discarded with a reason. Each cold room has temperature and humidity limits and a capacity; a temperature check outside the limits needs a note on what was done and raises an alarm, the next check within them clears it. The room's log shows the readings against its limits and the share within them. |
| Dispatch and distribution (SRS 3.16) | Production → Packing & Logistics → Shipments, Vehicles | Shipments (SHP-YYYY-NNNN) for a customer or a confirmed sales order carry lots, vehicle, driver, distance and freight. Planned → loaded (the packs leave their lots) → in transit → delivered with the receiver and arrival temperature, or cancelled (loaded packs go back). Packs on a planned shipment are held for it. Loading reports chilled stock on a vehicle without refrigeration, a load temperature above the store's limit and lots past their best-before date. Tracking updates record place and temperature on the road; every step is written to the batches' history, and delivering the shipment of a confirmed order delivers the order. |
| Food safety records (SRS 3.17) | Quality → Food Safety | Hygiene swabs, sanitation, water and residue tests, pest control, hand washing, foreign body, allergen and audit checks (FS-YYYY-NNNN) with value, limit and result. A failed check needs the corrective action taken and is written to the batch's history. Someone other than the person who made the record verifies it, after which it is locked. Summary over 90 days: pass rate, open failures, records awaiting verification and cold-chain compliance from the cold-room log. |
| Stock locations and lots (SRS 3.16) | Inventory → Stock, Lots & Expiry, Locations | Stock is held per location (warehouse, store, chemical store, cold room, greenhouse store, workshop, vehicle) and per lot with its own expiry date. Each material has a home location; receipts go there unless another location is chosen. Issues take the lot that expires first (FEFO) unless a lot or location is named, and a short issue is refused when it is restricted to one place. The stock card shows every lot by location and its movements. Expired and soon-to-expire lots are flagged and can be written off with a reason. |
| Stock transfers and counts (SRS 3.16) | Inventory → Transfers, Stock Counts | A transfer (TRF-YYYY-NNNN) moves one or more lots between locations without changing the total. A stock count (SC-YYYY-NNNN) takes a snapshot of one location, which may have only one open count; counters enter quantities, add items found that were not on the sheet, and post once every line is counted. Differences are booked as adjustments against the snapshot, and the difference value is recorded. |
| Greenhouse layout and beds (SRS 3.1) | Greenhouse → Layout & Beds, Structure | Zones have a position on the greenhouse floor; beds, benches, gutters and channels inside them have size, position, substrate and plant capacity, and can be generated across a zone from a bed pitch and width. The floor plan colours each bed by the crop growing in it and shows free and out-of-service beds; a bed shows its batch, days since planting and its history. The structure tab holds construction (covering, frame, year built, gutter and ridge height), heating and cooling, plant capacity, zones and installed equipment. |
| Greenhouse history (SRS 3.1) | Greenhouse → History | One timeline per greenhouse: its own logbook (construction, renovation, repairs, inspections, cleaning, disinfection, incidents, with cost), batches started and completed, plantings and transplants, crop work, harvests, scouting, treatments, maintenance of its devices, major alarms and control-mode changes, filtered by type and period. |
| Plantings and crop work (SRS 3.2) | Batches → trace → Beds, Crop work; Crops → Crop Work | A batch is planted, sown or transplanted into free beds; transplanting closes the old beds and moves the batch. Completing the batch (or its final harvest) ends its plantings. Pruning, training, pollination, deleafing, topping, thinning, staking, disbudding and spacing are recorded per batch and bed with plants, hours and who did it, and appear in the batch timeline. |
| Crop rotation, succession and performance (SRS 3.2) | Crops → Rotation, Performance | Crops carry their botanical family and a rotation gap for soil. Planting the same family in a soil bed inside the gap returns a warning, and plan checks warn about it for the zone (substrate beds are not checked). The succession chart shows past, current and planned crops per bed with conflicts outlined. Performance compares completed batches by crop and variety: yield per m², cycle against plan, grade A share, climate compliance, pest pressure and crop-work hours. |
| Crop library (SRS 3.2) | Crops → Crop Library | 48 common greenhouse vegetables, fruits, herbs, cut flowers, ornamentals and specialty crops with family and typical temperature, humidity, EC and cycle ranges. Selected crops are added to the crop list with a note that the values need local review. |
| Day/night climate strategy (SRS 3.3) | Climate Control → Day / Night Strategy | Per greenhouse: when day and night start, a ramp between them, temperature offsets for day and night, a night humidity offset and CO₂ by day only. The offsets apply on top of the crop-stage target and its disease-risk corrections; the active period is shown with the target, and switching period is not logged as a target change. |
| Irrigation performance (SRS 3.4) | Irrigation → Performance; Settings → zones | Each zone has an irrigation method (drip, sprinkler, misting, ebb and flow, NFT, deep water, manual). Per zone over the chosen period: runs completed, aborted and skipped, planned against delivered water, water per m² per day and per kg harvested. Completed runs more than ±25 % from plan (setting `irrigation.deviation_pct`) and aborted runs are listed with what to check. |
| Fertilizer composition and recipe content (SRS 3.5) | Fertigation → Fertilizers | Each fertilizer has its N (nitrate, ammonium), P, K, Ca, Mg, S and micronutrient content in % and, for liquids, its density; common products are filled in from typical labels. For a recipe the supply solution is worked out in mg/L per element from tanks A and B and the stock dilution, with total N, ammonium share and K:Ca. Calcium in the same tank as sulfate or phosphate is warned about. |
| Stock-solution preparation (SRS 3.5) | Fertigation → Solution Prep | A mix record (FM-YYYY-NNNN) for one tank of a recipe: volume, time, who mixed it, stock EC/pH and, per product, the amount weighed and the lot used (lots offered first-expiry-first, expired lots marked). Fertilizer stock is still booked by the dosed runs, so a mix does not book it again. |
| Nutrient analyses (SRS 3.5) | Fertigation → Nutrient Analysis | Lab results (NA-YYYY-NNNN) for supply, drain, substrate extract, source water or leaf tissue: EC, pH and 15 elements. Supply is compared with the recipe content (80–130 %), drain with 60–200 %, leaf tissue with general sufficiency ranges, source water with Na, Cl and EC limits. A low result raises a deficiency alert; a high one an excess notice. |
| Nutrient- and water-use efficiency (SRS 3.5) | Fertigation → Efficiency | Per greenhouse over the period: kg of N, P, K, Ca and Mg applied (dosed stock litres × recipe content), water, harvest, kg yield per kg N, g N per kg and litres of water per kg. Runs with fixed A/B volumes and no recipe count as water only. |
| Substrate and root zone (SRS 3.6) | Substrate & Root Zone | Root zone per zone: growing media in its beds and their age against service life, latest drain check with drain % and EC rise, latest soil test and the live root-zone sensors. Drain checks flag drain below 20 % or above 40 %, drain EC more than 1.0 above supply (salinity alert), pH drift and root temperature (limits in settings `substrate.*`). Soil tests (ST-YYYY-NNNN) flag pH, salinity (ECe), organic matter, sodium, P and K; a saline result raises an alert. Growing media catalogue (water-holding capacity, air-filled porosity, service life, cost); replacing the medium of free beds records the history and resets their age. |
| Energy by end use (SRS 3.14) | Energy → Consumption | The control engine meters every actuator and books its kWh each hour to heating, cooling, lighting, water pumping, air handling and screens, or base load (`energy_use_hourly`). Totals, the daily mix, the average day by hour and each greenhouse with kWh per m² and cost at tariff; CO₂ from the grid factor. |
| Solar and battery (SRS 3.14) | Energy → Solar & Battery | PV arrays (kWp, tilt, azimuth, performance ratio) and batteries (capacity, power, minimum SoC, efficiency, warranty cycles) are registered here. Without an inverter or battery feed, each closed hour is modelled: PV from the sun position at the site and a daily cloud factor, the battery charged from PV surplus or, in the cheapest tariff band, from the grid (`energy.battery_grid_charge`), and discharged to keep import under the peak limit or in the dearest band. The hourly site balance (`energy_site_hourly`) holds load, PV, charge, discharge, import, export, SoC and net cost. |
| Peak demand (SRS 3.14) | Energy → Peak Demand | Daily import and load peaks against `energy.peak_limit_kw`, hours over the limit, the monthly demand charge (`energy.demand_charge_per_kw`) and the highest hours with their solar and battery cover, heating share and the greenhouses that drew the most. An hour over the limit logs an energy event. |
| Energy cost allocation (SRS 3.14) | Energy → Cost Allocation | Each greenhouse pays the site's net cost of every hour (import at tariff less export at `energy.export_price`) in proportion to its kWh, plus the demand charge in proportion to its load in the month's peak hour. Batches carry their greenhouse's cost by bed area × days; empty beds stay unallocated. |
| Energy efficiency and forecast (SRS 3.14) | Energy → Efficiency & Forecast | kWh per m² per day, kWh per kg harvested, heating and lighting share and heating kWh per degree-day per m² (base `energy.hdd_base_c`), best greenhouse marked. The forecast fits daily kWh on heating degree-days from the outdoor model and reports R², the error on the last 14 days held out, and 1–31 days ahead with a 95 % band and cost. |
| Executive dashboard (SRS 9.1, 9.2) | Dashboard → Executive | One screen for management, month to date against the same days of last month: farms, sites and greenhouses, active crop cycles by crop, climate now and stress hours, water and nutrient use, production orders and tasks, the yield model's harvest forecast for 6 weeks, AI pest and disease risk per greenhouse, devices online, work orders and alarms, energy and its net cost, revenue and profit. Each part comes from its own module and is left out for a user without that permission (finance needs `finance:read`). |
| Greenhouse performance (SRS 3.19) | Analytics → Greenhouse Performance | Per greenhouse over the period: harvest and its change, kg/m², grade A share, water and energy per kg, climate stress hours, alarms, pest findings, kg per labour hour and, with finance access, profit per m² and cost per kg. The best value of each measure is marked; the score is the average rank (100 = best in every measure). |
| Labour productivity (SRS 3.19) | Analytics → Labour Productivity | Attendance, overtime, task hours and on-time share, harvest kg with the crew rate per person-hour, utilisation (task and harvest hours / attendance) and labour cost per kg, per employee, per task type and per week. |
| Period summary (SRS 3.19) | Reports → Period Summary | A report written from the data: change against the previous period, greenhouse ranking, days 3 standard deviations from a greenhouse's own average, alarms, energy, labour, finance, today's pest risk and the harvest outlook, each finding with its figure and an assessment. Fixed rules and statistics; no language model. |
| Custom and scheduled reports (SRS 3.19) | Reports → Custom & Scheduled | Choose one of 13 datasets (harvests, batches, resources, climate, irrigation, energy, tasks, materials, quality, scouting, alarms, maintenance, invoices), a list of columns or groups (dates by day, week or month) with totals, filters and a sort; preview, save, run for any period, or schedule daily, weekly or monthly. Scheduled reports are written by the server for the last complete period as the template's owner. Only listed columns can be chosen and every filter value is a bound parameter; datasets follow the user's permissions. |
| Data exchange (SRS 10.2) | Reports → Generate, Custom & Scheduled | XLSX, CSV, PDF, JSON (all sheets with the report information) and XML (`<report>`, `<sheet>`, `<row>`, `<field>`). |
| PDF reports (SRS 10.2) | Reports → Generate → PDF | The report is laid out as HTML and printed by the Edge or Chrome already on the PC (headless, offline). Without one, choose XLSX or CSV, or set `GHN_PDF_BROWSER`. |
| Encrypted backups (SRS 8.3) | Settings → Backup & Restore | New backups are AES-256-GCM files (`.sql.enc`); see section 8. |
| API reference (SRS 8.5, 10.1) | Settings → Platform → API Reference; `GET /api/openapi.json` | OpenAPI 3.0 generated from the running router: all 720 operations in 13 modules, path parameters, whether a call needs sign-in and the permission it checks, a summary from the comment above the route in its source file (or a generated one). Searchable, filterable by module and downloadable; served by the server itself, nothing online. |
| WebSocket live channel (SRS 10.1) | Settings → Platform → Live Channels; `ws://<server>/api/ws` | The same live events as the Server-Sent Events stream (tick every 5 s, alarm, device, irrigation, event) over one socket for SCADA screens, wall displays and other programs. Sign-in with the access token as subprotocol (`ghn.v1` + `bearer.<token>`) or `?token=`; messages `subscribe`, `unsubscribe`, `ping`, `snapshot`. Bad tokens are refused with 401, sessions are re-checked every minute (revoked or disabled users are closed), at most 200 clients, slow readers are skipped rather than queued. Also on the HTTPS port as `wss://`. |
| Performance monitoring (SRS 8.1) | Settings → Platform → Performance | Per route pattern: calls, p50, p95, p99 and maximum response time over its last 500 calls, server errors and calls over 1 s; requests and average time per minute for the last hour; event-loop delay, memory, database round trip, CPS tick time and live-channel clients. Measured in the server, nothing sent out. |
| Versioned settings and rollback (SRS 8.5) | Settings → Platform → Settings History | Every save of the system or planning settings is a numbered change with the old and new value of each key that really changed, who and when. Undo puts back one change; Restore puts every setting changed since a change back to how it was just before it (keys that did not exist yet are removed so the default applies). The preview shows each value before and after; a rollback is itself a change and can be undone. Values pass the same checks as a normal save. |
| Sensor fault detection (SRS IOT-011) | Equipment → Sensor Health | Each reading of temperature, humidity, CO₂, soil moisture, root and outdoor temperature, drain EC/pH and snow load is checked over the last 15 minutes: a value frozen for 8+ minutes (stuck), a jump larger than the greenhouse can change between two readings (spike), large reading-to-reading scatter (noisy) and a 10-minute mean that differs from the other sensors of that metric in the same greenhouse (disagrees). A fault opens a minor alarm with advice, which clears itself when the sensor recovers. Out-of-range values (valid ranges) and offline devices (communication watchdog) were already handled. Simulated sensors take test faults (stuck, drift, spike, noise) to try it. Limits are engineering defaults, listed in the response. |
| Local file import (SRS 10.1) | Settings → Platform → Data Import | Crops, varieties, suppliers, material categories, materials, departments, employees, customers, climate profiles, packaging types, stock locations, vehicles and growing media from CSV, XLSX, JSON or XML, plus sensor history. Columns are matched by name and `<x>_code` columns are looked up (category_code, crop_code, supplier_code …). Check file shows every row as new, update, skipped (code exists) or error with the reason, before anything is saved; import saves each row through the same API checks, permissions and audit log as the screen. Existing codes are skipped or updated. Sensor history is stored with source `imported`, never as live data. A template CSV per target. At most 5000 rows and 1.5 MB per file. |
| USB serial instruments (SRS 10.1) | Equipment → Register Device → protocol `serial` | Text-line devices on a COM port: polled (`poll` command) or streaming, key=value, JSON or CSV lines, text commands for actuators. See §9. |
| Automatic recovery (SRS 8.2) | `npm run serve`; desktop app | The supervisor restarts the API when it exits (waiting 2, 4 … 60 s) or hangs (three failed health checks 30 s apart), logs to `data/logs/supervisor.log`, and its restart count shows under Performance. The desktop app restarts its server by itself up to 5 times in 10 minutes before asking the user. Field controllers keep running meanwhile. |
| Site time zones (SRS 10.1) | Settings → Light, Energy & Vision → Site Clocks | Each site has an IANA time zone (checked when saved). With **Time-of-day control follows: Site clock** (`control.clock = site`) the lighting window, day/night strategy, daily light integral and irrigation start times of each greenhouse run on its site's clock, and irrigation runs are filed on the site's date; the default `server` keeps the server clock. The panel shows every greenhouse's site time and warns when a site is in another zone than the server while the server clock is used. Daily reports and totals still use the server's date. |
| Device communication log (SRS 10.1) | Equipment → device → Communication | The last 100 reads, writes (commands) and pushes of each device with time, result, response time in ms, the values read or the command sent, and the error text; counts of successes and failures and the average time. Kept in server memory, so it starts empty after a restart. |
| IP camera capture (SRS 10.1) | Equipment → Register Device → protocol `camera` | The server fetches still images from a camera's snapshot URL on the local network, on a schedule (`interval_min`, optionally only between `hours`) or with **Capture now**, and stores them as Crop Vision photos (source *camera*, linked to the camera, analysed by the leaf-symptom model). **Test connection** shows one frame without storing it. Three failed captures in a row mark the camera offline and raise a minor alarm. Each capture is in the communication log. |

Verified on a freshly created and seeded database: `npm test` 343 / 343 (the 293 earlier checks plus 50 for these features), an encrypted backup restored end to end, a tampered encrypted backup refused, and a Chinese PDF report rendered.

### SRS v1.0 step 2: HTTPS and offline sync (15 December 2026)

**HTTPS on the local network (SRS 8.3).** The API also listens on HTTPS, by default on the API port + 1 (desktop: 48621). On first start it creates a private certificate authority in `data/tls` (10 years) and a server certificate signed by it for localhost, the host name, `<host>.local`, 127.0.0.1, every LAN IPv4 address and anything in `GHN_TLS_HOSTS`. Install the CA certificate once on each client (Settings → Network & Sync → Download CA certificate; check the fingerprint shown there). The server certificate is reissued automatically, with the same CA, when the PC gets a new address or it nears expiry, so clients keep trusting it. Plain HTTP stays open for existing clients and field devices; when every client uses HTTPS, set `GHN_HTTP_LAN=off` so HTTP answers only on the PC itself. Keep `data/tls` private: it holds the private keys and is not part of database backups.

**Offline synchronisation (SRS 3.20), protocol v1.** For edge PCs and other offline field devices. Triggers on 16 tables write a change log; its sequence number is the data version.

| Step | Call | Notes |
|---|---|---|
| Register | `POST /api/sync/devices` | Signed in as a user; the device sends `X-Device-Id` on every sync call. A revoked device is refused. |
| First load | `GET /api/sync/snapshot?table=&after_id=` | Table by table in id order; keep `seq` from the first page. |
| Incremental | `GET /api/sync/pull?since=seq` | Latest version of each changed row, or a delete. `410` means take a new snapshot (log pruned after 90 days, or the server was restored from a backup). |
| Send changes | `POST /api/sync/push` | Offline changes as API calls, each with a `client_uid` (a retry is answered from the inbox, never applied twice). Updates carry `base_seq`; if someone else changed the row since, the update becomes a conflict. |
| Resolve | Settings → Network & Sync | An administrator applies the device change or keeps the server version; both versions are shown side by side. |

Pushed changes run through the normal API under the user's own account: the same permissions, validation, pre-harvest checks and audit log as online. Only field work can be pushed (tasks, scouting, attendance, harvest records, batch events, inspections); equipment commands and control modes never sync, so a device that was offline can never replay an actuator command. Pay rates, phone numbers and unit costs are never sent to devices.

Verified on a freshly created and seeded database: `npm test` 375 / 375 (32 new checks), including an HTTPS request verified against the CA, a client without the CA refused, conflict detection and both resolutions, idempotent retries, permission checks on pushes, delete propagation and device revocation.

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

### SRS 3.8: maturity, quality grade and counting from photos (15 December 2026)

The diagnosis pipeline now serves six image tasks with the same rules (SRS 3.8): **diagnosis**, **maturity** (unripe, breaker, turning, ripe, overripe; "ready to harvest" when a ripe result is certain), **quality grade** (A, B, C, rejected) and **fruit, flower and plant counts**. Crop Vision → **Image models** has one tab per task.

| | Classification tasks (diagnosis, maturity, grade) | Counting tasks (fruit, flower, plant) |
|---|---|---|
| Confirm on a photo | Pick the label seen on the plant | Count by hand and enter the whole number |
| Model card | `kind` = the task, one probability per label | `kind` = the task, `output` = `count` (one value) or `density` (map whose sum is the count) |
| Local validation | Accuracy, precision, recall, confusion matrix; needs `ai.diagnosis_min_accuracy` | Mean error, mean percentage error and bias against the hand counts; needs a percentage error ≤ `ai.count_max_mape` (20 %) |
| Result | Top label and alternatives, "uncertain" flag | Count with the validated mean error (± MAE) |

Each task keeps its own confirmed values, models and active model; confirming a count does not touch the diagnosis label. Packages, publishers, signatures, the activation gate and the override are shared with diagnosis. `model-package.js test-model --task maturity|fruit_count` builds TEST-ONLY packages for checking the pipeline. API: `/image-models/tasks`, `/image-models/:task/{overview,images,export}`, `/image-models/:task/images/:id/{run,confirm}`. **No trained model ships for any task.** Verified on a freshly created and seeded database: `npm test` 435 / 435 (21 new checks).

### Package I: weeds, plant identification, fruit size and plant height (15 December 2026)

Four more image tasks use the same governed slots as the six above (SRS 3.8): signed packages from trusted publishers, ground truth confirmed on site, local validation before activation, and results that only suggest. As before, **no model ships**: each needs photos of the crops grown here.

| Task | Type | Confirmed on a photo | What the result adds |
|---|---|---|---|
| Weed cover | classification | none, low (under 5 % of the ground), medium (5-25 %), high (over 25 %) | Advice to scout the bed and paths before hand weeding or a treatment |
| Plant identification | classification | the crop from the crop catalogue, a weed, or not identified | When the photo belongs to a batch and the result is certain, a crop other than the batch's is flagged as a possible mix-up at sowing or transplanting |
| Fruit size (diameter) | measurement, mm (1-500) | the diameter measured by hand | Value with the mean error from local validation, the card's photo instructions (`capture`, e.g. distance or a reference marker), and an "implausible value" flag outside the range |
| Plant height | measurement, cm (0.5-1500) | the height measured by hand | As fruit size |

Measurement models declare `output: "value"` and the task's `unit` in their card (a package with another unit is refused). Local validation reports the mean error in the unit, the percentage error and the bias, and needs a percentage error ≤ `ai.measure_max_mape` (10 %). The training-set export writes `labels.csv` with a `value_mm` or `value_cm` column. `model-package.js test-model --task weed|plant_id|fruit_size|plant_height` builds TEST-ONLY packages (colour rules, marked as tests everywhere) for checking the pipeline.

### Completion pass against the SRS (16 December 2026)

Software gaps found by an audit of the SRS, closed without hardware. Each has smoke checks; the numbers in brackets are SRS references.

| Area | What was added |
|---|---|
| Dosing safety (3.6) | Fertigation stops itself (safe stop) when the supply EC passes the recipe maximum + `fert.ec_cutoff_margin` (1.5 mS/cm), the pH stays below target - `fert.ph_low_margin` (1.0) for `fert.ph_low_delay_s` (20 s), a run uses more than `fert.max_stock_l_run` (60 L) of stock or `fert.max_acid_l_run` (5 L) of acid, the dose per m³ exceeds `fert.max_dose_factor` (2.5) × the recipe after 200 L of water, or dosing runs longer than `fert.max_dosing_min` (150). Stops caused by a sensor, high EC or low pH can be resumed by an operator with a reason (`POST /fertigation/live/:ghId/resume`, control:operate, audited) once the cause has cleared, at most `fert.max_resumes` (2) times per run. Volume and time limits cannot be overridden: a new run is started after checking the dosing unit. The model-predictive EC setpoint is off unless `fert.mpc` is switched on. Settings → Costs & Budgets → Fertigation Dosing Safety holds all limits. |
| AI actions need authorization (3.13) | Humidity corrections from the pest-risk model are suggestions unless `ai.risk_auto_adjust` is on: `GET /ai/pest-actions/suggestions`, applied one by one with `POST /ai/pest-actions/apply` (control:operate). |
| Controller heartbeat (IOT-014) | Devices of subtype `watchdog` receive a counter (1-1000) every `control.heartbeat_s` (10 s, 0-300). Three failed writes raise a major alarm, cleared by the next success; edge devices that pull commands get the counter in `/ingest/commands`. A PLC can switch to its local safe program when the counter stops. `GET /cps/heartbeat`. |
| Metered energy, PV and drain (3.14, IRM) | Energy meters (`energy_kwh` counter, or `power` integrated over gaps up to 10 min), PV inverters (`pv_energy_kwh` / `pv_power`) and drain meters (`drain_volume` / `drain_flow`) are booked per hour into the energy and resource tables, by the end use in the point map (`end_use`). Measured values replace the simulator's for that greenhouse; measured PV replaces the modelled yield in the solar balance; measured PAR replaces the lux conversion for the daily light integral. |
| More sensors and misting | Pyranometer, PAR sensor, barometer, air speed, wind and rain, leaf wetness and temperature, drain meter, PV inverter; a misting system actuator. Rules can use the new metrics and switch misting and side vents. Root Zone shows the daily drain share from a drain meter against the irrigation water. |
| Site scope (GHM, 8.3) | Users have a site and a scope: own site, own farm or all. Lists show only greenhouses in scope and a request that names another greenhouse is refused (403); administrators, organisation administrators and auditors see everything. |
| Stock (3.10) | Receipts value stock at the moving weighted average or the last price (`inventory.costing`). A material below its minimum stock raises a minor alarm `stock:<id>` with the quantity on order (every 15 min; `POST /purchasing/stock-alerts/check` runs it now); restocking clears it. New categories: seedlings and planting material, irrigation materials. Seeds and planting material carry the variety, the propagation type (seed, plug, grafted, cutting, tissue culture, bulb, runner and others) and the germination or take rate; the batch form lists only them. |
| Crop schedules (CRM-007) | Templates per crop: a job from day n, every m days, until day k. Crop work tasks are created for growing batches for the coming days (every 6 h, or **Create tasks now**), once per batch and day. Crops → Schedules. |
| Rejected products (PRM-008) | Harvest → Rejected products: quantity, one of 14 reason codes, disposition (discard, compost, animal feed, downgrade, rework, returned) and the kg recovered; optionally linked to a harvest record, which caps the quantity. The summary gives the rejection rate against the kg harvested, by reason, disposition, crop and week. |
| Treatment advice (AIH-008) | A treatment register kept from the product labels: product, active ingredient, IRAC / FRAC group, dose and spray volume, re-entry and pre-harvest intervals, maximum applications per cycle, minimum interval, crops. Pest & Disease → Treatment advice ranks the options for a pest in a greenhouse or batch: options are blocked when the pre-harvest interval runs past the expected harvest, the batch had the maximum, the minimum interval has not passed or the stock is short; a warning appears when the same mode-of-action group was used there in the last 21 days. It shows the quantity for the area, past efficacy from the treatment records, and puts biological and cultural options first at low severity. **Use** opens the treatment form filled in. The demo register's doses are typical label values for the demo only. |
| Photo history (AIH-009) | Every model result on a photo is kept (segmentation, diagnosis, maturity, counting and the other image tasks), so a newer model does not erase an older answer. Crop Vision shows each photo's result history and, per greenhouse, daily canopy and symptom cover with the weekly trend. |
| Climate forecast (4.2) | AI → Climate Forecast: temperature, humidity and CO₂ for the next 12-48 h from the greenhouse's own readings (mean of each hour of the day over 14 days plus the present offset, fading over 6 h). Each forecast is backtested on the previous 7 days against holding the last value; in the demo data it was better by 27 % (temperature), 72 % (humidity) and 81 % (CO₂). Hours outside the strictest range of the crops growing there are listed. |
| Cost forecast (3.13) | AI → Cost Forecast: for each growing batch, the cost so far, the expected total at harvest (remaining days × area × a daily cost per m² that blends the batch's own spending with completed batches of the crop) and the cost per kg from the predicted yield. The leave-one-out error over completed batches is shown; with the 6 completed demo batches it is 45 %. |
| Device communication history (IOT-010) | Failures (at most one row per device and minute, with the number of failures it stands for), recoveries and hourly success / failure counts are stored for the retention period. Equipment → device → Communication → Stored history; `GET /cps/comm-health` ranks devices by failure share. |
| Maintenance (3.18) | Spare parts issued from stock to a work order (cost added; returned to stock when removed; not on closed orders). Service history per device: work orders, plans, calibrations, downtime and mean time between failures. Lifecycle: expected life, replacement cost and retirement date; devices due or nearly due for replacement and the budget to replace them. |
| Security events (8.3) | Settings → Audit → Security events: failed sign-ins, sign-ins to inactive or locked accounts, failed face sign-ins and failed password recoveries, searchable and filtered by type. |
| Training off the main thread (8.1) | Model fits (ridge with its alpha grid, gradient-boosted trees, logistic, baselines) run in a pool of worker threads, candidates in parallel, so the API keeps answering during training: `GHN_ML_WORKERS` sets the pool size (default: CPU cores - 1, at most 4; 0 runs inline). Idle workers stop after 60 s. `GET /ai/workers` shows the pool. |
| Poll interval per device (IOT) | Equipment → device → **Read every (s)**, 5-3600. Empty means every engine cycle; a slow sensor (for example a soil probe read once an hour) is skipped until its interval has passed. |
| Schema history | Each start records the program version, a schema id (hash of the managed tables and columns) and what the migration added, in `schema_migrations`; a failed migration is recorded too. A database last opened by a newer version logs a warning event. Settings → Backup & Restore → Database Schema History, `GET /system/schema`. |
| Imperial units in tables | With Units set to Imperial (user menu), tables convert weights, areas, volumes, flows, pressures, speeds and temperatures for display: columns whose header names the unit, such as "Yield (kg/m²)", and harvest, batch-climate and capacity columns that print the unit. A header changes unit only when every value in the column converts. Stored values stay metric. Stock quantities stay in each material's unit of measure, next to the price per that unit. |
| JSON and XML import (10.1) | Data Import also reads JSON (an array of records, or an object holding one) and XML (a root element whose repeated children are records; fields as attributes or child elements). Nested values are refused, and so are XML files with a DOCTYPE or entity declarations. |

### Disease progression (15 December 2026)

**Pest & Disease → Progression** shows how each pest or disease develops in each greenhouse (SRS 3.7 AIH-007), from the scouting log (severity 0-4 and incidence %). One line per greenhouse and pest found in the period (14-365 days):

| | |
|---|---|
| Episodes | A check that finds nothing ends an episode. The figures describe the latest episode; earlier ones in the period are counted. |
| Curve | One point per scouting day: highest severity, mean incidence and zones affected, with the treatments marked. |
| AUDPC | Area under the disease progress curve (trapezoid) in %-days and severity-days; the relative value (0-1, area / (maximum × duration)) compares outbreaks of different length. |
| Rate | Least-squares slope of incidence (points per week) and severity (classes per week) over the last 21 days. |
| Trend | New (fewer than 3 checks over 7 days: too early for a rate), rising (incidence up 2 points or severity up half a class per week), stable, falling, resolved (the last check found nothing), not checked recently (no scouting for 14 days while present). |
| Treatments | Each application with the incidence up to 7 days before and 3-14 days after. |
| Photos | For powdery mildew and botrytis, the leaf-symptom share measured on Crop Vision photos, shown apart from the scouting values as a model estimate. |

API: `GET /disease-progression?days=&greenhouse_id=&pest_code=&include_resolved=` (scouting:read). Verified with 6 unit tests and 11 smoke checks.

### Replication between sites (15 December 2026)

Several sites can report to one head office (SRS 3.20, 8.4). Each site server sends a copy of its records to a head-office server every few minutes; the head office keeps one copy per site and shows figures across sites. The head office can also change a site's master and planning records; the site applies those changes itself and keeps its own value when it changed the same field. Control, stock movements and money stay on each site. **Settings → Network & Sync** has both sides.

| | |
|---|---|
| What is sent | 49 tables: sites and greenhouses, crops, plans, production orders, batches, tasks, harvests, quality, recalls, stock, purchasing, sales, invoices, payments, ledger, staff (without phone numbers), scouting, treatments, alarms, maintenance, daily climate and resource figures. Not sent: sensor history, users and passwords, audit and security logs, settings, photos, models. |
| Connecting | On the head office, **Add site and issue token** (site code, name; the token is shown once and stored only as a hash). On the site, enter the head office's https:// address, its CA fingerprint, the site code and the token. The site fetches the head office's CA certificate, compares the fingerprint and from then on trusts only that CA. |
| Sending | First a full copy, then only the rows changed since the last batch the head office confirmed (from the same change log as device sync). A full copy is sent again after the change log was pruned past that point, after either database was restored from a backup, or when the head office asks for one; rows missing from a full copy are then marked deleted. Daily climate and resource figures, which change every few seconds, are sent for their last three days on every run instead of being logged. A site that cannot reach the head office keeps working and catches up later. |
| Back to the site | The head office may change, create and delete records of 11 tables: crops, varieties, growth stages, production plans and plan lines, customers, suppliers, materials, ledger accounts, staff and the pest list. Keys, timestamps, stock levels (`materials.current_stock`), plan approval and status, system accounts and columns a site does not send cannot be set. All other records (orders, batches, harvests, quality, stock movements, invoices, payments, journals) belong to the site and are read-only at the head office. A change is queued with the values the head office saw and the new values; the site fetches the queue on its next run (it always opens the connection, so it can sit behind a router) and writes a field only if its value still equals what the head office saw. If the site changed that field in the meantime, the whole change is refused as a conflict and both values are shown (the site wins). Each change has an id the site records in the same transaction, so a change delivered twice is applied once. One change per record can wait at a time; a waiting change can be cancelled. A site can switch off **Accept changes from the head office**; changes are then refused. |
| Head office | Per site: last contact, rows held, changes waiting and conflicts, the tables and rows received (tables marked ✎ can be changed), revoke, new token. **Changes sent to sites**: every change with its outcome (waiting, applied, conflict with both values, refused, error). **All sites**: greenhouses, active batches, harvest and sales of the last 30 days, open orders, receivables, active alarms and open NCRs per site and in total. |

API: `/replication/links`, `/replication/links/:id/edits`, `/replication/edits` (head office), `/replication/upstream`, `/replication/upstream/accept`, `/replication/upstream/received` (site), `/replication/summary`; sites call `/replication/hello`, `/replication/ingest`, `/replication/pull` and `/replication/ack` with `X-Site-Code` and `Authorization: Replica <token>`. Verified with 41 smoke checks (this server as its own head office) and between two servers with separate certificate authorities, including an outage of the head office.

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

API: `GET /energy/consumption`, `/energy/site`, `/energy/peaks`, `/energy/allocation`, `/energy/efficiency`, `/energy/forecast`, `GET/POST/PUT /solar-systems`, `/battery-systems`, `GET /energy/overview`, `POST /energy/optimise`, `DELETE /energy/corrections/:gid`, `GET/POST /scenarios`, `POST /scenarios/run`, `DELETE /scenarios/:id`, `GET /crop-model`, `POST /crop-model/calibrate`, `GET /system/cache`.

### Engineering formulas

`server/src/lib/formulas.js` implements every formula of the two engineering references in plain JavaScript: *Greenhouse IIMS Technical Reference* (sections 02–08) and *Eagle ERP, MES & CPS mathematical models* (sections 2–15). That is 152 entries. `server/tests/unit/formulas.test.js` tests them against the worked examples of both references, and `server/tests/unit/formulas-more.test.js` checks the optimisers and estimators against independent references (brute force, enumeration, dynamic programming, the FT06 job-shop optimum of 55, and recovery of the coefficients that generated the data). Undefined ratios and impossible inputs return null, never 0, NaN or Infinity.

| Group | Formulas |
|---|---|
| Climate, light, crop | saturation vapour pressure, VPD, leaf VPD, dew point (Magnus), absolute humidity, CO₂ ppm ↔ kg/m³, heat, moisture and CO₂ balances, condensation, DLI, Beer–Lambert, non-rectangular hyperbola, Farquhar C3, GDD, Monteith RUE, organ partition and fresh yield, TOMSIM/TOMGRO-type adapters, AquaCrop water productivity, Kalman (Joseph form), EKF, EnKF, UKF, particle filter, hybrid physics + ML digital twin |
| Water and control | FAO-56 Penman–Monteith ET₀, ETc = Kc·ET₀, root-zone water balance, tank mass balance, EC to 25 °C, pH, drain fraction, water productivity, PID with anti-windup and bumpless transfer, MPC with R on the change in command (bounded pattern search), energy cost, lighting schedule, alarm state machine with debounce, telemetry quality check, irrigation pulse and dose by concentration balance (A01, A03, A04) |
| Forecast, inventory, supply | moving average, SES, Holt, Holt–Winters, Croston/SBA, ARIMA (Hannan–Rissanen), seasonal ARIMA (conditional sum of squares), persistence baseline, MAE/RMSE/MAPE/WAPE/bias, EOQ, safety stock (fixed or random lead time), reorder point, inventory position, time-phased and multi-level MRP, ABC/XYZ, newsvendor, Wagner–Whitin, multi-echelon base-stock simulation, transportation and single-item aggregate planning (exact minimum-cost flow), LP (two-phase simplex; negative and free lower bounds), MILP (branch and bound), multi-item aggregate planning with shared resources, capacitated facility location, bin packing (exact), vehicle routing (exact up to 10 customers, savings + 2-opt above), supplier scoring, Dijkstra |
| Finance, production, quality | margins, break-even, turnover, DIO/DSO/DPO, cash conversion cycle, NPV, IRR, ROI, payback, journal balance, weighted-average cost, COGS, OEE, Little's law, takt, utilisation, FPY, RTY, dispatch rules (FIFO/SPT/EDD/CR/WSPT), tardiness, job shop with sequence-dependent changeovers and the w₃·SetupCost term (Giffler–Thompson + simulated annealing, independently validated; heuristic, not CP-SAT), X̄ and p charts, Cp/Cpk, DPMO, genealogy BFS |
| Reliability, signals, AI | MTBF, MTTR, availability, Weibull survival, hazard and censored MLE, expected failure cost, linear RUL, RMS, DFT, FFT, EMA, state space, mass–spring–damper, rotation, lumped thermal, tank level, three-phase power, specific energy consumption, least squares, RLS, ARX, system identification by simulation, z-score, robust z, Mahalanobis, linear autoencoder, isolation forest, discrete-event simulation, precision/recall/F1/accuracy, Brier score, IoU and average precision (mAP), gradient-boosted trees, PSI |

Used by the engine and the routes:
- **Engine:**
  - derives `vpd`, `dew_point`, `dew_margin` and, with a leaf sensor, `leaf_vpd` every tick, and alarm and automation rules can use them;
  - alarm rules run through the state machine normal → pending → active → acknowledged → cleared, timed by `control.alarm_on_delay_s` and `control.alarm_off_delay_s` (both 0 by default, which behaves as before); an unacknowledged alarm clears when its condition clears (the formula's `requireAck` option keeps it active, marked returned to normal, until it is acknowledged, as the reference orders it);
  - `control.ec_temp_comp` with `control.ec_alpha` corrects raw EC sensors to 25 °C.
- **Model metrics:** they also report WAPE and bias.
- **Photo diagnosis:** its validation reports F1 per label.

The **Engineering Calculations** page (`/engineering`, under Analytics) shows:
- climate physics with an indoor ET₀
- inventory policy per material (settings `inventory.service_level`, `inventory.order_cost`, `inventory.holding_rate`, `inventory.default_lead_days`)
- working-capital ratios
- MTBF, MTTR and availability per device, with a Weibull fit per device type
- alarm states
- a calculator for any formula

API: `GET /engineering/formulas`, `POST /engineering/calc` (`{name, args[]}`, iterative methods are bounded), `GET /engineering/alarm-states`, `/engineering/inventory-policy`, `/engineering/finance-kpis`, `/engineering/reliability`, `/engineering/climate-physics/:ghId`.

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
| WebSocket | ws 8.14.2 | Yes — `server/src/lib/ws.js`, live channel `/api/ws` next to SSE |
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

- Records shared by all sites (one customer or crop list kept by the head office for every site): each site keeps its own records, which the head office can change site by site
- A field trial: the system has not been run on a working site
- Trained diagnosis, maturity, grading, counting, weed, plant identification, fruit size and plant height models (they need confirmed photos of the crops grown here; the pipeline to confirm, export, import, validate and use them is in place)
- A code-signing certificate from a public authority: the build signs the installers when one is given (`GHN_SIGN_PFX`), but it was only tested with a self-signed certificate, so SmartScreen does not yet recognise the publisher
- Robotics
- Email notifications
- The USB-serial line adapter has been tested against serialport's in-memory mock port only, not a physical instrument
- The supervisor (`npm run serve`) is not registered as a Windows service; start it from a scheduled task or the desktop app, which restarts its own server
- IP cameras: tested against a stand-in HTTP server, not a physical camera. Only still-image (snapshot) URLs with no or HTTP Basic login; Digest login, RTSP and MJPEG streams are not supported, and JPEG photos are analysed only where Python with OpenCV is installed (the desktop build analyses PNG)
- The device communication log records what each adapter returns (values, command, timing, error), not raw protocol frames; successful exchanges are stored only as hourly counts
- Climate and cost forecasts use this server's own history only: no weather service, so sudden outside changes are not foreseen, and the cost forecast is rough until there are several completed batches per crop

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
server/                 everything that runs behind the API
  src/                  API, CPS engine, adapters, simulator, ONNX inference
  scripts/              init-db, seed, smoke-test (incl. ERP, value chain and ISO 9001 flows), simulators
  analytics/            Python 3.7 trainers (forecast, vision, harvest, fertigation); models/ (ONNX + JSON cards); pylib/ (local pip --target, not in git)
  database/             schema.sql; greenhouse.sql (demo database dump: db:reset + db:seed-usage, every table has rows; administrator queen; import with mysql < greenhouse.sql); crop-photos/ (starter crop photos)
  tools/                dev.js (API + UI together), build-desktop.js, merge-modules.js
node_modules/           one shared dependency tree for client and server
data/                   backups/, reports/, logs, tls/ (HTTPS keys), generated JWT secret and backup key (keep private)
```

## 8. Backup and restore

- **Backups** are `mysqldump` files in `data/backups`, each with a `.sha256` file next to it. They are created automatically every day (Settings → General) or on demand.
- **Restore** checks the hash first and takes a safety backup before replacing the database. You must type `RESTORE` to confirm.
- **Test a restore** on a test system with `npm run test:restore` (against a running API on the same PC). It takes a backup, changes two records, restores and checks that the changes are gone and the record counts match. It replaces the database, so do not run it on a working system.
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
| `serial` | `COM5` / `/dev/ttyUSB0` (USB-serial or RS232 instrument, Arduino, ESP32 on USB) | `{"baud":9600,"poll":"READ\r\n","format":"kv","fields":[{"metric":"temperature","key":"T","unit":"°C"},{"metric":"humidity","key":"H","unit":"%"}],"write":{"on":"RELAY ON\r\n","off":"RELAY OFF\r\n","set":"SET {value}\r\n"}}` |
| `camera` | snapshot URL, e.g. `http://192.168.1.64/ISAPI/Streaming/channels/102/picture` (one JPEG/PNG still image, max 1 MB; no RTSP) | optional `{"interval_min":60,"hours":[6,20],"analyse":true,"insecure_tls":false}`; login from `GHN_CAMERA_USERNAME` / `GHN_CAMERA_PASSWORD` (HTTP Basic) |

Modbus details:

- `fc`: 3 (holding registers, the default) or 4 (input registers).
- `type`: `uint16` (default), `int16`, `uint32`, `int32` or `float32`.
- `word_order`: `BE` (high word first, the default) or `LE`, for 32-bit values.
- Each value is `raw × scale + offset`.
- `write.type`: `coil` (FC05) or `register` (FC06). A `set` command writes `value / scale`.
- Every device on one serial port or gateway shares one bus, and requests on it are queued. Gateways that convert to Modbus TCP use `modbus_tcp`.

Serial line details:

- One text line per reading. `format`: `kv` (`T=21.5;H=63`, also `T:21.5, H:63`), `json` (`{"T":21.5}`) or `csv` (values in the order of `fields`). `key` defaults to the metric name; each value is `raw × scale + offset`.
- With `poll` the text is sent before each read and the next line is the answer (`timeout_ms`, default 2000). Without `poll` the device sends lines on its own and the newest line is used if it is younger than `max_age_ms` (30000).
- `write.on`, `write.off` and `write.set` (with `{value}`) are sent as they are for actuator commands. Devices on one port share it; their requests are queued.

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
