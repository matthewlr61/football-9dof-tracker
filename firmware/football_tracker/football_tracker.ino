/*
 * 9-DOF Football Flight Tracker — BLE 5.0 + 416 Hz SPI + 2 MB QSPI Flash + 5-Min Deep Sleep
 *
 * Hardware:
 *   - Adafruit Feather nRF52840 Express (#4062)
 *   - SparkFun 9DoF IMU Breakout (SEN-19895 v10): ISM330DHCX + MMC5983MA (4-Wire SPI, SPI_MODE0)
 *
 * Features (v2.0):
 *   - Locked 416 Hz 6-DOF + 104 Hz non-blocking Mag capture (8 MHz shared SPI_MODE0)
 *   - 2 MB onboard QSPI Flash ring buffer: stores up to 30 full 6-second throws + calibration
 *     across power cycles / deep sleep!
 *   - 5-minute idle auto-power-off (nRF52840 System OFF) with ISM330DHCX INT1 (D9)
 *     Wake-on-Motion (plus UserSw backup wake). Pick up or tap the ball to wake instantly.
 *
 * BLE Service: "Football-9DOF" (UUID: 9d0f0001-5b1e-4c7a-a921-1f8e4a3b0000)
 *   - 9d0f0002-... : Live 20 Hz 9-DOF + Status Telemetry (NOTIFY, 26 bytes)
 *   - 9d0f0003-... : Throw Buffer Bulk Download & Flash List (NOTIFY, up to 220 bytes/chunk)
 *   - 9d0f0004-... : Control Commands (WRITE):
 *       'A'          = Arm throw auto-trigger (saves to QSPI flash after catch)
 *       'T'          = Force 2.5s bench test throw (saves to QSPI flash)
 *       'S'          = Sync latest throw over BLE
 *       'S' + <slot> = Sync specific QSPI flash slot (0..29) over BLE
 *       'Q'          = Query / list all stored throws in QSPI flash
 *       'E'          = Erase all stored throws in QSPI flash (keeps calibration)
 *       'Z'          = Enter Deep Sleep immediately (test INT1 wake-on-motion)
 *       'L'          = Live 20 Hz preview mode
 *       'B'          = Print battery & QSPI status to USB Serial
 */

#include <Arduino.h>
#include <SPI.h>
#include <bluefruit.h>
#include <Adafruit_SPIFlashBase.h>
#include <SparkFun_ISM330DHCX.h>
#include <SparkFun_MMC5983MA_Arduino_Library.h>

// ============================================================================
// Hardware & Timing Configuration
// ============================================================================
static constexpr uint8_t PIN_ACS  = 5;
static constexpr uint8_t PIN_MCS  = 6;
static constexpr uint8_t PIN_INT1 = 9;
static constexpr uint8_t PIN_MINT = 10;

static constexpr uint16_t SAMPLE_RATE_HZ      = 416;
static constexpr uint32_t SAMPLE_PERIOD_US    = 2404; // 1e6 / 416 = 2403.85 us
static constexpr uint16_t PRE_TRIG_SAMPLES    = 208;  // 0.50 s windup pre-trigger
static constexpr uint16_t MAX_THROW_SAMPLES   = 2500; // 6.00 s total (~55 KB, fits 64 KB QSPI block)
static constexpr uint16_t TEST_THROW_SAMPLES  = 1040; // 2.50 s bench test

// Throw auto-trigger & catch-stop thresholds
static constexpr float    TRIG_ACCEL_G        = 3.5f;
static constexpr float    TRIG_GYRO_DPS       = 400.0f;
static constexpr uint16_t STILL_STOP_SAMPLES  = 250;  // ~0.60 s quiet after catch
static constexpr uint16_t MIN_RECORD_SAMPLES  = 624;  // ~1.50 s minimum post-trigger

// Deep sleep idle timeout: 5 minutes (300,000 ms) of no motion & no BLE commands
static constexpr uint32_t IDLE_SLEEP_MS       = 5UL * 60UL * 1000UL;
static constexpr float    MOTION_WAKE_GYR_DPS = 18.0f;
static constexpr float    MOTION_WAKE_ACC_G   = 0.18f; // deviation from 1.0g

// QSPI Flash Layout (2 MB GD25Q16C = 32 x 64 KB blocks)
static constexpr uint32_t FLASH_BLOCK_SIZE    = 65536UL;
static constexpr uint32_t FLASH_CFG_ADDR      = 0x000000UL; // Block 0 (sector 0)
static constexpr uint8_t  FLASH_MAX_SLOTS     = 30;         // Blocks 1..30 (0x010000..0x1E0000)
static constexpr uint32_t CFG_MAGIC           = 0x46394346UL; // "F9CF"

// ============================================================================
// Packed Binary Structs
// ============================================================================
enum TrackerState : uint8_t {
  STATE_LIVE        = 0,
  STATE_ARMED       = 1,
  STATE_RECORDING   = 2,
  STATE_THROW_READY = 3,
  STATE_SYNCING     = 4
};

struct __attribute__((packed)) ImuSample {
  uint32_t t_us;
  int16_t  ax, ay, az; // +/-16g raw (0.488 mg/LSB)
  int16_t  gx, gy, gz; // +/-4000 dps raw (140 mdps/LSB)
  int16_t  mx, my, mz; // +/-8 Gauss scaled (8.0/32768 G/LSB; MAG-Z negated)
}; // 22 bytes

struct __attribute__((packed)) LivePacket {
  uint8_t  state;
  uint8_t  battPct;
  uint16_t battMv;
  uint16_t throwCount;   // Number of stored throws in QSPI flash (or total since boot)
  uint16_t sampleCount;  // Samples in latest throw
  int16_t  ax, ay, az;
  int16_t  gx, gy, gz;
  int16_t  mx, my, mz;
}; // 26 bytes

struct __attribute__((packed)) ThrowHeader {
  char     magic[4]; // "F9DF"
  uint16_t throwId;
  uint16_t sampleCount;
  uint16_t preTriggerSamples;
  uint16_t sampleRateHz;
  uint32_t durationMs;
  uint32_t flags; // bit 0: MAG-Z aligned; bit 1: stored in QSPI; bits 8..15: slot index
}; // 20 bytes

struct __attribute__((packed)) ThrowFooter {
  char     magic[4]; // "DONE"
  uint32_t checksum;
}; // 8 bytes

struct __attribute__((packed)) PersistConfig {
  uint32_t magic;
  uint16_t version;
  uint16_t totalThrows;
  uint8_t  nextSlot;
  uint8_t  reserved[3];
  float    magOffset[3]; // Saved hard-iron offset (Gauss)
  float    gyroBias[3];  // Saved gyro zero-rate bias (dps)
  uint32_t crc;
};

struct __attribute__((packed)) FlashSlotSummary {
  uint8_t  slot;
  uint8_t  reserved;
  uint16_t throwId;
  uint16_t sampleCount;
  uint16_t durationMs;
}; // 8 bytes per valid slot

// ============================================================================
// BLE UUIDs & Objects
// ============================================================================
static const uint8_t UUID_SVC[16]  = {0x00,0x00,0x3b,0x4a,0x8e,0x1f,0x21,0xa9,0x7a,0x4c,0x1e,0x5b,0x01,0x00,0x0f,0x9d};
static const uint8_t UUID_LIVE[16] = {0x00,0x00,0x3b,0x4a,0x8e,0x1f,0x21,0xa9,0x7a,0x4c,0x1e,0x5b,0x02,0x00,0x0f,0x9d};
static const uint8_t UUID_BULK[16] = {0x00,0x00,0x3b,0x4a,0x8e,0x1f,0x21,0xa9,0x7a,0x4c,0x1e,0x5b,0x03,0x00,0x0f,0x9d};
static const uint8_t UUID_CTRL[16] = {0x00,0x00,0x3b,0x4a,0x8e,0x1f,0x21,0xa9,0x7a,0x4c,0x1e,0x5b,0x04,0x00,0x0f,0x9d};

BLEService        footballSvc(UUID_SVC);
BLECharacteristic liveChar(UUID_LIVE);
BLECharacteristic bulkChar(UUID_BULK);
BLECharacteristic ctrlChar(UUID_CTRL);
BLEDis            bledis;
BLEBas            blebas;

// ============================================================================
// QSPI Flash, Sensors & Buffers
// ============================================================================
Adafruit_FlashTransport_QSPI flashTransport;
Adafruit_SPIFlashBase        flash(&flashTransport);
bool          flashOK = false;
PersistConfig cfg;
uint8_t       storedThrowCount = 0;
int8_t        latestSlot       = -1;

SparkFun_ISM330DHCX_SPI myISM;
SFE_MMC5983MA           myMag;
bool ismOK = false;
bool magOK = false;

ImuSample preRing[PRE_TRIG_SAMPLES];
uint16_t  preHead   = 0;
uint16_t  preFilled = 0;

ImuSample throwBuf[MAX_THROW_SAMPLES];
uint16_t  throwSampleCount = 0;
uint16_t  throwPreCount    = 0;
uint32_t  throwStartUs     = 0;
uint16_t  targetMaxSamples = MAX_THROW_SAMPLES;
uint16_t  stillStreak      = 0;
uint32_t  nextSampleUs     = 0;

volatile TrackerState currentState  = STATE_LIVE;
volatile uint8_t      pendingCmd    = 0;
volatile int8_t       pendingArg    = -1;
volatile bool         bleActFlag    = false;

int16_t  lastMx = 0, lastMy = 0, lastMz = 0;
uint16_t lastBattMv    = 3700;
uint8_t  lastBattPct   = 100;
uint32_t lastActivityMs = 0;

// ============================================================================
// Raw SPI Helper for Low-Level Wake-on-Motion Configuration
// ============================================================================
static inline void ismWriteRegRaw(uint8_t reg, uint8_t val) {
  SPI.beginTransaction(SPISettings(4000000, MSBFIRST, SPI_MODE0));
  digitalWrite(PIN_ACS, LOW);
  SPI.transfer(reg & 0x7F);
  SPI.transfer(val);
  digitalWrite(PIN_ACS, HIGH);
  SPI.endTransaction();
}

static inline uint8_t ismReadRegRaw(uint8_t reg) {
  SPI.beginTransaction(SPISettings(4000000, MSBFIRST, SPI_MODE0));
  digitalWrite(PIN_ACS, LOW);
  SPI.transfer(reg | 0x80);
  uint8_t v = SPI.transfer(0x00);
  digitalWrite(PIN_ACS, HIGH);
  SPI.endTransaction();
  return v;
}

// ============================================================================
// QSPI Flash Persistence Helpers
// ============================================================================
uint32_t calcChecksum(const uint8_t* ptr, uint32_t len) {
  uint32_t c = 0;
  for (uint32_t i = 0; i < len; i++) {
    c = (c * 31u) + ptr[i];
  }
  return c;
}

uint32_t slotAddr(uint8_t slot) {
  return (uint32_t)(slot + 1) * FLASH_BLOCK_SIZE;
}

void saveConfig() {
  if (!flashOK) return;
  cfg.magic   = CFG_MAGIC;
  cfg.version = 1;
  cfg.crc     = calcChecksum(reinterpret_cast<const uint8_t*>(&cfg), sizeof(cfg) - sizeof(cfg.crc));
  flash.eraseSector(0);
  flash.waitUntilReady();
  flash.writeBuffer(FLASH_CFG_ADDR, reinterpret_cast<const uint8_t*>(&cfg), sizeof(cfg));
  flash.waitUntilReady();
}

void scanFlashSlots() {
  storedThrowCount = 0;
  latestSlot       = -1;
  uint16_t bestId  = 0;
  uint16_t bestCnt = 0;

  if (!flashOK) return;

  for (uint8_t s = 0; s < FLASH_MAX_SLOTS; s++) {
    ThrowHeader h;
    flash.readBuffer(slotAddr(s), reinterpret_cast<uint8_t*>(&h), sizeof(h));
    if (memcmp(h.magic, "F9DF", 4) == 0 && h.sampleCount > 0 && h.sampleCount <= MAX_THROW_SAMPLES) {
      storedThrowCount++;
      if (latestSlot < 0 || h.throwId >= bestId) {
        bestId     = h.throwId;
        bestCnt    = h.sampleCount;
        latestSlot = (int8_t)s;
      }
    }
  }
  if (latestSlot >= 0) {
    throwSampleCount = bestCnt;
  }
}

void setupFlash() {
  if (!flash.begin()) {
    Serial.println("[FAIL] 2MB QSPI Flash init failed!");
    return;
  }
  flashOK = true;
  Serial.print("[OK] QSPI Flash JEDEC=0x");
  Serial.print(flash.getJEDECID(), HEX);
  Serial.print(" size=");
  Serial.print(flash.size() / 1024);
  Serial.println(" KB");

  flash.readBuffer(FLASH_CFG_ADDR, reinterpret_cast<uint8_t*>(&cfg), sizeof(cfg));
  uint32_t expectCrc = calcChecksum(reinterpret_cast<const uint8_t*>(&cfg), sizeof(cfg) - sizeof(cfg.crc));
  if (cfg.magic != CFG_MAGIC || cfg.crc != expectCrc || cfg.nextSlot >= FLASH_MAX_SLOTS) {
    memset(&cfg, 0, sizeof(cfg));
    cfg.magic   = CFG_MAGIC;
    cfg.version = 1;
    saveConfig();
    Serial.println("[FLASH] Initialized fresh config sector");
  }

  scanFlashSlots();
  Serial.print("[FLASH] Stored throws=");
  Serial.print(storedThrowCount);
  Serial.print(" | totalThrows=");
  Serial.print(cfg.totalThrows);
  Serial.print(" | latestSlot=");
  Serial.println(latestSlot);
}

bool saveThrowToFlash() {
  if (!flashOK || throwSampleCount == 0) return false;

  uint8_t slot = cfg.nextSlot % FLASH_MAX_SLOTS;
  uint32_t addr = slotAddr(slot);

  ThrowHeader hdr;
  memcpy(hdr.magic, "F9DF", 4);
  hdr.throwId           = cfg.totalThrows;
  hdr.sampleCount       = throwSampleCount;
  hdr.preTriggerSamples = throwPreCount;
  hdr.sampleRateHz      = SAMPLE_RATE_HZ;
  hdr.durationMs        = throwBuf[throwSampleCount - 1].t_us / 1000UL;
  hdr.flags             = 0x0003u | ((uint32_t)slot << 8); // bit0=MAG-Z aligned, bit1=QSPI

  uint32_t dataBytes = (uint32_t)throwSampleCount * sizeof(ImuSample);
  ThrowFooter ftr;
  memcpy(ftr.magic, "DONE", 4);
  ftr.checksum = calcChecksum(reinterpret_cast<const uint8_t*>(throwBuf), dataBytes);

  uint32_t t0 = millis();
  flash.eraseBlock(slot + 1);
  flash.waitUntilReady();
  flash.writeBuffer(addr, reinterpret_cast<const uint8_t*>(&hdr), sizeof(hdr));
  flash.writeBuffer(addr + sizeof(hdr), reinterpret_cast<const uint8_t*>(throwBuf), dataBytes);
  flash.writeBuffer(addr + sizeof(hdr) + dataBytes, reinterpret_cast<const uint8_t*>(&ftr), sizeof(ftr));
  flash.waitUntilReady();

  latestSlot = (int8_t)slot;
  cfg.nextSlot = (slot + 1) % FLASH_MAX_SLOTS;
  saveConfig();
  scanFlashSlots();

  Serial.print("[FLASH] Saved throw #");
  Serial.print(hdr.throwId);
  Serial.print(" to slot ");
  Serial.print(slot);
  Serial.print(" (");
  Serial.print(throwSampleCount);
  Serial.print(" samples in ");
  Serial.print(millis() - t0);
  Serial.println(" ms)");
  return true;
}

bool loadThrowFromFlash(uint8_t slot, ThrowHeader &hdrOut, ThrowFooter &ftrOut) {
  if (!flashOK || slot >= FLASH_MAX_SLOTS) return false;
  uint32_t addr = slotAddr(slot);
  flash.readBuffer(addr, reinterpret_cast<uint8_t*>(&hdrOut), sizeof(hdrOut));
  if (memcmp(hdrOut.magic, "F9DF", 4) != 0 || hdrOut.sampleCount == 0 || hdrOut.sampleCount > MAX_THROW_SAMPLES) {
    return false;
  }
  uint32_t dataBytes = (uint32_t)hdrOut.sampleCount * sizeof(ImuSample);
  flash.readBuffer(addr + sizeof(hdrOut), reinterpret_cast<uint8_t*>(throwBuf), dataBytes);
  flash.readBuffer(addr + sizeof(hdrOut) + dataBytes, reinterpret_cast<uint8_t*>(&ftrOut), sizeof(ftrOut));
  throwSampleCount = hdrOut.sampleCount;
  throwPreCount    = hdrOut.preTriggerSamples;
  return (memcmp(ftrOut.magic, "DONE", 4) == 0);
}

void eraseAllFlashThrows() {
  if (!flashOK) return;
  Serial.println("[FLASH] Erasing all throw slots...");
  for (uint8_t s = 0; s < FLASH_MAX_SLOTS; s++) {
    ThrowHeader h;
    flash.readBuffer(slotAddr(s), reinterpret_cast<uint8_t*>(&h), sizeof(h));
    if (memcmp(h.magic, "F9DF", 4) == 0) {
      flash.eraseBlock(s + 1);
      flash.waitUntilReady();
    }
  }
  cfg.nextSlot = 0;
  saveConfig();
  storedThrowCount = 0;
  latestSlot       = -1;
  throwSampleCount = 0;
  Serial.println("[FLASH] All throw slots erased (calibration preserved)");
}

// ============================================================================
// Deep Sleep (5-Minute Idle System OFF + ISM330DHCX INT1 Wake-on-Motion)
// ============================================================================
void enterDeepSleep() {
  Serial.println("[SLEEP] Idle timeout / sleep command -> configuring INT1 Wake-on-Motion & System OFF...");
  Serial.flush();

  // Turn off BLE cleanly
  Bluefruit.Advertising.stop();
  if (Bluefruit.connected()) {
    Bluefruit.disconnect(Bluefruit.connHandle());
    delay(40);
  }

  // Put magnetometer into ultra-low-power standby (<1 uA)
  if (magOK) {
    myMag.disableContinuousMode();
  }

  // Configure ISM330DHCX for ultra-low-power Wake-on-Motion on INT1 (Feather D9)
  if (ismOK) {
    ismWriteRegRaw(0x11, 0x00); // CTRL2_G: Gyro OFF (saves ~650 uA)
    ismWriteRegRaw(0x10, 0x20); // CTRL1_XL: Accel 26 Hz, +/-2g (~40 uA)
    ismWriteRegRaw(0x56, 0x00); // TAP_CFG0: Slope filter, non-latched
    ismWriteRegRaw(0x5C, 0x00); // WAKE_UP_DUR: 1 LSB = FS/64 = 31.25 mg, dur = 0
    ismWriteRegRaw(0x5B, 0x06); // WAKE_UP_THS: 6 * 31.25 mg = ~0.19g pickup/tap wakes ball
    ismWriteRegRaw(0x58, 0x80); // TAP_CFG2: INTERRUPTS_ENABLE = 1
    ismWriteRegRaw(0x5E, 0x20); // MD1_CFG: INT1_WU = 1 (route Wake-Up to INT1)
    delay(60);                  // Let slope filter settle
    (void)ismReadRegRaw(0x1B);  // Clear WAKE_UP_SRC
  }

  // De-init QSPI Flash peripheral to save power
  if (flashOK) {
    flash.end();
  }

  // LEDs OFF
  digitalWrite(LED_RED, LOW);
  digitalWrite(LED_BLUE, LOW);

  // Configure nRF52840 GPIO SENSE wakeups:
  //   1. INT1 (D9) rising HIGH from ISM330DHCX Wake-on-Motion
  //   2. UserSw (PIN_BUTTON1) pressed LOW as manual backup
  nrf_gpio_cfg_sense_input(g_ADigitalPinMap[PIN_INT1], NRF_GPIO_PIN_PULLDOWN, NRF_GPIO_PIN_SENSE_HIGH);
  nrf_gpio_cfg_sense_input(g_ADigitalPinMap[PIN_BUTTON1], NRF_GPIO_PIN_PULLUP, NRF_GPIO_PIN_SENSE_LOW);

  delay(20);
  sd_power_system_off();
  while (1) { __WFE(); }
}

// ============================================================================
// Battery & Sensor Acquisition
// ============================================================================
void updateBattery() {
  analogReference(AR_INTERNAL_3_0);
  analogReadResolution(12);
  delay(1);
  uint32_t raw = analogRead(PIN_VBAT);
  float mv = (raw * 3000.0f / 4096.0f) * 2.0f;
  lastBattMv = (uint16_t)mv;
  if (mv >= 4150.0f)      lastBattPct = 100;
  else if (mv <= 3300.0f) lastBattPct = 0;
  else                    lastBattPct = (uint8_t)(((mv - 3300.0f) / 850.0f) * 100.0f);
  blebas.write(lastBattPct);
}

inline int16_t clampI16(int32_t v) {
  if (v > 32767) return 32767;
  if (v < -32768) return -32768;
  return (int16_t)v;
}

void readMagNonBlocking() {
  if (!magOK) return;
  uint32_t rx = 131072, ry = 131072, rz = 131072;
  if (myMag.readFieldsXYZ(&rx, &ry, &rz)) {
    int32_t sx = ((int32_t)rx - 131072) >> 2;
    int32_t sy = ((int32_t)ry - 131072) >> 2;
    int32_t sz = -(((int32_t)rz - 131072) >> 2); // Negate MAG-Z to match ACC-Z!
    lastMx = clampI16(sx);
    lastMy = clampI16(sy);
    lastMz = clampI16(sz);
  }
}

void readSample(ImuSample &out, bool updateMag) {
  out.t_us = micros();
  if (ismOK) {
    sfe_ism_raw_data_t ra, rg;
    myISM.getRawAccel(&ra);
    myISM.getRawGyro(&rg);
    out.ax = ra.xData; out.ay = ra.yData; out.az = ra.zData;
    out.gx = rg.xData; out.gy = rg.yData; out.gz = rg.zData;
  } else {
    out.ax = out.ay = out.az = 0;
    out.gx = out.gy = out.gz = 0;
  }
  if (updateMag) readMagNonBlocking();
  out.mx = lastMx; out.my = lastMy; out.mz = lastMz;
}

// ============================================================================
// Throw Recording & BLE Bulk Streaming
// ============================================================================
void startRecording(uint16_t maxSamples, bool includePreRing) {
  throwSampleCount = 0;
  throwPreCount    = 0;
  stillStreak      = 0;
  targetMaxSamples = (maxSamples <= MAX_THROW_SAMPLES) ? maxSamples : MAX_THROW_SAMPLES;

  if (includePreRing && preFilled > 0) {
    uint16_t startIdx = (preFilled < PRE_TRIG_SAMPLES) ? 0 : preHead;
    uint32_t baseUs   = preRing[startIdx].t_us;
    throwStartUs      = baseUs;
    for (uint16_t i = 0; i < preFilled; i++) {
      uint16_t idx = (startIdx + i) % PRE_TRIG_SAMPLES;
      throwBuf[throwSampleCount] = preRing[idx];
      throwBuf[throwSampleCount].t_us = preRing[idx].t_us - baseUs;
      throwSampleCount++;
    }
    throwPreCount = preFilled;
  } else {
    throwStartUs = micros();
  }

  nextSampleUs   = micros();
  lastActivityMs = millis();
  currentState   = STATE_RECORDING;
  Serial.print("[THROW] Recording started (pre=");
  Serial.print(throwPreCount);
  Serial.println(" samples)");
}

void finishRecording() {
  cfg.totalThrows++;
  lastActivityMs = millis();
  saveThrowToFlash();
  currentState = STATE_THROW_READY;
  Serial.print("[THROW] Done #");
  Serial.print(cfg.totalThrows);
  Serial.print(" | samples=");
  Serial.println(throwSampleCount);
}

void sendFlashListOverBLE() {
  if (!Bluefruit.connected()) return;
  uint8_t buf[244];
  memcpy(buf, "LIST", 4);
  buf[4] = storedThrowCount;
  buf[5] = (uint8_t)(latestSlot >= 0 ? latestSlot : 0xFF);
  uint16_t pos = 6;

  if (flashOK) {
    for (uint8_t s = 0; s < FLASH_MAX_SLOTS && (pos + sizeof(FlashSlotSummary)) <= sizeof(buf); s++) {
      ThrowHeader h;
      flash.readBuffer(slotAddr(s), reinterpret_cast<uint8_t*>(&h), sizeof(h));
      if (memcmp(h.magic, "F9DF", 4) == 0 && h.sampleCount > 0 && h.sampleCount <= MAX_THROW_SAMPLES) {
        FlashSlotSummary sum;
        sum.slot        = s;
        sum.reserved    = 0;
        sum.throwId     = h.throwId;
        sum.sampleCount = h.sampleCount;
        sum.durationMs  = (uint16_t)min(h.durationMs, 65535UL);
        memcpy(buf + pos, &sum, sizeof(sum));
        pos += sizeof(sum);
      }
    }
  }
  bulkChar.notify(buf, pos);
  Serial.print("[BLE] Sent QSPI throw list (count=");
  Serial.print(storedThrowCount);
  Serial.println(")");
}

void streamThrowOverBLE(int8_t requestedSlot) {
  if (!Bluefruit.connected()) return;

  ThrowHeader hdr;
  ThrowFooter ftr;
  bool loadedFromFlash = false;

  int8_t slotToLoad = (requestedSlot >= 0) ? requestedSlot : latestSlot;
  if (flashOK && slotToLoad >= 0) {
    loadedFromFlash = loadThrowFromFlash((uint8_t)slotToLoad, hdr, ftr);
  }

  if (!loadedFromFlash) {
    if (throwSampleCount == 0) {
      Serial.println("[BLE] No throw stored to sync");
      return;
    }
    memcpy(hdr.magic, "F9DF", 4);
    hdr.throwId           = cfg.totalThrows;
    hdr.sampleCount       = throwSampleCount;
    hdr.preTriggerSamples = throwPreCount;
    hdr.sampleRateHz      = SAMPLE_RATE_HZ;
    hdr.durationMs        = throwBuf[throwSampleCount - 1].t_us / 1000UL;
    hdr.flags             = 0x0001u;
  }

  currentState   = STATE_SYNCING;
  lastActivityMs = millis();

  uint8_t retries = 0;
  while (!bulkChar.notify(&hdr, sizeof(hdr)) && Bluefruit.connected() && retries++ < 40) delay(5);

  uint32_t checksum = 0;
  const uint16_t perChunk = 10; // 220 bytes/notification
  uint16_t idx = 0;
  while (idx < hdr.sampleCount && Bluefruit.connected()) {
    uint16_t n = min((uint16_t)(hdr.sampleCount - idx), perChunk);
    const uint8_t* ptr = reinterpret_cast<const uint8_t*>(&throwBuf[idx]);
    uint16_t bytes = n * sizeof(ImuSample);
    for (uint16_t b = 0; b < bytes; b++) checksum = (checksum * 31u) + ptr[b];

    retries = 0;
    while (!bulkChar.notify(ptr, bytes) && Bluefruit.connected() && retries++ < 80) delay(4);
    idx += n;
    delay(4);
  }

  memcpy(ftr.magic, "DONE", 4);
  ftr.checksum = checksum;
  retries = 0;
  while (!bulkChar.notify(&ftr, sizeof(ftr)) && Bluefruit.connected() && retries++ < 40) delay(5);

  Serial.print("[BLE] Synced throw #");
  Serial.print(hdr.throwId);
  Serial.print(" (");
  Serial.print(hdr.sampleCount);
  Serial.print(" samples, chk=0x");
  Serial.print(checksum, HEX);
  Serial.println(")");
  lastActivityMs = millis();
  currentState   = STATE_THROW_READY;
}

// ============================================================================
// BLE Callbacks & Command Handler
// ============================================================================
void onBleConnect(uint16_t connHandle) {
  BLEConnection* conn = Bluefruit.Connection(connHandle);
  conn->requestPHY(BLE_GAP_PHY_2MBPS);
  conn->requestDataLengthUpdate();
  conn->requestMtuExchange(247);
  conn->requestConnectionParameter(6);
  bleActFlag = true;
  Serial.println("[BLE] Central connected (2M PHY + 247 MTU)");
}

void onBleDisconnect(uint16_t connHandle, uint8_t reason) {
  (void)connHandle;
  Serial.print("[BLE] Disconnected (reason=0x");
  Serial.print(reason, HEX);
  Serial.println(")");
  if (currentState == STATE_SYNCING) currentState = STATE_THROW_READY;
}

void onCtrlWrite(uint16_t connHandle, BLECharacteristic* chr, uint8_t* data, uint16_t len) {
  (void)connHandle; (void)chr;
  if (len == 0) return;
  pendingCmd = data[0];
  pendingArg = (len >= 2) ? (int8_t)data[1] : -1;
  bleActFlag = true;
}

void handleCommand(uint8_t cmd, int8_t arg) {
  lastActivityMs = millis();
  switch (cmd) {
    case 'A': case 'a':
      preHead = 0; preFilled = 0;
      nextSampleUs = micros();
      currentState = STATE_ARMED;
      Serial.println("[CMD] ARMED for throw auto-trigger (416 Hz -> QSPI)");
      break;
    case 'T': case 't':
      startRecording(TEST_THROW_SAMPLES, false);
      Serial.println("[CMD] Forced 2.5s bench test throw -> QSPI");
      break;
    case 'S': case 's':
      if (currentState != STATE_RECORDING) streamThrowOverBLE(arg);
      break;
    case 'Q': case 'q':
      sendFlashListOverBLE();
      break;
    case 'E': case 'e':
      if (currentState != STATE_RECORDING) eraseAllFlashThrows();
      break;
    case 'Z': case 'z':
      enterDeepSleep();
      break;
    case 'L': case 'l':
      currentState = STATE_LIVE;
      Serial.println("[CMD] Live 20 Hz preview mode");
      break;
    case 'B': case 'b':
      updateBattery();
      Serial.print("[STATUS] Batt="); Serial.print(lastBattMv);
      Serial.print("mV ("); Serial.print(lastBattPct);
      Serial.print("%) | QSPI throws="); Serial.print(storedThrowCount);
      Serial.print("/30 | idle="); Serial.print((millis() - lastActivityMs) / 1000);
      Serial.println("s");
      break;
  }
}

// ============================================================================
// Setup
// ============================================================================
void setupSensors() {
  pinMode(PIN_ACS, OUTPUT);
  pinMode(PIN_MCS, OUTPUT);
  digitalWrite(PIN_ACS, HIGH);
  digitalWrite(PIN_MCS, HIGH);
  pinMode(PIN_INT1, INPUT);
  pinMode(PIN_MINT, INPUT);

  SPI.begin();
  delay(30);

  // 8 MHz shared SPI_MODE0 (both ISM330DHCX and MMC5983MA support up to 10 MHz)
  SPISettings sharedSpi(8000000, MSBFIRST, SPI_MODE0);

  if (myISM.begin(SPI, sharedSpi, PIN_ACS)) {
    myISM.deviceReset();
    uint32_t rt = millis();
    while (!myISM.getDeviceReset() && (millis() - rt < 500)) delay(1);
    delay(40);
    myISM.setDeviceConfig();
    myISM.setBlockDataUpdate();
    myISM.setAccelDataRate(ISM_XL_ODR_416Hz);
    myISM.setAccelFullScale(ISM_16g);
    myISM.setGyroDataRate(ISM_GY_ODR_416Hz);
    myISM.setGyroFullScale(ISM_4000dps);
    myISM.setAccelFilterLP2();
    myISM.setAccelSlopeFilter(ISM_LP_ODR_DIV_100);
    myISM.setGyroFilterLP1();
    myISM.setGyroLP1Bandwidth(ISM_MEDIUM);
    delay(80);
    ismOK = true;
    Serial.println("[OK] ISM330DHCX online (416 Hz, +/-16g, +/-4000 dps, 8 MHz SPI_MODE0)");
  } else {
    Serial.println("[FAIL] ISM330DHCX init failed!");
  }

  for (int attempt = 0; attempt < 3; attempt++) {
    if (myMag.begin(PIN_MCS, sharedSpi)) {
      myMag.softReset();
      delay(20);
      myMag.setFilterBandwidth(200);
      myMag.setContinuousModeFrequency(200);
      myMag.enableAutomaticSetReset();
      myMag.enableContinuousMode();
      magOK = true;
      Serial.println("[OK] MMC5983MA online (200 Hz continuous, MAG-Z inverted)");
      break;
    }
    myMag.softReset();
    delay(100);
  }
  if (!magOK) Serial.println("[FAIL] MMC5983MA init failed!");
}

void setupBLE() {
  Bluefruit.configPrphBandwidth(BANDWIDTH_MAX);
  Bluefruit.begin();
  Bluefruit.setTxPower(8);
  Bluefruit.setName("Football-9DOF");
  Bluefruit.Periph.setConnectCallback(onBleConnect);
  Bluefruit.Periph.setDisconnectCallback(onBleDisconnect);

  bledis.setManufacturer("SpiralLab");
  bledis.setModel("Feather-nRF52840-9DOF-v2");
  bledis.begin();

  blebas.begin();
  updateBattery();

  footballSvc.begin();

  liveChar.setProperties(CHR_PROPS_NOTIFY | CHR_PROPS_READ);
  liveChar.setPermission(SECMODE_OPEN, SECMODE_NO_ACCESS);
  liveChar.setFixedLen(sizeof(LivePacket));
  liveChar.begin();

  bulkChar.setProperties(CHR_PROPS_NOTIFY);
  bulkChar.setPermission(SECMODE_OPEN, SECMODE_NO_ACCESS);
  bulkChar.setMaxLen(244);
  bulkChar.begin();

  ctrlChar.setProperties(CHR_PROPS_WRITE | CHR_PROPS_WRITE_WO_RESP);
  ctrlChar.setPermission(SECMODE_NO_ACCESS, SECMODE_OPEN);
  ctrlChar.setMaxLen(20);
  ctrlChar.setWriteCallback(onCtrlWrite);
  ctrlChar.begin();

  Bluefruit.Advertising.addFlags(BLE_GAP_ADV_FLAGS_LE_ONLY_GENERAL_DISC_MODE);
  Bluefruit.Advertising.addTxPower();
  Bluefruit.Advertising.addService(footballSvc);
  Bluefruit.ScanResponse.addName();
  Bluefruit.Advertising.restartOnDisconnect(true);
  Bluefruit.Advertising.setInterval(32, 244);
  Bluefruit.Advertising.setFastTimeout(30);
  Bluefruit.Advertising.start(0);

  Serial.println("[BLE] Advertising as 'Football-9DOF' (+8 dBm, 247-byte MTU)");
}

void setup() {
  pinMode(LED_RED, OUTPUT);
  digitalWrite(LED_RED, HIGH);

  Serial.begin(115200);
  uint32_t t0 = millis();
  while (!Serial && (millis() - t0 < 1500)) delay(10);

  Serial.println("\n=== 9-DOF Football Tracker — v2.0 (BLE 5.0 + 2MB QSPI + 5-Min Deep Sleep) ===");
  setupFlash();
  setupSensors();
  setupBLE();
  lastActivityMs = millis();
  digitalWrite(LED_RED, LOW);
}

// ============================================================================
// Main Real-Time Loop
// ============================================================================
void loop() {
  if (bleActFlag) {
    bleActFlag = false;
    lastActivityMs = millis();
  }
  if (pendingCmd != 0) {
    uint8_t c = pendingCmd;
    int8_t  a = pendingArg;
    pendingCmd = 0;
    pendingArg = -1;
    handleCommand(c, a);
  }
  if (Serial.available()) {
    handleCommand((uint8_t)Serial.read(), -1);
  }

  // Periodic battery update every 10s when not recording
  static uint32_t lastBattMs = 0;
  if (currentState != STATE_RECORDING && (millis() - lastBattMs >= 10000)) {
    lastBattMs = millis();
    updateBattery();
  }

  // Phase-locked 416 Hz acquisition (ARMED or RECORDING)
  static uint8_t magDecim = 0;
  if (currentState == STATE_ARMED || currentState == STATE_RECORDING) {
    uint32_t nowUs = micros();
    if ((int32_t)(nowUs - nextSampleUs) >= 0) {
      nextSampleUs += SAMPLE_PERIOD_US;
      if ((int32_t)(nowUs - nextSampleUs) > (int32_t)(SAMPLE_PERIOD_US * 4)) {
        nextSampleUs = nowUs + SAMPLE_PERIOD_US; // Resync if lagged
      }

      bool doMag = ((magDecim++ & 0x03) == 0); // 104 Hz non-blocking mag
      ImuSample s;
      readSample(s, doMag);

      float ax = s.ax * 0.000488f, ay = s.ay * 0.000488f, az = s.az * 0.000488f;
      float gx = s.gx * 0.140f,    gy = s.gy * 0.140f,    gz = s.gz * 0.140f;
      float aMag = sqrtf(ax*ax + ay*ay + az*az);
      float gMag = sqrtf(gx*gx + gy*gy + gz*gz);

      if (gMag > MOTION_WAKE_GYR_DPS || fabsf(aMag - 1.0f) > MOTION_WAKE_ACC_G) {
        lastActivityMs = millis();
      }

      if (currentState == STATE_ARMED) {
        preRing[preHead] = s;
        preHead = (preHead + 1) % PRE_TRIG_SAMPLES;
        if (preFilled < PRE_TRIG_SAMPLES) preFilled++;

        if (aMag >= TRIG_ACCEL_G || gMag >= TRIG_GYRO_DPS) {
          startRecording(MAX_THROW_SAMPLES, true);
        }
      } else if (currentState == STATE_RECORDING) {
        digitalWrite(LED_RED, HIGH);
        s.t_us = nowUs - throwStartUs;
        if (throwSampleCount < targetMaxSamples) {
          throwBuf[throwSampleCount++] = s;
        }

        if (targetMaxSamples == MAX_THROW_SAMPLES &&
            throwSampleCount > (uint16_t)(throwPreCount + MIN_RECORD_SAMPLES)) {
          if (gMag < 25.0f && aMag > 0.80f && aMag < 1.25f) {
            stillStreak++;
          } else {
            stillStreak = 0;
          }
          if (stillStreak >= STILL_STOP_SAMPLES) {
            digitalWrite(LED_RED, LOW);
            finishRecording();
          }
        }

        if (throwSampleCount >= targetMaxSamples) {
          digitalWrite(LED_RED, LOW);
          finishRecording();
        }
      }
    }
  }

  // 20 Hz Live Telemetry & Idle Motion Monitor (when not actively recording)
  static uint32_t lastLiveMs = 0;
  if (currentState != STATE_RECORDING && (millis() - lastLiveMs >= 50)) {
    lastLiveMs = millis();

    ImuSample s;
    readSample(s, true);

    // Keep idle timer reset whenever ball is moved
    float ax = s.ax * 0.000488f, ay = s.ay * 0.000488f, az = s.az * 0.000488f;
    float gx = s.gx * 0.140f,    gy = s.gy * 0.140f,    gz = s.gz * 0.140f;
    float aMag = sqrtf(ax*ax + ay*ay + az*az);
    float gMag = sqrtf(gx*gx + gy*gy + gz*gz);
    if (gMag > MOTION_WAKE_GYR_DPS || fabsf(aMag - 1.0f) > MOTION_WAKE_ACC_G) {
      lastActivityMs = millis();
    }

    LivePacket pkt;
    pkt.state       = (uint8_t)currentState;
    pkt.battPct     = lastBattPct;
    pkt.battMv      = lastBattMv;
    pkt.throwCount  = storedThrowCount;
    pkt.sampleCount = throwSampleCount;
    pkt.ax = s.ax; pkt.ay = s.ay; pkt.az = s.az;
    pkt.gx = s.gx; pkt.gy = s.gy; pkt.gz = s.gz;
    pkt.mx = s.mx; pkt.my = s.my; pkt.mz = s.mz;

    if (Bluefruit.connected()) {
      liveChar.notify(&pkt, sizeof(pkt));
    }

    if (currentState == STATE_ARMED) {
      digitalWrite(LED_RED, ((millis() / 250) % 2) == 0 ? HIGH : LOW);
    }

    // 5-Minute Idle Auto-Power-Off (System OFF + INT1 Wake-on-Motion)
    if ((millis() - lastActivityMs) >= IDLE_SLEEP_MS) {
      enterDeepSleep();
    }
  }
}
