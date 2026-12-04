# Health Overview for Jibo
Jibo displays available daily readings and can read them aloud. Today's readings appear as cards, four to a page: swipe left or right to see the others. Tap a card to open the reading; Jibo says it while his own emoji for it plays, then goes back to Today. The last page holds **Read all**, **Blood pressure** and **Phone setup**. Android supports steps, resting heart rate, distance, active calories, exercise time, sleep time, water, and weight. The Apple shortcut supports steps and optionally resting heart rate. The Android app reads Health Connect, including measurements shared by Google Health. The app sends the overview directly to Jibo over Wi-Fi. The skill targets BEam 3.2.0.

## Install

1. Install the GitHub repository through BEacon and open **Health Overview** on Jibo. For an offline installation, run `python3 tools/package-health-skill.py /path/to/JiboHealth.zip` and upload the ZIP through BEacon.
2. On Android 14 or later, open `android` in Android Studio and build `app`. With Gradle 9.4.1 installed, you can also run `gradle -p android :app:assembleDebug`. Install the APK on your phone.

## Set up a profile

Open Health Overview and tap your name; with only one person in BEam People, Today opens directly. Swipe down goes back one screen and closes the skill from the first one. Each profile has its own phone pairing, latest overview, and cuff reading for the life of the skill process. The selector identifies which profile to use on this shared screen. It does not verify the identity of the person using it.

Choose **Android** or **iPhone** to show the download and instructions QR code. These links are also available on the [JiboHealth setup site](https://cs-453453.github.io/JiboHealth/).

For iPhone, build the shortcut using the setup site’s instructions. Select your profile, choose **Phone setup**, **iPhone**, then **Sync iPhone** and scan the one-use code. **Type steps** enters the step count by hand instead. The shortcut sends today’s step samples directly to Jibo on the same Wi-Fi. The download site receives no measurements. Overlapping samples may yield a different total from the Health app.

## Pair and sync Android

1. Connect both devices to the same Wi-Fi network. Open **Health Overview** on Jibo and choose **Phone setup**, **Android**, then **Pair Android**. The first screen's code leads to the app download.
2. Open **Jibo Health** on your phone and tap **Scan Jibo QR code**. Confirm the connection.
3. Grant read access to the Health Connect measurements you want to share. On Android, open Google Health’s Health Connect settings and allow Google Health to write the measurements you want to share. [Google Health and Health Connect](https://support.google.com/googlehealth/answer/14506680)
4. With Health Overview open on Jibo, tap **Sync now** on your phone. Jibo updates the display when the sync arrives. Tap **Read all** on the last page to hear every reading.

The code expires after three minutes and can be used once. **New code** invalidates the old one. To remove the connection, choose **Phone setup**, tap **Disconnect** and confirm. Pair again if Jibo restarts the skill process or changes its Wi-Fi address. Use the same time zone on both devices so Jibo can recognize today’s measurements.

Jibo listens on its private IPv4 Wi-Fi address on TCP port 17443 while the skill is open. Jibo generates its TLS certificate and key in memory when the skill first opens. The QR contains the fingerprint the phone uses to authenticate Jibo’s TLS certificate. Pairing grants one phone permission to send overviews. Jibo keeps the overview in memory for the selected BEam profile. It hides expired readings and clears a profile’s phone overview on disconnect. Only the selected profile’s phone can sync while the skill is open. Only the metrics shown on the overview are sent.

This was made by Codex by OpenAI, and tested by the repo owner.

## Art

The metric glyphs and button icons are SVG files in `art/`. After changing one, render the PNGs the skill loads (`health-overview/art/`) with `node tools/render-art.mjs`; it needs Playwright with its Chromium. Jibo's own emoji are not part of the skill: the reading screen loads them from the robot's animation library when it opens.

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

The skill uses BEnch’s bundled `/usr/local/BluetopiaPM/bin/LinuxGATM_CLT` with Jibo’s built-in radio. Bluetopia Platform Manager must be running, and the skill user must be able to connect to it.

1. Put your Omron monitor in Bluetooth pairing mode and tap **Blood pressure** in Health Overview.
2. Tap your monitor when it appears. Jibo pairs it, checks for the standard Blood Pressure service and resolves its indication handle.
3. Put on the cuff, tap **Measure**, then press Start on the monitor. Jibo displays the received systolic and diastolic values and says them; **Measure again** takes another reading.

Jibo keeps the displayed reading only while the skill is open. The cuff must advertise a recognizable name and support the standard `1810` / `2A35` service and characteristic. Model-specific pairing prompts and proprietary measurement formats are outside this preview.

## Permissions

BEacon asks the owner to agree to these when the skill is installed:

- **local-network**: phones on the home Wi-Fi connect to Jibo to send their readings, while the skill is open.
- **jibo-apis**: the skill reads the BEam People roster from BEacon on Jibo.
- **run-programs**: the skill runs `read-cuff.py`, which drives Jibo’s Bluetooth client to pair with and read the blood pressure monitor. The SDK has no Bluetooth API, so no other way works.
