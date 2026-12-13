# Building & Installing SpiralLab Football on iOS (from Windows via GitHub Actions)

Your Capacitor project (`mobile/ios/`) is configured with Apple CoreBluetooth permissions (`NSBluetoothAlwaysUsageDescription`) and shares the exact same UI, Rae (2003) 6-DOF physics engine, and `Football-9DOF` BLE 5.0 protocol as Windows and Android.

## Step 1: Push This Project to a Free GitHub Repo
1. Create a new (private or public) repository on [github.com/new](https://github.com/new) named e.g. `football-9dof-tracker` (leave it empty — no README/gitignore).
2. In PowerShell inside `C:\Users\matth\.gemini\antigravity\scratch\football-9dof-tracker`, run:
   ```powershell
   git remote add origin https://github.com/<YOUR_USERNAME>/football-9dof-tracker.git
   git branch -M main
   git push -u origin main
   ```

## Step 2: Download the Built `.ipa` from GitHub Actions
1. Open your GitHub repo → click the **Actions** tab.
2. Click **Build iOS IPA (SpiralLab Football)** (it runs automatically on push, or click **Run workflow** anytime).
3. Wait ~4 minutes for the Apple Silicon macOS runner to finish.
4. Scroll to **Artifacts** at the bottom of the workflow run and download **`SpiralLab-Football-iOS`** → unzip to get **`SpiralLab-Football-iOS.ipa`**.

## Step 3: Install onto Your iPhone or iPad from Windows (No Mac Needed)
1. Install **Sideloadly** on Windows ([sideloadly.io](https://sideloadly.io/)) and plug in your iPhone/iPad via USB.
2. Drag **`SpiralLab-Football-iOS.ipa`** into Sideloadly, enter your free Apple ID, and click **Start**.
3. On your iPhone/iPad: go to **Settings → General → VPN & Device Management** → tap your Apple ID → **Trust** *(and enable **Developer Mode** under Settings → Privacy & Security if prompted on iOS 16+)*.
4. Open **SpiralLab Football**, allow Bluetooth permission, disconnect your laptop/Android from `Football-9DOF`, and tap **Connect BLE**!

*(Tip: Enable **Wi-Fi Refresh** in Sideloadly so your free 7-day Apple signature refreshes automatically whenever your phone is on the same Wi-Fi as your laptop. If you ever get a paid Apple Developer account (\$99/yr), we can add automatic TestFlight upload directly into `.github/workflows/build-ios.yml` for 90-day wireless builds.)*
