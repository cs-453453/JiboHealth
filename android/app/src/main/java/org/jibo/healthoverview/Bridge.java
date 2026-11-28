package org.jibo.healthoverview;

import java.io.IOException;
import java.io.InputStream;
import java.net.URI;
import java.net.URISyntaxException;
import java.nio.charset.StandardCharsets;
import javax.net.ssl.HttpsURLConnection;
import org.json.JSONException;
import org.json.JSONObject;

final class Bridge {
    static final class Rejected extends IOException {
        final int status;
        Rejected(int status) {
            super("Health bridge returned HTTP " + status);
            this.status = status;
        }
    }

    static String origin(String input) throws URISyntaxException {
        URI uri = new URI(input);
        String path = uri.getRawPath();
        if (!"https".equals(uri.getScheme()) || uri.getHost() == null ||
            uri.getRawUserInfo() != null || uri.getRawQuery() != null || uri.getRawFragment() != null ||
            (!path.isEmpty() && !"/".equals(path)) || uri.getPort() > 65535 || uri.getPort() == 0) {
            throw new URISyntaxException("", "Expected an HTTPS origin");
        }
        return "https://" + uri.getRawAuthority();
    }

    static JSONObject post(String origin, String route, String token, JSONObject body)
        throws IOException, JSONException {
        HttpsURLConnection connection = (HttpsURLConnection) URI.create(origin + route).toURL().openConnection();
        try {
            connection.setInstanceFollowRedirects(false);
            connection.setConnectTimeout(8000);
            connection.setReadTimeout(8000);
            connection.setUseCaches(false);
            connection.setRequestMethod("POST");
            connection.setRequestProperty("Content-Type", "application/json");
            connection.setRequestProperty("Accept", "application/json");
            if (token != null) connection.setRequestProperty("Authorization", "Bearer " + token);
            byte[] payload = body == null ? new byte[0] : body.toString().getBytes(StandardCharsets.UTF_8);
            connection.setFixedLengthStreamingMode(payload.length);
            connection.setDoOutput(true);
            try (var output = connection.getOutputStream()) {
                output.write(payload);
            }
            int status = connection.getResponseCode();
            if (status != 200) throw new Rejected(status);
            try (InputStream input = connection.getInputStream()) {
                byte[] response = input.readNBytes(2049);
                if (response.length > 2048) throw new IOException("Health bridge response too large");
                return new JSONObject(new String(response, StandardCharsets.UTF_8));
            }
        } finally {
            connection.disconnect();
        }
    }

    private Bridge() {}
}
