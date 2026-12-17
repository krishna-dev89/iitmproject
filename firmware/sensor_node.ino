#include <WiFi.h>
#include <HTTPClient.h>
#include <WiFiClientSecure.h>
#include <Preferences.h>
#include <mbedtls/md.h>
#include <ArduinoJson.h>
#include "secrets.h"

// Set these values per enclosure/node. Interfaces require suitable voltage isolation.
#ifndef DEVICE_ID
#define DEVICE_ID "tanker-inlet-01"
#endif
#ifndef DEVICE_KIND
#define DEVICE_KIND "TANKER_INLET"
#endif
#ifndef BLOCK_ID
#define BLOCK_ID ""
#endif

constexpr uint8_t FLOW_PIN = 27;
constexpr uint8_t TRIG_PIN = 5;
constexpr uint8_t ECHO_PIN = 18;
constexpr uint8_t OVERFLOW_PIN = 19; // Optional float switch; active LOW.
constexpr uint32_t REPORT_INTERVAL_MS = 5UL * 60UL * 1000UL;
constexpr float PULSES_PER_LITER = 450.0f; // Calibrate against the installed meter.
constexpr float BURST_LIMIT_LPM = 100.0f;
constexpr float OHT_FULL_DISTANCE_MM = 200.0f;
constexpr float OHT_EMPTY_DISTANCE_MM = 1800.0f;

volatile uint32_t pulseCount = 0;
volatile bool burstPending = false;
uint32_t sequenceNumber = 0;
Preferences preferences;
uint32_t lastReportAt = 0;
uint32_t lastFlowSampleAt = 0;
uint32_t lastPulseSnapshot = 0;
float latestFlowLpm = 0.0f;
float cumulativeLiters = 0.0f;
bool overflowPending = false;

void IRAM_ATTR onFlowPulse() {
  ++pulseCount;
  if (latestFlowLpm > BURST_LIMIT_LPM) burstPending = true;
}

String hmacSha256(const String &message) {
  uint8_t digest[32];
  const mbedtls_md_info_t *info = mbedtls_md_info_from_type(MBEDTLS_MD_SHA256);
  mbedtls_md_hmac(info, reinterpret_cast<const unsigned char *>(DEVICE_HMAC_KEY), strlen(DEVICE_HMAC_KEY),
                  reinterpret_cast<const unsigned char *>(message.c_str()), message.length(), digest);
  char hex[65];
  for (size_t i = 0; i < sizeof(digest); ++i) snprintf(hex + i * 2, 3, "%02x", digest[i]);
  hex[64] = '\0';
  return String(hex);
}

float readDistanceMm() {
  digitalWrite(TRIG_PIN, LOW);
  delayMicroseconds(3);
  digitalWrite(TRIG_PIN, HIGH);
  delayMicroseconds(10);
  digitalWrite(TRIG_PIN, LOW);
  const unsigned long duration = pulseIn(ECHO_PIN, HIGH, 30000UL);
  if (duration == 0) return NAN;
  return duration * 0.1715f; // Round-trip acoustic distance in millimetres.
}

float readLevelPercent() {
  const float distance = readDistanceMm();
  if (isnan(distance)) return NAN;
  return constrain((OHT_EMPTY_DISTANCE_MM - distance) * 100.0f /
                   (OHT_EMPTY_DISTANCE_MM - OHT_FULL_DISTANCE_MM), 0.0f, 100.0f);
}

void updateFlowRate() {
  const uint32_t now = millis();
  const uint32_t elapsed = now - lastFlowSampleAt;
  if (elapsed < 1000) return;
  noInterrupts();
  const uint32_t currentPulses = pulseCount;
  interrupts();
  const uint32_t newPulses = currentPulses - lastPulseSnapshot;
  lastPulseSnapshot = currentPulses;
  const float liters = newPulses / PULSES_PER_LITER;
  latestFlowLpm = liters * 60000.0f / elapsed;
  cumulativeLiters += liters;
  lastFlowSampleAt = now;
  if (latestFlowLpm > BURST_LIMIT_LPM) burstPending = true;
}

bool postReading(const char *eventName = nullptr) {
  if (WiFi.status() != WL_CONNECTED) return false;
  JsonDocument payload;
  const uint64_t nowEpochMs = static_cast<uint64_t>(time(nullptr)) * 1000ULL;
  payload["deviceId"] = DEVICE_ID;
  payload["deviceType"] = DEVICE_KIND;
  if (strlen(BLOCK_ID)) payload["block"] = BLOCK_ID;
  payload["timestamp"] = nowEpochMs;
  payload["sequence"] = sequenceNumber;
  payload["flowLpm"] = latestFlowLpm;
  payload["cumulativeLiters"] = cumulativeLiters;
  if (!strcmp(DEVICE_KIND, "OHT") || !strcmp(DEVICE_KIND, "SUMP")) {
    const float distance = readDistanceMm();
    if (!isnan(distance)) {
      payload["distanceMm"] = distance;
      const float level = constrain((OHT_EMPTY_DISTANCE_MM - distance) * 100.0f /
                                    (OHT_EMPTY_DISTANCE_MM - OHT_FULL_DISTANCE_MM), 0.0f, 100.0f);
      payload["levelPercent"] = level;
    }
  }
  if (eventName) payload["event"] = eventName;
  String body;
  serializeJson(payload, body);
  const String requestTimestamp = String(nowEpochMs);
  const String signature = hmacSha256(requestTimestamp + "." + body);

  WiFiClientSecure client;
  client.setCACert(INGEST_ROOT_CA); // Pin trusted server CA; do not use setInsecure() in production.
  HTTPClient http;
  http.setTimeout(8000);
  if (!http.begin(client, INGEST_URL)) return false;
  http.addHeader("Content-Type", "application/json");
  http.addHeader("X-Device-Id", DEVICE_ID);
  http.addHeader("X-Device-Timestamp", requestTimestamp);
  http.addHeader("X-Device-Signature", signature);
  const int status = http.POST(body);
  http.end();
  if (status < 200 || status >= 300) return false;
  ++sequenceNumber;
  preferences.putUInt("sequence", sequenceNumber);
  preferences.putFloat("liters", cumulativeLiters);
  return true;
}

void connectWifi() {
  WiFi.mode(WIFI_STA);
  WiFi.setSleep(true);
  WiFi.begin(WIFI_SSID, WIFI_PASSWORD);
  const uint32_t started = millis();
  while (WiFi.status() != WL_CONNECTED && millis() - started < 15000) delay(100);
}

void setup() {
  Serial.begin(115200);
  preferences.begin("water-node", false);
  sequenceNumber = preferences.getUInt("sequence", 0);
  cumulativeLiters = preferences.getFloat("liters", 0.0f);
  pinMode(FLOW_PIN, INPUT_PULLUP);
  pinMode(TRIG_PIN, OUTPUT);
  pinMode(ECHO_PIN, INPUT);
  pinMode(OVERFLOW_PIN, INPUT_PULLUP);
  attachInterrupt(digitalPinToInterrupt(FLOW_PIN), onFlowPulse, RISING);
  connectWifi();
  configTime(0, 0, "pool.ntp.org", "time.google.com");
  lastReportAt = millis() - REPORT_INTERVAL_MS;
  lastFlowSampleAt = millis();
}

void loop() {
  updateFlowRate();
  if (digitalRead(OVERFLOW_PIN) == LOW) overflowPending = true;

  // Burst/float-switch events are sent immediately; retry on the next loop if offline.
  if (WiFi.status() != WL_CONNECTED && (burstPending || overflowPending)) connectWifi();
  if (overflowPending && postReading("OVERFLOW")) overflowPending = false;
  if (burstPending && postReading("BURST")) burstPending = false;

  if (millis() - lastReportAt >= REPORT_INTERVAL_MS) {
    if (WiFi.status() != WL_CONNECTED) connectWifi();
    if (WiFi.status() == WL_CONNECTED && postReading()) lastReportAt = millis();
    else lastReportAt = millis() - (REPORT_INTERVAL_MS - 30000UL); // retry in ~30 seconds
  }
  delay(100);
}