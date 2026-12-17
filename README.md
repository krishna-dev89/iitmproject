# Smart Water Monitoring & Leak Prevention

Monorepo for the 200-flat, four-block pilot: `firmware/` (ESP32 node), `backend/` (Firebase Functions v2), `frontend/` (React/Vite resident and maintenance portal), and `database/` (Firestore rules, schema, and seed template).

## Operational assumptions

- Measurements are at the tanker inlet, sump, shared external risers for Blocks A-D, and OHTs for Blocks A-D. There are no in-flat meters or in-flat telemetry.
- The firmware uses Wi-Fi over HTTPS. Put each ESP32 on a restricted IoT network and provision its individual HMAC key out-of-band. The firmware sample expects a device key to be provisioned; never commit production keys.
- A 5-minute reporting interval is for routine readings. Burst and overflow detection runs locally and attempts an immediate event post. An end-to-end under-15-minute response also depends on network availability, cloud quotas, and an on-call person acknowledging the notification.
- Configure maintenance recipients, Twilio credentials, tanker price, and site-specific thresholds before deployment. SMS/FCM delivery is best-effort; monitor provider delivery and alert failures.
- Hardware cost is a procurement constraint, not a software guarantee. The included planning allowance is capped at ₹3,00,000 for the pilot, but obtain local quotes for meters, enclosures, installation, gateway/networking, and taxes before purchase. Do not trade away electrical isolation, potable-water compatibility, or safe installation to meet the cap.

## Develop

Requirements: Node.js 20+ and npm. From this directory:

```sh
npm install
npm run dev
```

The portal opens immediately with sample tank readings and tickets. Use **Preview as** in the sidebar to switch between the maintenance, resident, and supervisor views. Ticket changes persist in this browser's local storage; sensor readings animate as a visual simulation, not live telemetry. No ticket is generated on a timer. The root install builds only the app and does not install or require Firebase.

## Poster framework and current implementation

The prototype presents the poster's privacy-first workflow: measure tanker inflow, sump and overhead tank levels, and shared external risers; compare readings for a water-balance estimate; then route a simulated fault to a maintenance ticket. The dashboard intentionally collects no individual-flat water telemetry.

This is not yet a deployed monitoring system. The app uses sample readings and browser-local demo tickets, and does not receive Firebase data or send staff alerts. The ESP32 firmware currently posts directly over Wi-Fi/HTTPS; it is not integrated with the poster's LoRa/GSM IoT edge gateway. The Firebase backend contains ingestion, leak/overflow detection, ticket, and notification functions, but they require cloud setup and are not connected to the prototype UI. Displayed readings, savings, payback, alerts, and scenario drills must not be treated as operational measurements or guarantees.

To move toward deployment, select and validate compatible meters, level sensors, ESP32 nodes, and a LoRa/GSM gateway; implement and bench-test the gateway transport; deploy and configure Firebase, Firestore rules, device keys, and alert credentials; then replace the browser-local frontend adapter with authenticated Firestore/API reads and writes. Calibrate all sensors and verify alert delivery and water-balance calculations on site before operational use. Do not commit credentials or firmware secrets.

The Firebase backend, Firestore rules, and firmware are separate deployment components. To compile the backend, run `npm install && npm run build` from `backend/`.

## Firmware provisioning

Set `WIFI_SSID`, `WIFI_PASSWORD`, `INGEST_URL`, `DEVICE_ID`, and `DEVICE_HMAC_KEY` in a local `firmware/secrets.h` (excluded from source control in production). Set `DEVICE_KIND` and sensor calibration per node. Install one node per monitored point: `TANKER_INLET`, `SUMP`, `BLOCK_RISER`, or `OHT`; use `BLOCK_ID` for block devices. Calibrate pulse volume and ultrasonic geometry against a measured reference. The example uses GPIO assignments that must be checked against the selected ESP32 board and electrical interfaces.

## Planning budget (indicative only)

`database/hardware-budget.json` allocates exactly ₹3,00,000 across 10 shared measurement points (1 tanker inlet + 1 sump + 4 risers + 4 OHTs), installation, connectivity, first-year services, and contingency. Prices are planning allowances, not vendor quotes. Obtain written, site-specific quotes and re-scope to remain within the cap; do not compromise safe installation or water-meter compatibility.

## Data and access

Readings are append-only and use device IDs, not resident identities. Ticket records contain flat number and contact ownership because residents need ticket tracking; keep them separate from telemetry. Apply least-privilege access using `database/firestore.rules`, rotate device keys, and set retention/export policies appropriate to the housing association. Never put resident credentials or secrets in seed data.