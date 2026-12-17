import { createHmac, timingSafeEqual } from "node:crypto";
import { initializeApp } from "firebase-admin/app";
import { getFirestore, Timestamp, FieldValue } from "firebase-admin/firestore";
import { getMessaging } from "firebase-admin/messaging";
import { defineSecret } from "firebase-functions/params";
import { onDocumentCreated, onDocumentUpdated } from "firebase-functions/v2/firestore";
import { onCall, onRequest, HttpsError } from "firebase-functions/v2/https";
import { onSchedule } from "firebase-functions/v2/scheduler";
import { logger } from "firebase-functions";

initializeApp();
const db = getFirestore();
const deviceKeysSecret = defineSecret("DEVICE_INGEST_KEYS");
const smsAccountSid = defineSecret("TWILIO_ACCOUNT_SID");
const smsAuthToken = defineSecret("TWILIO_AUTH_TOKEN");
const smsFromNumber = defineSecret("TWILIO_FROM_NUMBER");

type DeviceType = "TANKER_INLET" | "SUMP" | "BLOCK_RISER" | "OHT";
type AlertType = "OVERFLOW" | "BURST" | "NOCTURNAL_LEAK" | "LOW_LEVEL";
interface SensorPayload {
  deviceId: string;
  deviceType: DeviceType;
  block?: "A" | "B" | "C" | "D";
  timestamp: number;
  sequence: number;
  flowLpm?: number;
  cumulativeLiters?: number;
  levelPercent?: number;
  distanceMm?: number;
  event?: "OVERFLOW" | "BURST";
}
interface Reading extends SensorPayload { receivedAt: Timestamp; }
const blocks = ["A", "B", "C", "D"] as const;
const isBlock = (value: unknown): value is (typeof blocks)[number] => blocks.includes(value as (typeof blocks)[number]);

function validatePayload(value: unknown): SensorPayload {
  if (!value || typeof value !== "object") throw new HttpsError("invalid-argument", "Payload must be an object");
  const data = value as Record<string, unknown>;
  const deviceTypes: DeviceType[] = ["TANKER_INLET", "SUMP", "BLOCK_RISER", "OHT"];
  if (typeof data.deviceId !== "string" || data.deviceId.length > 80 || !deviceTypes.includes(data.deviceType as DeviceType)) {
    throw new HttpsError("invalid-argument", "Invalid device identity or type");
  }
  if (!Number.isSafeInteger(data.timestamp) || Math.abs(Date.now() - Number(data.timestamp)) > 10 * 60_000) {
    throw new HttpsError("invalid-argument", "Timestamp is invalid or outside the accepted window");
  }
  if (!Number.isSafeInteger(data.sequence) || Number(data.sequence) < 0) throw new HttpsError("invalid-argument", "Invalid sequence");
  if (["flowLpm", "cumulativeLiters", "levelPercent", "distanceMm"].some((key) => data[key] !== undefined && (typeof data[key] !== "number" || !Number.isFinite(data[key]) || Number(data[key]) < 0))) {
    throw new HttpsError("invalid-argument", "Sensor measurements must be finite non-negative numbers");
  }
  if ((data.deviceType === "OHT" || data.deviceType === "BLOCK_RISER") && !isBlock(data.block)) throw new HttpsError("invalid-argument", "Block is required for this device type");
  if (data.levelPercent !== undefined && Number(data.levelPercent) > 100) throw new HttpsError("invalid-argument", "Level cannot exceed 100 percent");
  return data as unknown as SensorPayload;
}

function verifySignature(deviceId: string, timestamp: string, body: string, signature: string): boolean {
  let keyMap: Record<string, string>;
  try { keyMap = JSON.parse(deviceKeysSecret.value()) as Record<string, string>; } catch { return false; }
  const key = keyMap[deviceId];
  if (!key || !/^\d{10,13}$/.test(timestamp) || Math.abs(Date.now() - Number(timestamp)) > 5 * 60_000) return false;
  const expected = createHmac("sha256", key).update(`${timestamp}.${body}`).digest("hex");
  const left = Buffer.from(expected, "hex");
  const right = Buffer.from(signature, "hex");
  return left.length === right.length && timingSafeEqual(left, right);
}

export const ingestSensorData = onRequest({ region: "asia-south1", secrets: [deviceKeysSecret], cors: false }, async (req, res) => {
  if (req.method !== "POST") { res.status(405).send("Method not allowed"); return; }
  const deviceId = req.header("x-device-id") ?? "";
  const requestTimestamp = req.header("x-device-timestamp") ?? "";
  const signature = req.header("x-device-signature") ?? "";
  const rawBody = typeof req.rawBody === "undefined" ? "" : req.rawBody.toString("utf8");
  if (!verifySignature(deviceId, requestTimestamp, rawBody, signature)) { res.status(401).send("Invalid device signature"); return; }
  try {
    const payload = validatePayload(req.body);
    if (payload.deviceId !== deviceId) { res.status(401).send("Device identity mismatch"); return; }
    const ref = db.collection("water_readings").doc(`${payload.deviceId}_${payload.sequence}`);
    await db.runTransaction(async (transaction) => {
      const previous = await transaction.get(ref);
      if (previous.exists) return;
      transaction.create(ref, { ...payload, receivedAt: Timestamp.now(), source: "device" } satisfies Reading & { source: string });
    });
    res.status(202).json({ accepted: true, id: ref.id });
  } catch (error) {
    logger.warn("Sensor ingest rejected", { deviceId, error });
    res.status(error instanceof HttpsError ? 400 : 500).json({ error: "Payload rejected" });
  }
});

async function notifyStaff(title: string, body: string, data: Record<string, string>): Promise<void> {
  const staff = await db.collection("users").where("role", "in", ["MAINTENANCE", "SUPERVISOR"]).get();
  const tokens = staff.docs.flatMap((doc) => {
    const token = doc.get("fcmToken");
    return typeof token === "string" && token ? [token] : [];
  });
  if (tokens.length) {
    for (let offset = 0; offset < tokens.length; offset += 500) {
      await getMessaging().sendEachForMulticast({ tokens: tokens.slice(offset, offset + 500), notification: { title, body }, data });
    }
  }
}

async function sendSms(body: string): Promise<void> {
  const config = await db.doc("settings/notifications").get();
  const numbers = (config.get("supervisorPhones") as string[] | undefined) ?? [];
  const sid = smsAccountSid.value();
  const token = smsAuthToken.value();
  const from = smsFromNumber.value();
  if (!sid || !token || !from || !numbers.length) { logger.warn("SMS not configured; notification retained in Firestore"); return; }
  await Promise.all(numbers.map(async (to) => {
    const form = new URLSearchParams({ To: to, From: from, Body: body });
    const response = await fetch(`https://api.twilio.com/2010-04-01/Accounts/${sid}/Messages.json`, {
      method: "POST", headers: { Authorization: `Basic ${Buffer.from(`${sid}:${token}`).toString("base64")}`, "Content-Type": "application/x-www-form-urlencoded" }, body: form,
    });
    if (!response.ok) throw new Error(`SMS provider returned ${response.status}`);
  }));
}

async function createAlert(type: AlertType, deviceId: string, message: string, readingId: string): Promise<void> {
  const dedupeId = `${type}_${deviceId}_${Math.floor(Date.now() / (type === "NOCTURNAL_LEAK" ? 60 * 60_000 : 10 * 60_000))}`;
  const alertRef = db.collection("alerts").doc(dedupeId);
  const already = await alertRef.get();
  if (already.exists) return;
  const createdAt = Timestamp.now();
  const ticketRef = db.collection("tickets").doc();
  const alert = { alertId: dedupeId, type, deviceId, message, readingId, status: "OPEN", priority: "HIGH", createdAt, acknowledgedAt: null, resolutionDeadline: Timestamp.fromMillis(createdAt.toMillis() + 15 * 60_000) };
  await db.runTransaction(async (transaction) => {
    const current = await transaction.get(alertRef);
    if (current.exists) return;
    transaction.create(alertRef, alert);
    transaction.create(ticketRef, { ticketId: ticketRef.id, source: "SYSTEM_ALERT", alertId: dedupeId, issueType: "LEAK", description: message, status: "OPEN", priority: "HIGH", assignedStaff: null, createdAt, updatedAt: createdAt, SLA_deadline: Timestamp.fromMillis(createdAt.toMillis() + 15 * 60_000), residentUid: null, flatNo: null, block: null, residentFeedbackRating: null, photoPaths: [] });
  });
  await notifyStaff(`Water ${type.toLowerCase().replace("_", " ")}`, message, { alertId: dedupeId, ticketId: ticketRef.id });
  await sendSms(`Water alert ${type}: ${message}. Acknowledge within 15 minutes.`);
}

async function recentReadings(since: Timestamp): Promise<Reading[]> {
  const snapshot = await db.collection("water_readings").where("receivedAt", ">=", since).orderBy("receivedAt", "asc").limit(5000).get();
  return snapshot.docs.map((doc) => doc.data() as Reading);
}

function latestByDevice(readings: Reading[]): Map<string, Reading> {
  const latest = new Map<string, Reading>();
  for (const reading of readings) {
    const previous = latest.get(reading.deviceId);
    if (!previous || reading.timestamp > previous.timestamp) latest.set(reading.deviceId, reading);
  }
  return latest;
}

async function runLeakAndOverflowDetector(): Promise<void> {
  const now = Date.now();
  const readings = await recentReadings(Timestamp.fromMillis(now - 30 * 60_000));
  const latest = latestByDevice(readings);
  for (const reading of latest.values()) {
    if (reading.event === "OVERFLOW" || (reading.deviceType === "OHT" && reading.levelPercent !== undefined && reading.levelPercent >= 98)) {
      const message = reading.levelPercent === undefined ? `${reading.deviceId} overflow switch triggered` : `Block ${reading.block} OHT is at ${reading.levelPercent}%`;
      await createAlert("OVERFLOW", reading.deviceId, message, `${reading.deviceId}_${reading.sequence}`);
    }
    if (reading.deviceType === "OHT" && reading.levelPercent !== undefined && reading.levelPercent <= 15) {
      await createAlert("LOW_LEVEL", reading.deviceId, `Block ${reading.block} OHT is at ${reading.levelPercent}%`, `${reading.deviceId}_${reading.sequence}`);
    }
    if (reading.event === "BURST" || (reading.flowLpm !== undefined && reading.flowLpm > 100)) {
      await createAlert("BURST", reading.deviceId, `${reading.deviceId} reports ${reading.flowLpm} L/min`, `${reading.deviceId}_${reading.sequence}`);
    }
  }

  const nightStart = new Date(now);
  nightStart.setHours(0, 0, 0, 0);
  const nightReadings = readings.filter((reading) => reading.deviceType === "BLOCK_RISER" && reading.timestamp >= nightStart.getTime());
  const allNightFlow = nightReadings.filter((reading) => (reading.flowLpm ?? 0) > 0.5);
  const firstAt = allNightFlow[0]?.timestamp;
  const lastAt = allNightFlow.at(-1)?.timestamp;
  if (firstAt !== undefined && lastAt !== undefined && lastAt - firstAt >= 15 * 60_000) {
    const byBlock = new Map<string, Reading[]>();
    for (const reading of allNightFlow) {
      const group = byBlock.get(reading.deviceId) ?? [];
      group.push(reading);
      byBlock.set(reading.deviceId, group);
    }
    for (const [deviceId, group] of byBlock) {
      if (group.at(-1)!.timestamp - group[0]!.timestamp >= 15 * 60_000) {
        await createAlert("NOCTURNAL_LEAK", deviceId, `Continuous external riser flow detected overnight (${group.at(-1)!.flowLpm ?? 0} L/min)`, `${deviceId}_${group.at(-1)!.sequence}`);
      }
    }
  }
}

export const leakAndOverflowDetector = onDocumentCreated({ document: "water_readings/{readingId}", region: "asia-south1", secrets: [smsAccountSid, smsAuthToken, smsFromNumber] }, async () => {
  await runLeakAndOverflowDetector();
});

export const leakAndOverflowScheduled = onSchedule({ schedule: "every 5 minutes", timeZone: "Asia/Kolkata", region: "asia-south1", secrets: [smsAccountSid, smsAuthToken, smsFromNumber] }, runLeakAndOverflowDetector);

export const createResidentTicket = onCall({ region: "asia-south1" }, async (request) => {
  if (!request.auth) throw new HttpsError("unauthenticated", "Sign in to create a ticket");
  const userRef = db.collection("users").doc(request.auth.uid);
  const userSnapshot = await userRef.get();
  const user = userSnapshot.data();
  if (!user || user.role !== "RESIDENT" || typeof user.flatNo !== "string" || !isBlock(user.block)) throw new HttpsError("permission-denied", "Resident profile is not configured");
  const input = request.data as Record<string, unknown>;
  const issueTypes = ["DRIPPING_TAP", "LOW_PRESSURE", "LEAK", "OTHER"];
  if (!issueTypes.includes(String(input.issueType)) || typeof input.description !== "string" || input.description.trim().length < 5 || input.description.length > 2000) {
    throw new HttpsError("invalid-argument", "Provide a valid issue type and description");
  }
  const ref = db.collection("tickets").doc();
  const createdAt = Timestamp.now();
  await ref.create({ ticketId: ref.id, source: "RESIDENT", residentUid: request.auth.uid, flatNo: user.flatNo, block: user.block, issueType: input.issueType, description: input.description.trim(), status: "OPEN", priority: "NORMAL", assignedStaff: null, createdAt, updatedAt: createdAt, SLA_deadline: Timestamp.fromMillis(createdAt.toMillis() + 2 * 60 * 60_000), residentFeedbackRating: null, photoPaths: [] });
  await notifyStaff("New resident water complaint", `${user.block}-${user.flatNo}: ${String(input.issueType)}`, { ticketId: ref.id });
  return { ticketId: ref.id };
});

export const ticketLifecycleHandlers = onDocumentUpdated({ document: "tickets/{ticketId}", region: "asia-south1" }, async (event) => {
  const before = event.data?.before.data();
  const after = event.data?.after.data();
  if (!before || !after || before.status === after.status) return;
  if (typeof after.residentUid === "string") {
    const resident = await db.collection("users").doc(after.residentUid).get();
    const token = resident.get("fcmToken");
    if (typeof token === "string" && token) await getMessaging().send({ token, notification: { title: "Water complaint update", body: `Your ticket is now ${String(after.status).toLowerCase()}.` }, data: { ticketId: event.params.ticketId, status: String(after.status) } });
  }
  if (after.status === "ASSIGNED") await notifyStaff("Ticket assigned", `${event.params.ticketId} is assigned for action`, { ticketId: event.params.ticketId });
});

export const ticketSlaEscalation = onSchedule({ schedule: "every 15 minutes", timeZone: "Asia/Kolkata", region: "asia-south1", secrets: [smsAccountSid, smsAuthToken, smsFromNumber] }, async () => {
  const now = Timestamp.now();
  const expired = await db.collection("tickets").where("status", "in", ["OPEN", "ASSIGNED"]).where("SLA_deadline", "<=", now).limit(200).get();
  for (const ticket of expired.docs) {
    if (ticket.get("escalatedAt")) continue;
    await ticket.ref.update({ escalatedAt: now, updatedAt: now });
    await db.collection("alerts").add({ type: "TICKET_SLA_BREACH", ticketId: ticket.id, status: "OPEN", createdAt: now, message: "Ticket exceeded its two-hour SLA" });
    await notifyStaff("Ticket SLA breached", `Ticket ${ticket.id} needs supervisor attention`, { ticketId: ticket.id });
    await sendSms(`Water ticket ${ticket.id} exceeded its 2-hour SLA. Please escalate.`);
  }
});

export const calculateDailyWaterBalance = onSchedule({ schedule: "5 0 * * *", timeZone: "Asia/Kolkata", region: "asia-south1" }, async () => {
  const now = new Date();
  const parts = new Intl.DateTimeFormat("en-US", { timeZone: "Asia/Kolkata", year: "numeric", month: "2-digit", day: "2-digit" }).formatToParts(now);
  const part = (type: Intl.DateTimeFormatPartTypes) => Number(parts.find((item) => item.type === type)?.value);
  const endUtc = Date.UTC(part("year"), part("month") - 1, part("day")) - 330 * 60_000;
  const start = new Date(endUtc - 24 * 60 * 60_000);
  const end = new Date(endUtc);
  const reportDate = new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Kolkata", year: "numeric", month: "2-digit", day: "2-digit" }).format(new Date(endUtc - 1000));
  const query = await db.collection("water_readings").where("receivedAt", ">=", Timestamp.fromDate(start)).where("receivedAt", "<", Timestamp.fromDate(end)).get();
  const totals = new Map<string, { deviceType: DeviceType; first?: number; last?: number; flowLiters: number; firstLevel?: number; lastLevel?: number }>();
  for (const doc of query.docs) {
    const reading = doc.data() as Reading;
    const entry = totals.get(reading.deviceId) ?? { deviceType: reading.deviceType, flowLiters: 0 };
    if (reading.cumulativeLiters !== undefined) {
      entry.first = entry.first === undefined ? reading.cumulativeLiters : Math.min(entry.first, reading.cumulativeLiters);
      entry.last = Math.max(entry.last ?? reading.cumulativeLiters, reading.cumulativeLiters);
    }
    if (reading.flowLpm !== undefined) entry.flowLiters += reading.flowLpm * 5;
    if (reading.levelPercent !== undefined) {
      entry.firstLevel ??= reading.levelPercent;
      entry.lastLevel = reading.levelPercent;
    }
    totals.set(reading.deviceId, entry);
  }
  let inflowLiters = 0;
  let distributedLiters = 0;
  let storedLiters = 0;
  const config = await db.doc("settings/site").get();
  const capacities = (config.get("tankCapacitiesLiters") ?? {}) as Record<string, number>;
  for (const [deviceId, entry] of totals) {
    const delta = Math.max(0, (entry.last ?? 0) - (entry.first ?? 0));
    if (entry.deviceType === "TANKER_INLET") inflowLiters += delta || entry.flowLiters;
    if (entry.deviceType === "BLOCK_RISER") distributedLiters += delta || entry.flowLiters;
    if ((entry.deviceType === "OHT" || entry.deviceType === "SUMP") && entry.firstLevel !== undefined && entry.lastLevel !== undefined) {
      storedLiters += (entry.lastLevel - entry.firstLevel) / 100 * Math.max(0, Number(capacities[deviceId] ?? 0));
    }
  }
  const tankerCost = Number(config.get("tankerCostInr") ?? 0);
  const litersPerTanker = Number(config.get("litersPerTanker") ?? 12000);
  const estimatedLossLiters = Math.max(0, inflowLiters - distributedLiters - storedLiters);
  const tankerEquivalent = litersPerTanker > 0 ? inflowLiters / litersPerTanker : 0;
  const tankersAvoided = Math.max(0, Number(config.get("baselineDailyTankers") ?? 0) - tankerEquivalent);
  const costSavedInr = tankersAvoided * tankerCost;
  const cumulativeSavings = Number(config.get("cumulativeSavingsInr") ?? 0);
  const summary = {
    date: reportDate, inflowLiters, distributedLiters, storedLiters,
    estimatedLossLiters, leakageRatePercent: inflowLiters > 0 ? estimatedLossLiters / inflowLiters * 100 : 0,
    tankerEquivalent, tankersAvoided, costSavedInr, hardwareBudgetInr: 300000,
    paybackProgressPercent: Math.min(100, cumulativeSavings / 300000 * 100),
    calculatedAt: Timestamp.now(),
  };
  await db.collection("water_balance_daily").doc(summary.date).set(summary);
  if (costSavedInr) await db.doc("settings/site").update({ cumulativeSavingsInr: FieldValue.increment(costSavedInr) });
  logger.info("Daily water balance written", { date: summary.date, inflowLiters, distributedLiters, storedLiters, tankerEquivalent });
});