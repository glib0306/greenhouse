package com.greenhouse.iims.field.core;

import com.google.gson.JsonElement;
import com.google.gson.JsonParser;

import java.io.ByteArrayInputStream;
import java.io.ByteArrayOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.io.OutputStream;
import java.net.HttpURLConnection;
import java.net.URL;
import java.nio.charset.Charset;
import java.security.KeyStore;
import java.security.MessageDigest;
import java.security.SecureRandom;
import java.security.cert.CertificateFactory;
import java.security.cert.X509Certificate;

import javax.net.ssl.HttpsURLConnection;
import javax.net.ssl.SSLContext;
import javax.net.ssl.SSLSocketFactory;
import javax.net.ssl.TrustManager;
import javax.net.ssl.TrustManagerFactory;
import javax.net.ssl.X509TrustManager;

/**
 * HTTP(S) client for the API. With HTTPS the server is trusted only through its own local CA
 * (pinned after the user compared its fingerprint), never through the phone's system CAs.
 */
public final class ApiClient implements Transport {
    private static final Charset UTF8 = Charset.forName("UTF-8");
    private final String base;
    private final SSLSocketFactory ssl;
    private volatile String token;
    private volatile String deviceId;

    /** @param caPem the server's CA certificate (PEM) for https:// addresses; null for http:// */
    public ApiClient(String baseUrl, String caPem) throws Exception {
        this.base = normalise(baseUrl);
        this.ssl = base.startsWith("https://") ? pinned(parsePem(caPem)) : null;
    }

    public static String normalise(String url) {
        String u = url.trim();
        if (!u.startsWith("http://") && !u.startsWith("https://")) u = "https://" + u;
        while (u.endsWith("/")) u = u.substring(0, u.length() - 1);
        if (u.endsWith("/api")) u = u.substring(0, u.length() - 4);
        return u;
    }
    public String base() { return base; }
    public void setToken(String t) { token = t; }
    public void setDeviceId(String d) { deviceId = d; }

    @Override
    public Response request(String method, String path, JsonElement body) throws IOException {
        HttpURLConnection c = (HttpURLConnection) new URL(base + "/api" + path).openConnection();
        if (ssl != null) ((HttpsURLConnection) c).setSSLSocketFactory(ssl);
        c.setConnectTimeout(15000);
        c.setReadTimeout(90000);
        c.setRequestMethod(method);
        c.setRequestProperty("Accept", "application/json");
        if (token != null) c.setRequestProperty("Authorization", "Bearer " + token);
        if (deviceId != null) c.setRequestProperty("X-Device-Id", deviceId);
        if (body != null) {
            byte[] data = body.toString().getBytes(UTF8);
            c.setDoOutput(true);
            c.setRequestProperty("Content-Type", "application/json");
            c.setFixedLengthStreamingMode(data.length);
            OutputStream os = c.getOutputStream();
            try { os.write(data); } finally { os.close(); }
        }
        int status = c.getResponseCode();
        InputStream in = status >= 400 ? c.getErrorStream() : c.getInputStream();
        String text = in == null ? "" : new String(readAll(in), UTF8);
        c.disconnect();
        JsonElement j = null;
        if (!text.isEmpty()) { try { j = new JsonParser().parse(text); } catch (RuntimeException e) { j = null; } }
        return new Response(status, j);
    }

    static byte[] readAll(InputStream in) throws IOException {
        ByteArrayOutputStream out = new ByteArrayOutputStream();
        byte[] b = new byte[16384];
        try { int n; while ((n = in.read(b)) > 0) out.write(b, 0, n); } finally { in.close(); }
        return out.toByteArray();
    }

    // ---------- certificates

    public static X509Certificate parsePem(String pem) throws Exception {
        if (pem == null || !pem.contains("BEGIN CERTIFICATE")) throw new IllegalArgumentException("Not a PEM certificate");
        return (X509Certificate) CertificateFactory.getInstance("X.509").generateCertificate(new ByteArrayInputStream(pem.getBytes(UTF8)));
    }
    /** Same format as the server shows: SHA-256 of the certificate, upper-case hex pairs joined by ':'. */
    public static String fingerprint(X509Certificate c) throws Exception {
        byte[] d = MessageDigest.getInstance("SHA-256").digest(c.getEncoded());
        StringBuilder sb = new StringBuilder();
        for (int i = 0; i < d.length; i++) { if (i > 0) sb.append(':'); sb.append(String.format("%02X", d[i] & 0xff)); }
        return sb.toString();
    }
    static SSLSocketFactory pinned(X509Certificate ca) throws Exception {
        KeyStore ks = KeyStore.getInstance(KeyStore.getDefaultType());
        ks.load(null, null);
        ks.setCertificateEntry("ghn-ca", ca);
        TrustManagerFactory tmf = TrustManagerFactory.getInstance(TrustManagerFactory.getDefaultAlgorithm());
        tmf.init(ks);
        SSLContext ctx = SSLContext.getInstance("TLS");
        ctx.init(null, tmf.getTrustManagers(), new SecureRandom());
        return ctx.getSocketFactory();
    }

    /**
     * First contact: downloads the server's CA certificate. Over HTTPS nothing is trusted yet, so this one request
     * does not check the certificate; the caller must show the fingerprint and let the user compare it with the one
     * on the server (Settings -> Network & Sync) before pinning it. Returns null for http:// addresses.
     */
    public static String fetchCaUnverified(String baseUrl) throws Exception {
        String b = normalise(baseUrl);
        if (!b.startsWith("https://")) return null;
        HttpsURLConnection c = (HttpsURLConnection) new URL(b + "/api/tls/ca.crt").openConnection();
        SSLContext ctx = SSLContext.getInstance("TLS");
        ctx.init(null, new TrustManager[] { new X509TrustManager() {
            public void checkClientTrusted(X509Certificate[] chain, String auth) { }
            public void checkServerTrusted(X509Certificate[] chain, String auth) { }
            public X509Certificate[] getAcceptedIssuers() { return new X509Certificate[0]; }
        } }, new SecureRandom());
        c.setSSLSocketFactory(ctx.getSocketFactory());
        c.setHostnameVerifier((h, s) -> true);
        c.setConnectTimeout(15000);
        c.setReadTimeout(30000);
        int st = c.getResponseCode();
        if (st != 200) throw new IOException("The server did not provide a CA certificate (HTTP " + st + ")");
        String pem = new String(readAll(c.getInputStream()), UTF8);
        parsePem(pem);
        return pem;
    }
}
