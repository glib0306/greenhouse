# Greenhouse IIMS — Greenhouse Intelligent Integrated Management System

温室智能综合管理系统 · business management (ERP), production management (MES) and cyber-physical control (CPS) · runs fully offline

Greenhouse IIMS (formerly "GreenHouse Nexus") manages and supervises a greenhouse site from a single local server. It combines:

- **Production execution (MES)**: orders, daily operations, batches and traceability, inventory, quality, maintenance.
- **Cyber-physical supervision (CPS)**: data acquisition, digital twin, climate, irrigation, alarms, automation rules.
- **Business management (ERP)**: sales and customers, purchasing, finance (receivables, payables, P&L, batch profitability), HR and payroll.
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

Python libraries live in **`analytics/pylib`**, installed with `pip --target`; the system Python is untouched. Scripts put that folder at the front of `sys.path`.

| Library | Version | Verified by |
|---|---|---|
| numpy | 1.21.6 | polyfit |
| scipy | 1.7.3 | ODE solver (crop-growth models) |
| opencv-python-headless | 4.8.1.78 | colour segmentation |
| onnxruntime | 1.14.1 | CPU provider |

**Not included:**

- **Servers, not libraries.** An MQTT broker (e.g. Mosquitto) and an InfluxDB server are separate programs to install on the site server.
- **YOLO training.** Ultralytics/PyTorch was not added. YOLO models exported to `.onnx` run with ONNX Runtime and OpenCV.
- **Trained models.** No pest or disease model is included; one must be trained or obtained for the site's crops.

#### Built-in replacements still in use

Before the additions above, the project used its own small implementations built on Node built-ins. They are still what the code uses:

| Usual package | Used instead | File |
|---|---|---|
| express | Minimal router and JSON body handling | `backend/src/lib/http.js` |
| mysql2 | MySQL text-protocol client and pool (`mysql_native_password`) | `backend/src/lib/mysql.js` |
| jsonwebtoken / bcrypt | HS256 tokens and scrypt password hashing (`crypto`) | `backend/src/lib/auth.js` |
| ws / socket.io | Server-Sent Events | `backend/src/lib/sse.js` |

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
npm run db:init     :: create database and schema (database/schema.sql, 46 tables)
npm run db:seed     :: demo data: 4 greenhouses, 60 days of simulated readings
npm run db:reset    :: drop + init + seed
```

## 3. Run

```bat
npm run dev         :: API on :4000 and UI on :3100 together (scripts/dev.js)
npm run backend     :: API only
npm run frontend    :: UI only (next dev)
npm run build       :: production build of the UI, then:  npm start
npm run typecheck   :: tsc --noEmit for the UI
npm test            :: backend smoke test (82 checks; add --slow for the disconnect/recovery test)
npm run test:adapters :: Modbus TCP/RTU, MQTT and OPC UA adapters against in-process test peers (no database)
```

Open http://localhost:3100. The UI uses port 3100 (`GHN_WEB_PORT`) because EagleServer on this machine already listens on 3000. Demo accounts:

- Users: `admin`, `manager`, `agronomist`, `operator`, `technician`, `accountant`, `viewer`.
- Password for all of them: `Admin@2025`.
- A password change is required on first login.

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
- **Forecasts are statistical trends only.** They use an OLS trend with a 90% interval. They are not biological yield models.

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
| 3 | Production Planning | 🟡 | Orders with plan dates and a 6-week timeline (`/production`, `/production-orders`). No annual/seasonal plan entity |
| 4 | Production Daily | ✅ | `/operations` — daily work orders, execution tracking, labour hours |
| 5 | Cultivation Process | ✅ | Growth stages per crop; batch stage events from seed to dispatch |
| 6 | Crop Management | ✅ | `/crops` — crops, varieties, stages, climate profiles |
| 7 | Greenhouse Map | 🟡 | Interactive 3D twin per greenhouse. Site-plan coordinates exist (`greenhouses.site_x_m`, `site_y_m`, `site_rotation_deg`), but the 2D site map page is not built yet |
| 8 | Resource Allocation | 🟡 | Employee assignment and material issue against orders/batches. No capacity planning |
| 9 | Irrigation Management | ✅ | `/irrigation` — plans, runs, water and nutrient consumption |
| 10 | Fertilizer Management | 🟡 | Nutrient A/B volumes per plan, fertilizer stock in inventory. No recipe entity |
| 11 | Pest & Disease | ⛔ | No records module yet |
| 12 | Harvest Management | 🟡 | Batch harvest: yield, grade, dispatch (in batch traceability). No dedicated page |
| 13 | Quality Control | ✅ | `/quality` — inspections judged against standards; failed inspections open an NCR; CAPA |
| 14 | Equipment Management | ✅ | `/equipment`, `/maintenance` — devices, work orders, PM plans, calibration |
| 15 | Energy Management | 🟡 | Electricity and heating kWh, cost and CO₂ in Analytics (simulated). No fuel, no dedicated page |
| 16 | Traceability | ✅ | `/batches` — backward and forward trace, lot search, QR labels |
| 17 | Reports | ✅ | `/reports` — 7 report types, XLSX/CSV, EN/ZH, preview |
| 18 | Settings | ✅ | `/settings` — general, costs, users and roles, backup and restore, audit log |

### CPS modules

| # | Module | Status | Where / notes |
|---|---|---|---|
| 1 | Dashboard | ✅ | Live values over SSE |
| 2 | Digital Twin | ✅ | three.js scene built from the greenhouse's dimensions and zones: frame, glass, Venlo roof spans, crop rows, devices at their registered positions with live state (fans spin, roof vents open and shade screen closes by level, lights and heaters glow). Zone overlay of the current temperature, humidity, CO₂ or soil-moisture average, with "no data" zones shown as such. Top/side/3D views, roof toggle, hover and click. Falls back to a canvas renderer without WebGL |
| 3 | Climate Control (incl. VPD) | ✅ | `/climate` — setpoints vs actual, VPD (derived), actuators, rules, history |
| 4 | Irrigation Control | ✅ | Pumps and valves. Protections: timeout, dry-run, pressure, no-flow, leak |
| 5 | Fertigation Control (EC/pH) | 🟡 | Fertigation pump interlocked to the irrigation pump. No EC/pH sensing or dosing loop |
| 6 | Lighting Control (PAR/DLI) | 🟡 | Grow lights driven by lux rules. No PAR/DLI calculation or light schedules |
| 7 | CO₂ Control | ✅ | Sensor, doser, rules |
| 8 | Ventilation Control | ✅ | Fans, roof vents, side windows (open, close, set %) |
| 9 | Heating & Cooling | ✅ | Heater and cooling pad with mutual interlock |
| 10 | Crop Growth (image) | ⛔ | Needs cameras and OpenCV (not installed) |
| 11 | Yield Simulation | 🟡 | Statistical forecast only (`analytics/forecast.py`). No biological model; NumPy/SciPy not installed |
| 12 | Disease Detection | ⛔ | Needs a local model and ONNX Runtime / YOLO (not installed) |
| 13 | Energy Optimization | ⛔ | — |
| 14 | Devices & Integration | ✅ | Simulated, Modbus TCP, Modbus RTU (RS485 serial port or transparent RS485-to-Ethernet gateway), MQTT, OPC UA, HTTP push for ESP32 with per-device keys. "Test connection" button on each field device. See §9. Raw non-Modbus serial protocols are not supported |
| 15 | Data Acquisition | ✅ | Polling, range validation, 60 s history, offline detection and recovery. Field devices are read concurrently with an 8 s deadline, so one unreachable PLC does not stall the control loop |
| 16 | Automation Studio | 🟡 | Threshold rules with hysteresis and priority; irrigation schedules. No visual editor; Node-RED not installed |
| 17 | Scenarios | ⛔ | Simulator model exists (`backend/src/cps/simModel.js`), but there is no scenario UI |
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

### Recommended technologies

The libraries are installed and verified (§1). Only the device-integration libraries are used by the code so far; the ⛔/🟡 rows above still apply to the rest.

| Recommended | Library | Used by the code yet? |
|---|---|---|
| Electron desktop app | electron 22.3.27 | Yes — `desktop/` shell, built by `npm run build:desktop` |
| Express | express 4.18.2 | No (built-in router) |
| WebSocket | ws 8.14.2 | No (SSE) |
| MQTT | mqtt 4.3.8 | Yes — `backend/src/cps/mqttAdapter.js`. Needs a broker on the site network (none bundled) |
| SQLite / InfluxDB | better-sqlite3 7.6.2, influxdb-client 1.33.2 | No — InfluxDB also needs its server |
| Three.js / R3F | three 0.152.2, @react-three/fiber 8.13.7 | three: yes (`frontend/components/twin/GreenhouseScene.ts`, plain three.js for explicit lifecycles). R3F: not used |
| Leaflet map | leaflet 1.9.4, react-leaflet 4.2.1 | No |
| OpenCV / ONNX | opencv 4.8.1, onnxruntime (Node 1.14.0, Python 1.14.1) | No — models must be supplied |
| NumPy / SciPy | numpy 1.21.6, scipy 1.7.3 | No (forecast uses stdlib) |
| Node-RED | node-red 2.2.3 | No |
| Modbus RTU / RS485 | modbus-serial 8.0.11 (uses serialport 10.5.0) | Yes — `modbusRtuAdapter.js`. Modbus TCP stays on raw sockets in `adapters.js` |
| OPC UA | node-opcua 2.60.0 | Yes — `opcuaAdapter.js` (client) |

### Also not implemented

- Android app (SRS: Java Android)
- Multi-site synchronisation (the `sync_logs` table exists)
- Robotics
- Email notifications

## 6. Control independence

- **Supervisory only.** The CPS engine (`backend/src/cps/engine.js`) supervises. It applies threshold rules only in *Automatic* mode, refuses manual commands in *Automatic* mode (irrigation devices excepted) and enforces software interlocks:
  - heater ↔ cooling pad;
  - pump dry-run protection on low or missing tank level;
  - fertigation only while the irrigation pump runs.
- **Software interlocks don't replace hardware interlocks.** Field controllers must implement the same interlocks, plus frost and over-temperature fallbacks, using local setpoints. They must stay in a safe state if communication with this server is lost.
- **The "Irrigation E-Stop" is not an emergency stop.** It aborts runs and switches off pumps and valves through software. It is not a substitute for a hard-wired emergency stop.
- **Offline devices are fenced off.** A device that misses 3 polls is marked offline and raises an alarm. Its last reading is removed, so stale values are never shown as current.
- **Edge devices pull commands.** ESP32/PLC edges fetch their commands (`GET /api/ingest/commands`), so field networks only make outbound connections.

## 7. Layout

```
backend/src        API, CPS engine, adapters, simulator
backend/scripts    init-db, seed, smoke-test (incl. ERP flows)
frontend/          Next.js UI (pages, components, lib)
analytics/         forecast.py (Python 3.7, stdlib)
database/          schema.sql
scripts/dev.js     runs API + UI together
data/              backups/, reports/, logs, generated JWT secret (keep private)
```

## 8. Backup and restore

- **Backups** are `mysqldump` files in `data/backups`, each with a `.sha256` file next to it. They are created automatically every day (Settings → General) or on demand.
- **Restore** checks the hash first and takes a safety backup before replacing the database. You must type `RESTORE` to confirm.
- **Copy backups off the machine regularly.** They are only as safe as the disk they sit on.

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

**Not bundled:** an MQTT broker (install Mosquitto or similar on the site server) and the OPC UA servers (these are your PLCs or SCADA). Without real hardware the adapters have been tested only against the in-process test peers in `backend/scripts/adapter-test.js`.
