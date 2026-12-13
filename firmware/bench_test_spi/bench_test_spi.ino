/*
 * 9-DOF Football Flight Tracker — SPI Bench-Test Firmware
 * Hardware:
 *   - Adafruit Feather nRF52840 Express (#4062)
 *   - SparkFun 9DoF IMU Breakout (SEN-19895 v10): ISM330DHCX + MMC5983MA
 *
 * Exact SPI Wiring (Front-side silkscreen labels):
 *   Feather 3V   -> SEN-19895 3V3
 *   Feather Gnd  -> SEN-19895 GND
 *   Feather SCK  -> SEN-19895 SCL
 *   Feather MO   -> SEN-19895 SDA (PICO on back)
 *   Feather MI   -> SEN-19895 POCI
 *   Feather 5    -> SEN-19895 ACS  (ISM330DHCX CS)
 *   Feather 6    -> SEN-19895 MCS  (MMC5983MA CS)
 *   Feather 9    -> SEN-19895 INT1 (optional)
 *   Feather 10   -> SEN-19895 MINT (optional)
 *
 * Required back-side jumper cuts on SEN-19895 v10 for SPI:
 *   - CUT ACC (0x6B) trace (frees POCI/MISO from 3.3V)
 *   - CUT I2C (both traces)
 *   - DO NOT CUT SDX / SCX
 */

#include <Arduino.h>
#include <SPI.h>
#include <SparkFun_ISM330DHCX.h>
#include <SparkFun_MMC5983MA_Arduino_Library.h>

// Pin Definitions
static constexpr uint8_t PIN_ACS  = 5;
static constexpr uint8_t PIN_MCS  = 6;
static constexpr uint8_t PIN_INT1 = 9;
static constexpr uint8_t PIN_MINT = 10;

// Sensor Objects
SparkFun_ISM330DHCX_SPI myISM;
SFE_MMC5983MA           myMag;

sfe_ism_data_t accelData;
sfe_ism_data_t gyroData;

bool ismOK = false;
bool magOK = false;

// Low-level SPI single-register read for boot diagnostics
uint8_t spiReadReg(uint8_t csPin, uint8_t regAddr, uint8_t spiMode = SPI_MODE0) {
  SPI.beginTransaction(SPISettings(1000000, MSBFIRST, spiMode));
  digitalWrite(csPin, LOW);
  SPI.transfer(regAddr | 0x80);
  uint8_t val = SPI.transfer(0x00);
  digitalWrite(csPin, HIGH);
  SPI.endTransaction();
  return val;
}

void printDiagHint(const char* name, uint8_t got, uint8_t expected) {
  Serial.print("[DIAG] ");
  Serial.print(name);
  Serial.print(" WHO_AM_I = 0x");
  if (got < 0x10) Serial.print("0");
  Serial.print(got, HEX);
  Serial.print(" (expected 0x");
  Serial.print(expected, HEX);
  Serial.println(")");

  if (got == expected) {
    Serial.println("       -> PASS!");
  } else if (got == 0xFF) {
    Serial.println("       -> 0xFF: MISO/POCI stuck HIGH! Check ACC 0x6B jumper cut & POCI->MI wiring.");
  } else if (got == 0x00) {
    Serial.println("       -> 0x00: No response! Check 3V->3V3, Gnd->GND, SCK->SCL, MO->SDA, CS pin.");
  } else {
    Serial.println("       -> Unexpected byte! Check SPI wiring / bus contention between ACS and MCS.");
  }
}

void setup() {
  pinMode(LED_BUILTIN, OUTPUT);
  digitalWrite(LED_BUILTIN, HIGH);

  // De-select BOTH SPI chips BEFORE starting SPI bus
  pinMode(PIN_ACS, OUTPUT);
  pinMode(PIN_MCS, OUTPUT);
  digitalWrite(PIN_ACS, HIGH);
  digitalWrite(PIN_MCS, HIGH);

  pinMode(PIN_INT1, INPUT);
  pinMode(PIN_MINT, INPUT);

  Serial.begin(115200);
  // Wait up to 4 seconds for USB Serial so board still runs standalone
  uint32_t t0 = millis();
  while (!Serial && (millis() - t0 < 4000)) {
    delay(10);
  }

  Serial.println();
  Serial.println("====================================================");
  Serial.println("  9-DOF Football Tracker — SPI Bench Test (v1.0)");
  Serial.println("====================================================");

  SPI.begin();
  delay(50);

  // --- Step 1: Raw SPI Register Diagnostics (both chips support SPI_MODE0) ---
  uint8_t ismId = spiReadReg(PIN_ACS, 0x0F, SPI_MODE0);
  printDiagHint("ISM330DHCX (CS=D5)", ismId, 0x6B);

  uint8_t magId = spiReadReg(PIN_MCS, 0x2F, SPI_MODE0);
  printDiagHint("MMC5983MA  (CS=D6)", magId, 0x30);

  // --- Step 2: Initialize ISM330DHCX (6-DOF) using shared SPI_MODE0 ---
  SPISettings sharedSpi(2000000, MSBFIRST, SPI_MODE0);
  if (myISM.begin(SPI, sharedSpi, PIN_ACS)) {
    myISM.deviceReset();
    uint32_t rt = millis();
    while (!myISM.getDeviceReset() && (millis() - rt < 500)) {
      delay(1);
    }
    delay(50);
    myISM.setDeviceConfig();
    myISM.setBlockDataUpdate();

    // Football flight settings: +/-16g, +/-4000 dps (667 RPM), 416 Hz ODR
    myISM.setAccelDataRate(ISM_XL_ODR_416Hz);
    myISM.setAccelFullScale(ISM_16g);
    myISM.setGyroDataRate(ISM_GY_ODR_416Hz);
    myISM.setGyroFullScale(ISM_4000dps);

    myISM.setAccelFilterLP2();
    myISM.setAccelSlopeFilter(ISM_LP_ODR_DIV_100);
    myISM.setGyroFilterLP1();
    myISM.setGyroLP1Bandwidth(ISM_MEDIUM);
    delay(80); // Gyro turn-on time (~70 ms per ISM330DHCX datasheet)

    ismOK = true;
    Serial.println("[OK]   ISM330DHCX configured: 416 Hz, +/-16g, +/-4000 dps (SPI_MODE0)");
  } else {
    Serial.println("[FAIL] ISM330DHCX begin() failed.");
  }

  // --- Step 3: Initialize MMC5983MA (Magnetometer) using same SPI_MODE0 ---
  for (int attempt = 0; attempt < 3; attempt++) {
    if (myMag.begin(PIN_MCS, sharedSpi)) {
      myMag.softReset();
      delay(20);
      magOK = true;
      Serial.println("[OK]   MMC5983MA configured: 18-bit, +/-8 Gauss (MAG-Z negated to match ACC-Z)");
      break;
    }
    myMag.softReset();
    delay(100);
  }
  if (!magOK) {
    Serial.println("[FAIL] MMC5983MA begin() failed.");
  }

  Serial.println("----------------------------------------------------");
  Serial.println("Streaming at ~10 Hz (ACC in g, GYRO in dps, MAG in Gauss):");
  Serial.println("  Tilt board -> check |A| ~ 1.00g");
  Serial.println("  Spin board -> check GYRO X/Y/Z & RPM");
  Serial.println("  Rotate     -> check |B| ~ 0.30-0.65 G");
  Serial.println("----------------------------------------------------");
}

void loop() {
  static uint32_t lastPrint = 0;
  static bool ledState = false;

  // Send 'd' over Serial anytime to dump ISM330DHCX control/status registers
  if (Serial.available()) {
    char c = Serial.read();
    if (c == 'd' || c == 'D') {
      uint8_t who  = spiReadReg(PIN_ACS, 0x0F, SPI_MODE0);
      uint8_t c1   = spiReadReg(PIN_ACS, 0x10, SPI_MODE0);
      uint8_t c2   = spiReadReg(PIN_ACS, 0x11, SPI_MODE0);
      uint8_t c4   = spiReadReg(PIN_ACS, 0x13, SPI_MODE0);
      uint8_t st   = spiReadReg(PIN_ACS, 0x1E, SPI_MODE0);
      uint8_t mId  = spiReadReg(PIN_MCS, 0x2F, SPI_MODE0);
      sfe_ism_raw_data_t rg;
      myISM.getRawGyro(&rg);
      char dbuf[160];
      snprintf(dbuf, sizeof(dbuf),
               "[REG] ISM WHO=0x%02X CTRL1_XL=0x%02X CTRL2_G=0x%02X CTRL4_C=0x%02X STATUS=0x%02X | rawG=(%d,%d,%d) | MAG ID=0x%02X",
               who, c1, c2, c4, st, rg.xData, rg.yData, rg.zData, mId);
      Serial.println(dbuf);
    }
  }

  if (millis() - lastPrint < 100) {
    return;
  }
  lastPrint = millis();
  ledState = !ledState;
  digitalWrite(LED_BUILTIN, ledState ? HIGH : LOW);

  float ax = 0, ay = 0, az = 0, aMag = 0;
  float gx = 0, gy = 0, gz = 0, rpmX = 0;
  double mx = 0, my = 0, mz = 0, bMag = 0;

  if (ismOK) {
    myISM.getAccel(&accelData);
    myISM.getGyro(&gyroData);
    // SparkFun_ISM330DHCX returns mg and mdps
    ax = accelData.xData / 1000.0f;
    ay = accelData.yData / 1000.0f;
    az = accelData.zData / 1000.0f;
    aMag = sqrtf(ax * ax + ay * ay + az * az);

    gx = gyroData.xData / 1000.0f;
    gy = gyroData.yData / 1000.0f;
    gz = gyroData.zData / 1000.0f;
    rpmX = gx / 6.0f; // 1 RPM = 6 deg/s
  }

  if (magOK) {
    uint32_t rawX = 0, rawY = 0, rawZ = 0;
    myMag.getMeasurementXYZ(&rawX, &rawY, &rawZ);
    // 18-bit unsigned centered at 131072 -> +/-8 Gauss
    mx = ((double)rawX - 131072.0) / 131072.0 * 8.0;
    my = ((double)rawY - 131072.0) / 131072.0 * 8.0;
    // Negate MAG-Z to align with ACC-Z per SEN-19895 v10 back silkscreen
    mz = -(((double)rawZ - 131072.0) / 131072.0 * 8.0);
    bMag = sqrt(mx * mx + my * my + mz * mz);
  }

  char buf[220];
  snprintf(
    buf, sizeof(buf),
    "ACC[g]: %+6.3f %+6.3f %+6.3f (|a|=%4.2f) | GYR[dps]: %+7.1f %+7.1f %+7.1f (RPMx=%+5.0f) | MAG[G]: %+6.3f %+6.3f %+6.3f (|B|=%4.2f)",
    ax, ay, az, aMag, gx, gy, gz, rpmX, mx, my, mz, bMag
  );
  Serial.println(buf);
}
