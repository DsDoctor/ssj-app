package com.dsdoctor.ledger;

import android.content.res.AssetManager;
import android.net.Uri;
import android.webkit.WebResourceRequest;
import android.webkit.WebResourceResponse;
import android.webkit.WebView;
import android.webkit.WebViewClient;

import java.io.ByteArrayInputStream;
import java.io.IOException;
import java.io.InputStream;
import java.util.HashMap;
import java.util.Map;

/** The bridge lives on a single packaged page. No files, content URIs, frames or network fallback. */
final class LocalAssets extends WebViewClient {
    private static final String HOST = "appassets.androidplatform.net";
    static final String INDEX = "https://" + HOST + "/index.html";
    private final AssetManager assets;
    LocalAssets(AssetManager assets) { this.assets = assets; }

    @Override public boolean shouldOverrideUrlLoading(WebView view, WebResourceRequest req) {
        return true;
    }

    @Override public WebResourceResponse shouldInterceptRequest(WebView view, WebResourceRequest req) {
        Uri url = req.getUrl();
        String path = url.getPath();
        if ("https".equals(url.getScheme()) && HOST.equals(url.getAuthority())
                && "GET".equals(req.getMethod()) && path != null && path.startsWith("/")
                && !path.contains("..") && !path.contains("\\") && path.indexOf(0) < 0
                && (!req.isForMainFrame() || INDEX.equals(url.toString()))) {
            String mime = mimeType(path);
            if (mime != null) try {
                InputStream stream = assets.open(path.substring(1), AssetManager.ACCESS_STREAMING);
                Map<String, String> headers = new HashMap<>();
                headers.put("Content-Security-Policy", "default-src 'none'; script-src 'self'; "
                    + "style-src 'self' 'unsafe-inline'; img-src 'self' data:; font-src 'self' data:; "
                    + "frame-ancestors 'none'; base-uri 'none'; form-action 'none'");
                headers.put("X-Content-Type-Options", "nosniff");
                headers.put("Cache-Control", "no-store");
                return new WebResourceResponse(mime, mime.startsWith("text/") ? "UTF-8" : null,
                    200, "OK", headers, stream);
            } catch (IOException ignored) {
                // Missing assets must fail closed as well.
            }
        }
        return new WebResourceResponse("text/plain", "UTF-8", 404, "Not Found", null,
            new ByteArrayInputStream(new byte[0]));
    }

    private static String mimeType(String path) {
        if ("/index.html".equals(path)) return "text/html";
        if (path.endsWith(".js") || path.endsWith(".mjs")) return "text/javascript";
        if (path.endsWith(".css")) return "text/css";
        if (path.endsWith(".svg")) return "image/svg+xml";
        if (path.endsWith(".webp")) return "image/webp";
        if (path.endsWith(".png")) return "image/png";
        if (path.endsWith(".jpg") || path.endsWith(".jpeg")) return "image/jpeg";
        if (path.endsWith(".woff2")) return "font/woff2";
        if (path.endsWith(".woff")) return "font/woff";
        if (path.endsWith(".ttf")) return "font/ttf";
        if (path.endsWith(".otf")) return "font/otf";
        return null;
    }
}
