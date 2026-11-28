

this was made by Codex by OpenAI, and tested by the repo owner.
# Health Overview for Jibo

Jibo shows today’s steps and latest resting heart rate from Apple Health on iPhone, Health Connect on Android, or a linked Google Health account. Tap **Read aloud** to hear the available measurements. A dash means that metric is unavailable. The skill uses native 5x1 face and speech APIs and targets BEam 3.2.0.

## Pair a phone

1. Open **Health Overview** on Jibo and tap **Pair phone**.
2. Scan the QR code with your phone camera and open the link.
3. Choose a source.
   - **Apple Health or Android Health Connect**. Install the [companion app](#install-the-robot-skill-and-phone-apps) first, then tap **Open Jibo Health** on the pairing page. Confirm the bridge address and grant read access to steps, resting heart rate, or both. Tap **Sync now** to share the available measurements.
   - **Google Health**. Tap **Connect Google Health**, choose the Google Account you use in the Google Health app, and review the consent prompt. When the browser says the account is linked, return to Jibo and tap **Refresh**. This option requires the bridge’s [Google Cloud setup](#enable-google-health).
4. Jibo checks for companion syncs while its overview is open. Tap **Refresh** to check Google Health again or to see a companion sync immediately.

The code can be used once and expires in three minutes. After opening Google sign-in from a valid code, you have ten minutes to finish consent. **New code** invalidates the previous code. A bridge keeps one active connection at a time. Linking a replacement removes the previous connection and its snapshot. To remove the active connection and clear its overview, open **Pair phone** on Jibo and tap **Disconnect** twice.

On Android, allow the app that records your activity, such as Fitbit, to write the relevant data to Health Connect. Use Android’s Health Connect data screen to check which records are present.

[Android Health Connect](https://developer.android.com/health-and-fitness/health-connect/get-started) · [Apple HealthKit](https://developer.apple.com/documentation/healthkit)

## First-time bridge setup

This is a one-time install. After it’s running and the robot is configured, phones pair by QR without entering credentials.

1. On an always-on computer reachable from Jibo and your phone, install Node.js 22 or later. Give the bridge a private network address and an HTTPS hostname with a certificate trusted by both devices. Keep the service reachable only from the intended network.
2. Install the bridge dependencies and start the bridge. Use the same public HTTPS origin that the phone will reach when it scans the QR. Keep the robot token in a private configuration so it stays stable across restarts.

```sh
cd bridge
npm ci --omit=dev

export HEALTH_BIND=192.168.1.20
export HEALTH_PORT=8443
export HEALTH_PUBLIC_ORIGIN=https://health-bridge.example.net:8443
export HEALTH_TLS_CERT=/path/to/fullchain.pem
export HEALTH_TLS_KEY=/path/to/privkey.pem
export HEALTH_READ_TOKEN="$(openssl rand -hex 32)"
npm start
```

The bridge stores the connection’s provider and pairing ID on disk. A companion connection stores a credential hash. A Google Health connection stores its refresh grant encrypted with a key derived from the bridge’s OAuth client secret. Set `HEALTH_PHONE_FILE` to a private writable path if you run it as a service. The default is `.jibo-health-phone.json` in its working directory. Health readings stay in memory, expire within 12 hours, and are cleared on bridge restart. Jibo also hides the overview when its date differs from today. Use the same time zone on Jibo and your phone.

## Enable Google Health

Use this option for a Google Health account with Fitbit, Pixel Watch, or other supported data. A bridge with Google OAuth configured adds **Connect Google Health** to the same QR setup page. It uses the Google Health v4 API to fetch the reconciled steps total and the day’s resting heart rate when you open the skill or tap **Refresh**.

1. In Google Cloud, enable the **Google Health API**, configure the OAuth consent screen, and create a **Web application** client. Add the exact redirect URI `HEALTH_PUBLIC_ORIGIN/pair/google/callback`, with a real HTTPS hostname suitable for a registered Google OAuth redirect. For example, `https://health-bridge.example.net:8443/pair/google/callback`.
2. Configure the read-only activity and fitness and health metrics and measurements scopes. These are Google’s scope groups for steps and resting heart rate. Add your Google account to the consent screen’s test users if the app is in Testing. Link that same account inside the Google Health mobile app first.
3. Set `GOOGLE_HEALTH_CLIENT_ID` and `GOOGLE_HEALTH_CLIENT_SECRET` in the bridge process and restart it. Keep the client secret private and stable. Changing the secret or bridge origin requires linking the Google account again.

Disconnect removes the locally saved grant. To withdraw consent in Google’s account settings, use [Google Account third-party connections](https://myaccount.google.com/connections).

[Google Health OAuth setup](https://developers.google.com/health/setup) · [Google Health API scopes](https://developers.google.com/health/scopes)

## Install the robot skill and phone apps

### Jibo

From the repository root, use Python 3 to build a private skill ZIP in a shell with the same `HEALTH_PUBLIC_ORIGIN` and `HEALTH_READ_TOKEN` that you set on the bridge.

```sh
python3 tools/package-health-skill.py JiboHealth.zip
```

In BEacon, open **Store → ⋯ → Upload ZIP** and choose `JiboHealth.zip`. Allow local network access so Jibo can reach the bridge. The new **Health Overview** button appears in Jibo’s main menu. The ZIP contains your robot token, so keep it local.

[BEacon custom skill installation](https://github.com/Jibo-Revival-Group/BEam/blob/master/docs/custom-skills.md)

### iPhone · iOS 17 or newer

Open `ios/JiboHealth.xcodeproj` in Xcode. Select your development team in **Signing & Capabilities**, set a bundle identifier available to your team if needed, and build to an iPhone with HealthKit enabled. Open the installed app once, then pair from Jibo. The companion reads and shares the available measurements when you tap **Sync now**.

### Android · Android 14 or newer

Open `android/` in Android Studio with Android SDK 35 and a Gradle version compatible with AGP 9.2.1. Build and run the `app` configuration on your phone. The companion reads Android’s built-in Health Connect service and uses its aggregate step count across sources. Health Connect must contain records from a source app or device.

Anyone near the robot can see an overview you’ve shared or hear it when you tap **Read aloud**.

## Verify or upgrade

Run the HTTPS, QR, and mocked Google OAuth tests with Node.js 22+, OpenSSL, and access to loopback.

```sh
cd bridge
npm ci
npm test
```

When upgrading, deploy the bridge and the Jibo skill together. An existing robot config with a URL ending in `/v1/overview` still works. For a transition from the original Apple Shortcut, the bridge accepts the legacy `HEALTH_WRITE_TOKEN` while no phone is paired. Remove that variable once you switch to QR pairing.
