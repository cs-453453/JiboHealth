# Health Overview for Jibo
Jibo displays today’s steps and latest resting heart rate and can read the available measurements aloud. The Android app reads Health Connect, including measurements shared by Google Health. The app sends the overview directly to Jibo over Wi-Fi. The skill targets BEam 3.2.0.

## Install

1. Install the GitHub repository through BEacon and open **Health Overview** on Jibo. For an offline installation, run `python3 tools/package-health-skill.py /path/to/JiboHealth.zip` and upload the ZIP through BEacon.
2. On Android 14 or later, open `android` in Android Studio and build `app`. With Gradle 9.4.1 installed, you can also run `gradle -p android :app:assembleDebug`. Install the APK on your phone.

## Pair and sync

1. Connect both devices to the same Wi-Fi network. Open **Health Overview** on Jibo and tap **Pair phone**.
2. Open **Jibo Health** on your phone and tap **Scan Jibo QR code**. Confirm the connection.
3. Grant the app read access to steps, resting heart rate, or both. On Android, open Google Health’s Health Connect settings and allow Google Health to write the measurements you want to share. [Google Health and Health Connect](https://support.google.com/googlehealth/answer/14506680)
4. With Health Overview open on Jibo, tap **Sync now** on your phone. Jibo updates the display when the sync arrives. Tap **Read aloud** to hear it.

The code expires after three minutes and can be used once. **New code** invalidates the old one. To remove the connection, tap **Pair phone**, then tap **Disconnect** twice. Pair again if Jibo restarts the skill process or changes its Wi-Fi address. Use the same time zone on both devices so Jibo can recognize today’s measurements.

Jibo listens on its private IPv4 Wi-Fi address on TCP port 17443 while the skill is open. Jibo generates its TLS certificate and key in memory when the skill first opens. The QR contains the fingerprint the phone uses to authenticate Jibo’s TLS certificate. Pairing grants one phone permission to send overviews. Jibo clears the measurements when the skill closes, the phone disconnects, or the readings expire. Only the metrics shown on the overview are sent.

This was made by Codex by OpenAI, and tested by the repo owner.

## Signed Android releases

The **Sign Android release builds** workflow runs when a GitHub release is published. It can also run manually from Actions. Create a GitHub Actions environment named `release-signing` and add these secrets. Restrict the environment to trusted release tags or branches before adding signing credentials.

| Secret | Value |
| --- | --- |
| `ANDROID_KEYSTORE_BASE64` | Base64 of the release keystore containing the key alias `jrg` |
| `ANDROID_KEYSTORE_PASSWORD` | Keystore password |
| `ANDROID_KEY_PASSWORD` | Password for the `jrg` key |

Keep the same Android keystore for updates.

The workflow verifies the APK signature and attaches `JiboHealth-jrg.apk` to the published release. Manual runs can retain the APK as a workflow artifact for seven days if the GitHub Actions variable `RETAIN_MOBILE_ARTIFACTS` is set to `true`.

## Direct Bluetooth blood pressure

The skill uses BEnch’s bundled `/usr/local/BluetopiaPM/bin/LinuxGATM_CLT` with the robot’s built-in radio. Bluetopia Platform Manager must be running and the skill user must be able to connect to it. The cuff must already be bonded for LE and expose Blood Pressure Measurement (`1810` / `2A35`) with an indication CCCD (`2902`).

For this preview, use the paired cuff’s address and the handles from its GATT service listing. Set them in `/etc/jibo-health-cuff.json` on the robot, using the handles from your cuff’s service rather than the example numbers.

```json
{"address":"AA:BB:CC:DD:EE:FF","measurement_handle":"0x0025","cccd_handle":"0x0026"}
```

Wake the monitor and tap **Read cuff**. The skill accepts a reading only from the configured peer and measurement handle. It displays the received systolic and diastolic values and can read them aloud. The reading clears when the skill closes. Omron compatibility depends on the exact model and firmware.
