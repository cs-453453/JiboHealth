# Health Overview for Jibo

This was made by Codex by OpenAI, and tested by the repo owner.

Jibo displays today’s steps and latest resting heart rate and can read the available measurements aloud. The iPhone app reads Apple Health. The Android app reads Health Connect, including measurements shared by Google Health. The phone sends the overview directly to Jibo over Wi-Fi. The skill targets BEam 3.2.0.

## Install

1. Install the GitHub repository through BEacon and open **Health Overview** on Jibo. For an offline installation, run `python3 tools/package-health-skill.py /path/to/JiboHealth.zip` and upload the ZIP through BEacon.
2. On Android 14 or later, open `android` in Android Studio and build `app`. The command-line equivalent is `cd android && ./gradlew assembleDebug`. Install the APK on your phone.
3. On iOS, open `ios/JiboHealth.xcodeproj` in Xcode and select a signing team with the HealthKit capability. Run **JiboHealth** on your iPhone.

## Pair and sync

1. Connect both devices to the same Wi-Fi network. Open **Health Overview** on Jibo and tap **Pair phone**.
2. Open **Jibo Health** on your phone and tap **Scan Jibo QR code**. On an iPhone that lacks the in-app scanner, try the Camera app. Confirm the connection.
3. Grant the app read access to steps, resting heart rate, or both. On Android, open Google Health’s Health Connect settings and allow Google Health to write the measurements you want to share. [Google Health and Health Connect](https://support.google.com/googlehealth/answer/14506680)
4. With Health Overview open on Jibo, tap **Sync now** on your phone. Jibo updates the display when the sync arrives. Tap **Read aloud** to hear it.

The code expires after three minutes and can be used once. **New code** invalidates the old one. To remove the connection, tap **Pair phone**, then tap **Disconnect** twice. Pair again if Jibo restarts the skill process or changes its Wi-Fi address. Use the same time zone on both devices so Jibo can recognize today’s measurements.

Jibo listens on its private IPv4 Wi-Fi address on TCP port 17443 while the skill is open. Jibo generates its TLS certificate and key in memory when the skill first opens. The QR contains the fingerprint the phone uses to authenticate Jibo’s TLS certificate. Pairing grants one phone permission to send overviews. Jibo clears the measurements when the skill closes, the phone disconnects, or the readings expire. Only the metrics shown on the overview are sent.

The earlier Google Health web sign-in and bridge are available in the [previous revision](https://github.com/cs-453453/JiboHealth/tree/145643077e9b223d2588510f13b99508f5362d77). The Android app uses the data Google Health shares into Health Connect.
