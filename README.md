# Health Overview for Jibo

Health Overview shows today's steps and the latest resting heart rate recorded today by Apple Health. Open the skill from Jibo's menu, tap **Refresh** after syncing from iPhone, and tap **Read aloud** to hear the available measurements. A dash means the metric is unavailable. Tap **Done** or swipe down to leave.

The skill follows the [Pomodoro example](pomodoro/) and targets 5x1 BEam 3.2.0. It uses an iPhone Shortcut and a private HTTPS bridge to transfer the two numeric results. The bridge keeps one snapshot in memory for up to 12 hours. Jibo also hides yesterday's snapshot at local midnight. Set Jibo and iPhone to the same local time zone.

## Run the bridge

On an always-on trusted computer reachable by iPhone and Jibo, use Node.js 22 or later. Give the bridge a hostname and a TLS certificate trusted by both devices. The cert file should include the intermediate chain if required. Set the bind address to the host's private network address and keep the port on the private network.

```sh
export HEALTH_BIND=192.168.1.20
export HEALTH_PORT=8443
export HEALTH_TLS_CERT=/path/to/fullchain.pem
export HEALTH_TLS_KEY=/path/to/privkey.pem
export HEALTH_READ_TOKEN="$(openssl rand -hex 32)"
export HEALTH_WRITE_TOKEN="$(openssl rand -hex 32)"
node bridge/server.js
```

Keep both tokens private and save them for restarting the bridge. Each restart clears the current snapshot. The address used below must match the certificate hostname, for example `https://health-bridge.example.net:8443/v1/overview`.

## Create the iPhone Shortcut

1. In Shortcuts, make a shortcut named **Sync Health to Jibo** and add a **Dictionary** for the values to send.
2. For steps, add **Find Health Samples**, choose **Steps**, and filter the start date to **Today**. If your iPhone and watch share step samples, filter to one source if the action offers that filter. Use **Get Details of Health Samples** to extract the **Value** and **Calculate Statistics** with **Sum** to total the matching samples. Add the number as `steps` in the dictionary. Omit this field when the search is empty or when you cannot select a single source from overlapping step data. A single-source total can differ from the combined total in Apple Health.
3. For resting heart rate, add another **Find Health Samples** for **Resting Heart Rate**, filter the start date to **Today**, sort by **Start Date** with **Latest First**, and limit to one result. Extract its numeric **Value** in beats per minute and add it as `restingHeartRate` when a result is available.
4. Use **If** blocks to add only available metrics with **Set Dictionary Value**. Pass the updated dictionary to the next block and end the shortcut early if no values are available.
5. Add **Get Contents of URL** with the bridge address, set the method to **POST**, and set the `Authorization` header to `Bearer YOUR_HEALTH_WRITE_TOKEN`. Choose **JSON** as the request body and send the dictionary as the top-level object. For example, `{"steps":4270,"restingHeartRate":62}`.
6. Run the shortcut on the unlocked iPhone and grant read access for the selected Health categories. A successful response contains `syncedAt`.

[Apple's guide to Find actions](https://support.apple.com/en-euro/guide/shortcuts/apd3c845e881/ios) · [Apple's guide to POST requests](https://support.apple.com/en-lamr/guide/shortcuts/apd58d46713f/ios)

## Configure Jibo

1. The root manifest describes the Health Overview skill. The deployable 5x1 JavaScript asset pack is in `health-overview/`. Load that directory using your BEam development installation workflow with the bundled `jibo` and `@be/be-framework` dependencies, as with the example.
2. Copy `health-overview/config.example.json` to `health-overview/config.json` in the deployed package. Set `url` to the bridge endpoint and `token` to `HEALTH_READ_TOKEN`. Supply this file locally on your robot or in your private development bundle.
3. Run the iPhone Shortcut. Open **Health Overview** on Jibo and tap **Read aloud**. Anyone near Jibo can see the overview or hear it when read aloud.

## Verify the bridge

Before connecting Apple Health, send sample values with the write token and read them back with the read token.

```sh
url=https://health-bridge.example.net:8443/v1/overview
curl --fail --silent --show-error "$url" \
  -H "Authorization: Bearer $HEALTH_WRITE_TOKEN" \
  -H 'Content-Type: application/json' \
  --data '{"steps":4270,"restingHeartRate":62}'
curl --fail --silent --show-error "$url" \
  -H "Authorization: Bearer $HEALTH_READ_TOKEN"
```

Restart the bridge after the sample run to clear the sample values.
