package com.dsdoctor.ledger;

import java.io.ByteArrayOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.io.OutputStream;
import java.net.URL;
import java.nio.charset.StandardCharsets;
import java.security.GeneralSecurityException;
import java.security.MessageDigest;
import java.security.cert.CertificateException;
import java.security.cert.X509Certificate;
import java.util.Locale;

import javax.net.ssl.HttpsURLConnection;
import javax.net.ssl.SSLContext;
import javax.net.ssl.SSLPeerUnverifiedException;
import javax.net.ssl.TrustManager;
import javax.net.ssl.X509TrustManager;

/** A server identified by a user-supplied certificate fingerprint, never by public DNS. */
final class PinnedServer implements X509TrustManager {
    private static final int MAX_BODY = 20 * 1024 * 1024;
    private final String origin, pin;
    private final SSLContext tls;
    private final ConnectionFactory factory;
    private String certificate;

    interface ConnectionFactory { HttpsURLConnection open(URL url) throws IOException; }

    static String address(String host) {
        String raw = host == null ? "" : host.trim().replaceFirst("^https://", "").replaceFirst("/$", "");
        if (!raw.matches("[0-9]{1,3}(\\.[0-9]{1,3}){3}(:[0-9]{1,5})?")) {
            throw new IllegalArgumentException("请输入家庭服务器的内网 IPv4 地址和可选端口");
        }
        String[] parts = raw.split("[:.]");
        int[] ip = new int[4];
        for (int i = 0; i < ip.length; i++) {
            ip[i] = Integer.parseInt(parts[i]);
            if (ip[i] > 255 || !Integer.toString(ip[i]).equals(parts[i]))
                throw new IllegalArgumentException("请检查 IPv4 地址");
        }
        if (!(ip[0] == 10 || ip[0] == 192 && ip[1] == 168
                || ip[0] == 172 && ip[1] >= 16 && ip[1] <= 31))
            throw new IllegalArgumentException("仅允许家庭局域网内的 IPv4 地址");
        int port = parts.length == 5 ? Integer.parseInt(parts[4]) : 9443;
        if (port < 1 || port > 65535) throw new IllegalArgumentException("端口应为 1 至 65535");
        return parts[0] + "." + parts[1] + "." + parts[2] + "." + parts[3] + ":" + port;
    }

    static String pairingCode(String code) {
        String normalized = code == null ? "" : code.replaceAll("[\\s-]", "").toLowerCase(Locale.ROOT);
        if (!normalized.matches("[0-9a-f]{48}")) throw new IllegalArgumentException("请输入完整的 48 位配对码");
        return normalized;
    }

    PinnedServer(String address, String pin, ConnectionFactory factory) throws GeneralSecurityException {
        this.origin = "https://" + address(address);
        if (!pin.matches("[0-9a-f]{24}|[0-9a-f]{64}")) throw new CertificateException();
        this.pin = pin;
        this.factory = factory;
        tls = SSLContext.getInstance("TLS");
        tls.init(null, new TrustManager[]{this}, null);
    }

    @Override public X509Certificate[] getAcceptedIssuers() { return new X509Certificate[0]; }
    @Override public void checkClientTrusted(X509Certificate[] chain, String authType) throws CertificateException {
        throw new CertificateException();
    }
    @Override public void checkServerTrusted(X509Certificate[] chain, String authType) throws CertificateException {
        if (chain == null || chain.length == 0) throw new CertificateException();
        certificate = verify(chain[0]);
    }
    private String verify(X509Certificate leaf) throws CertificateException {
        try {
            leaf.checkValidity();
            byte[] sha = MessageDigest.getInstance("SHA-256").digest(leaf.getEncoded());
            StringBuilder hex = new StringBuilder(64);
            for (byte b : sha) {
                hex.append(Character.forDigit((b >> 4) & 15, 16));
                hex.append(Character.forDigit(b & 15, 16));
            }
            if (!hex.toString().startsWith(pin)) throw new CertificateException();
            return hex.toString();
        } catch (GeneralSecurityException e) {
            throw new CertificateException(e);
        }
    }

    String certificate() throws CertificateException {
        if (certificate == null) throw new CertificateException();
        return certificate;
    }

    static final class Response {
        final int status;
        final String body;
        Response(int status, String body) { this.status = status; this.body = body; }
    }

    static final class InvalidCredentials extends SSLPeerUnverifiedException {
        InvalidCredentials() { super("配对凭据无效，请重新配对"); }
    }

    Response request(String method, String token, String body) throws IOException {
        boolean pairing = method.equals("POST");
        if (pairing ? pin.length() != 24 || !token.isEmpty()
                    : pin.length() != 64 || !token.matches("[0-9a-f]{64}")) {
            throw new InvalidCredentials();
        }
        URL url = new URL(origin + (pairing ? "/v2/pair" : "/v2/ledger"));
        HttpsURLConnection c = factory.open(url);
        try {
            c.setSSLSocketFactory(tls.getSocketFactory());
            c.setHostnameVerifier((name, session) -> {
                if (!url.getHost().equals(name)) return false;
                try {
                    certificate = verify((X509Certificate) session.getPeerCertificates()[0]);
                    return true;
                } catch (CertificateException | SSLPeerUnverifiedException e) { return false; }
            });
            c.setInstanceFollowRedirects(false);
            c.setConnectTimeout(5000);
            c.setReadTimeout(15000);
            c.setUseCaches(false);
            c.setRequestMethod(method);
            c.setRequestProperty("Connection", "close");
            c.setRequestProperty("Accept-Encoding", "identity");
            if (!pairing) c.setRequestProperty("Authorization", "Bearer " + token);
            if (body != null) {
                byte[] bytes = body.getBytes(StandardCharsets.UTF_8);
                if (bytes.length > MAX_BODY) throw new IOException();
                c.setRequestProperty("Content-Type", "application/json; charset=utf-8");
                c.setDoOutput(true);
                c.setFixedLengthStreamingMode(bytes.length);
                try (OutputStream output = c.getOutputStream()) { output.write(bytes); }
            }
            int status = c.getResponseCode();
            if (status < 200 || status >= 600 || status >= 300 && status < 400) throw new IOException();
            int limit = !method.equals("GET") || status >= 400 ? 8192 : MAX_BODY;
            if (c.getContentLengthLong() > limit) throw new IOException();
            try (InputStream stream = status < 400 ? c.getInputStream() : c.getErrorStream()) {
                if (stream == null) return new Response(status, "");
                byte[] buffer = new byte[8192];
                ByteArrayOutputStream out = new ByteArrayOutputStream();
                int count;
                while ((count = stream.read(buffer)) != -1) {
                    if (out.size() + count > limit) throw new IOException();
                    out.write(buffer, 0, count);
                }
                return new Response(status, out.toString("UTF-8"));
            }
        } finally {
            c.disconnect();
        }
    }
}
