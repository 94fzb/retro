package com.hibegin.retro;

import java.io.ByteArrayInputStream;
import java.io.IOException;
import java.io.InputStream;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.Path;
import java.util.HashMap;
import java.util.Map;
import java.util.Properties;
import java.util.StringJoiner;

/** Shared routes for the local JAR and the Lambda Function URL. */
final class PlaygroundRoutes {
    interface Reply {
        /** Consumes the body before returning. A null body sends only headers. */
        void send(int status, Map<String, String> headers, long length, InputStream body) throws IOException;

        default void empty(int status) throws IOException {
            send(status, Map.of(), -1, null);
        }
    }

    private static final Map<String,String> MIME = Map.of(
        "png", "image/png", "json", "application/json", "svg", "image/svg+xml", "html", "text/html; charset=utf-8", "js", "text/javascript; charset=utf-8",
        "css", "text/css; charset=utf-8", "wasm", "application/wasm", "jar", "application/java-archive",
        "txt", "text/plain; charset=utf-8", "md", "text/plain; charset=utf-8"
    );

    private final Map<String,Path> firmware = new HashMap<>();
    private final byte[] catalog;

    PlaygroundRoutes(Properties library) throws IOException {
        StringJoiner parts = new StringJoiner(",", "[", "]");
        for (int i = 1; i <= 3; i++) {
            String file = library.getProperty("rm303." + i);
            if (file == null && i == 1) break;
            if (file == null) throw new IOException("Missing firmware part for rm303");
            Path path = Path.of(file).toRealPath();
            String name = path.getFileName().toString();
            if (!Files.isRegularFile(path) || !name.matches("[a-zA-Z0-9_.() -]+"))
                throw new IOException("Invalid firmware file for rm303");
            String url = "firmware/rm303/" + i;
            firmware.put("/" + url, path);
            parts.add("{\"name\":\"" + name + "\",\"url\":\"" + url + "\"}");
        }
        String models = parts.length() > 2 ? "{\"rm303\":" + parts + "}" : "{}";
        catalog = models.getBytes(StandardCharsets.UTF_8);
    }

    void serve(String method, String path, String query, boolean local, Reply reply) throws IOException {
        boolean head = method.equals("HEAD");
        if (!head && !method.equals("GET")) {
            reply.send(405, Map.of("Allow", "GET, HEAD"), -1, null);
            return;
        }
        if (path.contains("..") || !path.matches("/[a-zA-Z0-9@._/-]*") || path.endsWith("/") && !path.equals("/")) {
            reply.empty(404);
            return;
        }
        if (path.startsWith("/firmware-library/")) {
            LibraryProxy.firmware(reply, head, path.substring("/firmware-library/".length()));
            return;
        }
        if (path.startsWith("/hd-library/")) {
            LibraryProxy.hd(reply, head, path.substring("/hd-library/".length()), query);
            return;
        }
        if (path.equals("/demos/bounce-tales.jar")) {
            LibraryProxy.bounceDemo(reply, head);
            return;
        }
        if (local && path.equals("/firmware-catalog.json")) {
            reply.send(200, Map.of("Content-Type", "application/json"), catalog.length,
                    head ? null : new ByteArrayInputStream(catalog));
            return;
        }
        Path part = local ? firmware.get(path) : null;
        if (part != null) {
            try (InputStream input = head ? null : Files.newInputStream(part)) {
                reply.send(200, Map.of("Content-Type", "application/octet-stream"), Files.size(part), input);
            }
            return;
        }
        if (path.equals("/")) path = "/index.html";
        try (InputStream input = PlaygroundRoutes.class.getResourceAsStream("/META-INF/retro-playground" + path)) {
            if (input == null) {
                reply.empty(404);
                return;
            }
            String type = MIME.getOrDefault(path.substring(path.lastIndexOf('.') + 1), "application/octet-stream");
            reply.send(200, Map.of("Content-Type", type, "X-Content-Type-Options", "nosniff"), -1, head ? null : input);
        }
    }
}
