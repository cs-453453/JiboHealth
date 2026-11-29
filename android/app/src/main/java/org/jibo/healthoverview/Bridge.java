package org.jibo.healthoverview;

import java.io.IOException;
import java.io.InputStream;
import java.net.Proxy;
import java.net.URI;
import java.net.URISyntaxException;
import java.nio.charset.StandardCharsets;
import java.security.GeneralSecurityException;
import java.security.MessageDigest;
import java.security.cert.CertificateException;
import java.security.cert.X509Certificate;
import java.util.Base64;
import javax.net.ssl.HttpsURLConnection;
import javax.net.ssl.SSLContext;
import javax.net.ssl.TrustManager;
import javax.net.ssl.X509TrustManager;

import org.json.JSONException;
import org.json.JSONObject;

final class Bridge {
    static final class Rejected extends IOException {
        final int status;
        Rejected(int status) {
            super("Jibo returned HTTP " + status);
            this.status = status;
        }
    }

    static String origin(String input) throws URISyntaxException {
        URI uri = new URI(input);
        String path = uri.getRawPath();
        if (!"https".equals(uri.getScheme()) || !isPrivateIPv4(uri.getHost()) ||
            uri.getRawUserInfo() != null || uri.getRawQuery() != null || uri.getRawFragment() != null ||
            (!path.isEmpty() && !"/".equals(path)) || uri.getPort() != 17443) {
            throw new URISyntaxException("", "Expected an HTTPS origin");
        }
        return "https://" + uri.getRawAuthority();
    }

    private static boolean isPrivateIPv4(String host) {
        if (host == null || !host.matches("(0|[1-9][0-9]{0,2})(\\.(0|[1-9][0-9]{0,2})){3}")) return false;
        int[] octets = java.util.Arrays.stream(host.split("\\.")).mapToInt(Integer::parseInt).toArray();
        return java.util.Arrays.stream(octets).allMatch(value -> value <= 255) &&
            (octets[0] == 10 || (octets[0] == 192 && octets[1] == 168) ||
            (octets[0] == 172 && octets[1] >= 16 && octets[1] <= 31));
    }

    private static void pinJibo(HttpsURLConnection connection, String host, String pin) throws IOException {
        if (pin == null || !pin.matches("[0-9a-f]{64}")) throw new IOException("Missing Jibo certificate pin");
        byte[] expected = new byte[32];
        for (int i = 0; i < expected.length; i++) {
            expected[i] = (byte) Integer.parseInt(pin.substring(i * 2, i * 2 + 2), 16);
        }
        try {
            SSLContext tls = SSLContext.getInstance("TLSv1.2");
            tls.init(null, new TrustManager[] { new X509TrustManager() {
                @Override public void checkClientTrusted(X509Certificate[] chain, String type) throws CertificateException {
                    throw new CertificateException("Client certificates are unsupported");
                }

                @Override public void checkServerTrusted(X509Certificate[] chain, String type) throws CertificateException {
                    if (chain == null || chain.length == 0) throw new CertificateException("Missing Jibo certificate");
                    try {
                        byte[] actual = MessageDigest.getInstance("SHA-256").digest(chain[0].getEncoded());
                        if (!MessageDigest.isEqual(expected, actual)) throw new CertificateException("Jibo certificate mismatch");
                    } catch (GeneralSecurityException error) {
                        throw new CertificateException(error);
                    }
                }

                @Override public X509Certificate[] getAcceptedIssuers() { return new X509Certificate[0]; }
            } }, null);
            connection.setSSLSocketFactory(tls.getSocketFactory());
            connection.setHostnameVerifier((candidate, session) -> host.equals(candidate));
        } catch (GeneralSecurityException error) {
            throw new IOException("Could not configure Jibo TLS", error);
        }
    }

    static JSONObject claim(String origin, String pin, String code) throws IOException, JSONException {
        try {
            return post(origin, pin, "/v1/claim", "JiboPairAndroid " + code, null, null);
        } catch (Rejected error) {
            if (error.status != 415) throw error;
            JSONObject body = new JSONObject().put("code", code).put("provider", "health-connect");
            return post(origin, pin, "/v1/claim", null, null, body);
        }
    }

    static JSONObject confirm(String origin, String pin, String token) throws IOException, JSONException {
        return post(origin, pin, "/v1/confirm", "Bearer " + token, null, null);
    }

    static void sync(String origin, String pin, String token, JSONObject body) throws IOException, JSONException {
        String authorization = "Bearer " + token;
        String encoded = Base64.getEncoder().encodeToString(body.toString().getBytes(StandardCharsets.UTF_8));
        try {
            post(origin, pin, "/v1/overview", authorization, encoded, null);
        } catch (Rejected error) {
            if (error.status != 415) throw error;
            post(origin, pin, "/v1/overview", authorization, null, body);
        }
    }

    private static JSONObject post(String origin, String pin, String route, String authorization,
                                   String overview, JSONObject body) throws IOException, JSONException {
        URI uri = URI.create(origin + route);
        if (!"https".equals(uri.getScheme()) || !isPrivateIPv4(uri.getHost()) || uri.getPort() != 17443) {
            throw new IOException("Invalid Jibo address");
        }
        HttpsURLConnection connection = (HttpsURLConnection) uri.toURL().openConnection(Proxy.NO_PROXY);
        try {
            pinJibo(connection, uri.getHost(), pin);
            connection.setInstanceFollowRedirects(false);
            connection.setConnectTimeout(8000);
            connection.setReadTimeout(8000);
            connection.setUseCaches(false);
            connection.setRequestMethod("POST");
            connection.setRequestProperty("Accept", "application/json");
            connection.setRequestProperty("Connection", "close");
            if (authorization != null) connection.setRequestProperty("Authorization", authorization);
            if (overview != null) connection.setRequestProperty("Jibo-Overview", overview);
            if (body != null) {
                connection.setRequestProperty("Content-Type", "application/json");
                byte[] payload = body.toString().getBytes(StandardCharsets.UTF_8);
                connection.setFixedLengthStreamingMode(payload.length);
                connection.setDoOutput(true);
                try (var output = connection.getOutputStream()) {
                    output.write(payload);
                }
            }
            int status = connection.getResponseCode();
            if (status != 200) throw new Rejected(status);
            try (InputStream input = connection.getInputStream()) {
                byte[] response = input.readNBytes(2049);
                if (response.length == 0) throw new IOException("Jibo returned an empty reply");
                if (response.length > 2048) throw new IOException("Jibo response too large");
                return new JSONObject(new String(response, StandardCharsets.UTF_8));
            }
        } finally {
            connection.disconnect();
        }
    }

    private Bridge() {}
}
