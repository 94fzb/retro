package com.hibegin.retro;

import com.sun.net.httpserver.HttpExchange;
import java.io.IOException;
import java.io.InputStream;
import java.net.HttpURLConnection;
import java.net.URI;

/** Same-origin adapter for the development example's public image library. */
final class LibraryProxy {
    private static final String ROOT = "https://soft.pxmux.com/";
    private static final int PACKAGE_LIMIT = 64 * 1024 * 1024;
    private LibraryProxy() {}

    static void firmware(HttpExchange request, String name) throws IOException {
        boolean manifest = name.matches("[a-z0-9-]{1,40}[.]json");
        if (!manifest && !name.matches("[0-9a-f]{64}[.]zip")) {
            request.sendResponseHeaders(404, -1);
            return;
        }
        serve(request, "attached/retro-firmware/v1/" + name, manifest ? 16 * 1024 : PACKAGE_LIMIT,
              manifest ? "application/json" : "application/zip", manifest ? "no-cache" : "public, max-age=31536000, immutable");
    }

    static void hd(HttpExchange request, String name) throws IOException {
        String query = request.getRequestURI().getRawQuery();
        if (!name.matches("[0-9a-f]{64}[.]bin") || query != null && !query.matches("epoch=[0-9]{1,12}")) {
            request.sendResponseHeaders(404, -1);
            return;
        }
        serve(request, "attached/retro-hd/v1/" + name + (query == null ? "" : "?" + query),
              32 * 1024 * 1024, "application/octet-stream", "no-cache");
    }

    static void bounceDemo(HttpExchange request) throws IOException {
        serve(request, "attached/retro/bounce-tales/3628194f7c5815a39288a17c8dc1b03c.jar", 1024 * 1024,
              "application/java-archive", "public, max-age=3600");
    }

    static void font(HttpExchange request, String name) throws IOException {
        if (!name.matches("(?:(?:sans|title)-[A-Za-z0-9_-]{8}[.]woff|han-(?:common|[0-9]{4})-[A-Za-z0-9_-]{8}[.]woff2)")) {
            request.sendResponseHeaders(404, -1);
            return;
        }
        serve(request, "p/retro-runtime/assets/" + name, 2 * 1024 * 1024,
              name.endsWith(".woff2") ? "font/woff2" : "font/woff", "public, max-age=31536000, immutable");
    }

    private static void serve(HttpExchange request, String path, int limit, String type, String cache) throws IOException {
        boolean head = request.getRequestMethod().equals("HEAD");
        HttpURLConnection upstream = (HttpURLConnection) URI.create(ROOT + path).toURL().openConnection();
        upstream.setInstanceFollowRedirects(false);
        upstream.setRequestMethod(head ? "HEAD" : "GET");
        upstream.setConnectTimeout(10000);
        upstream.setReadTimeout(60000);
        try {
            int status = upstream.getResponseCode();
            if (status != 200) {
                request.sendResponseHeaders(status == 404 || status == 410 ? status : 502, -1);
                return;
            }
            long size = upstream.getContentLengthLong();
            if (size > limit) {
                request.sendResponseHeaders(502, -1);
                return;
            }
            request.getResponseHeaders().set("Content-Type", type);
            request.getResponseHeaders().set("Cache-Control", cache);
            if (head) {
                if (size >= 0) request.getResponseHeaders().set("Content-Length", Long.toString(size));
                request.sendResponseHeaders(200, -1);
                return;
            }
            try (InputStream body = upstream.getInputStream()) {
                request.sendResponseHeaders(200, size < 0 ? 0 : size);
                byte[] block = new byte[32 * 1024];
                int count, total = 0;
                while ((count = body.read(block)) != -1) {
                    total += count;
                    if (total > limit) throw new IOException("Resource exceeds limit");
                    request.getResponseBody().write(block, 0, count);
                }
            }
        } catch (IOException e) {
            if (request.getResponseCode() == -1) request.sendResponseHeaders(502, -1);
            else throw e;
        } finally { upstream.disconnect(); }
    }
}
