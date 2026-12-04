package com.hibegin.retro;

import java.io.IOException;
import java.io.InputStream;
import java.net.HttpURLConnection;
import java.net.URI;
import java.util.Map;

/** Same-origin proxy for the public Playground library. */
final class LibraryProxy {
    private static final String ROOT = "https://soft.pxmux.com/";
    private static final int PACKAGE_LIMIT = 64 * 1024 * 1024;
    private LibraryProxy() {}

    static void firmware(PlaygroundRoutes.Reply reply, boolean head, String name) throws IOException {
        boolean manifest = name.matches("[a-z0-9-]{1,40}[.]json");
        if (!manifest && !name.matches("[0-9a-f]{64}[.]zip")) {
            reply.empty(404);
            return;
        }
        serve(reply, head, "attached/retro-firmware/v1/" + name, manifest ? 16 * 1024 : PACKAGE_LIMIT,
              manifest ? "application/json" : "application/zip", manifest ? "no-cache" : "public, max-age=31536000, immutable");
    }

    static void hd(PlaygroundRoutes.Reply reply, boolean head, String name, String query) throws IOException {
        if (!name.matches("[0-9a-f]{64}[.]bin") || query != null && !query.matches("epoch=[0-9]{1,12}")) {
            reply.empty(404);
            return;
        }
        serve(reply, head, "attached/retro-hd/v1/" + name + (query == null ? "" : "?" + query),
              32 * 1024 * 1024, "application/octet-stream", "no-cache");
    }

    static void bounceDemo(PlaygroundRoutes.Reply reply, boolean head) throws IOException {
        serve(reply, head, "attached/retro/bounce-tales/3628194f7c5815a39288a17c8dc1b03c.jar", 1024 * 1024,
              "application/java-archive", "public, max-age=3600");
    }

    private static void serve(PlaygroundRoutes.Reply reply, boolean head, String path, int limit, String type, String cache) throws IOException {
        HttpURLConnection upstream = (HttpURLConnection) URI.create(ROOT + path).toURL().openConnection();
        upstream.setInstanceFollowRedirects(false);
        upstream.setRequestMethod(head ? "HEAD" : "GET");
        upstream.setConnectTimeout(10000);
        upstream.setReadTimeout(60000);
        try {
            long length;
            int status;
            InputStream body = null;
            try {
                status = upstream.getResponseCode();
                length = upstream.getContentLengthLong();
                if (status == 200 && length <= limit && !head) {
                    body = new LimitedStream(upstream.getInputStream(), limit);
                }
            } catch (IOException e) {
                reply.empty(502);
                return;
            }
            if (status != 200 || length > limit) {
                reply.empty(status == 404 || status == 410 ? status : 502);
                return;
            }
            try (InputStream input = body) {
                reply.send(200, Map.of("Content-Type", type, "Cache-Control", cache), length, input);
            }
        } finally {
            upstream.disconnect();
        }
    }

    private static final class LimitedStream extends InputStream {
        private final InputStream input;
        private int remaining;
        LimitedStream(InputStream input, int limit) {
            this.input = input;
            remaining = limit;
        }
        @Override public int read(byte[] bytes, int offset, int length) throws IOException {
            int count = input.read(bytes, offset, Math.min(length, remaining + 1));
            if (count > remaining) throw new IOException("Resource exceeds limit");
            if (count > 0) remaining -= count;
            return count;
        }
        @Override public int read() throws IOException {
            int value = input.read();
            if (value >= 0) {
                if (remaining == 0) throw new IOException("Resource exceeds limit");
                remaining--;
            }
            return value;
        }
        @Override public void close() throws IOException {
            input.close();
        }
    }
}
