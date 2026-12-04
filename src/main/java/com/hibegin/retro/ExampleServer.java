package com.hibegin.retro;

import com.sun.net.httpserver.HttpExchange;
import com.sun.net.httpserver.HttpServer;
import java.io.IOException;
import java.io.InputStream;
import java.net.InetSocketAddress;
import java.nio.file.Files;
import java.nio.file.Path;
import java.nio.charset.StandardCharsets;
import java.util.*;

/** Local development entry. Hosts can also serve the same browser modules themselves. */
public final class ExampleServer {
    private static final Map<String,String> MIME = Map.of(
        "woff", "font/woff", "woff2", "font/woff2", "svg", "image/svg+xml", "html", "text/html; charset=utf-8", "js", "text/javascript; charset=utf-8",
        "css", "text/css; charset=utf-8", "wasm", "application/wasm", "jar", "application/java-archive",
        "txt", "text/plain; charset=utf-8", "md", "text/plain; charset=utf-8"
    );

    private final Map<String,Path> firmware = new HashMap<>();
    private final byte[] catalog;
    private final Path fontDir;

    ExampleServer(Properties library) throws IOException {
        String fonts = library.getProperty("s40.fontDir");
        fontDir = fonts == null ? null : Path.of(fonts).toRealPath();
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

    private void serve(HttpExchange request) throws IOException {
        try {
            String method = request.getRequestMethod();
            if (!method.equals("GET") && !method.equals("HEAD")) {
                request.getResponseHeaders().set("Allow", "GET, HEAD");
                request.sendResponseHeaders(405, -1);
                return;
            }
            String path = request.getRequestURI().getPath();
            if (path.contains("..") || !path.matches("/[a-zA-Z0-9._/-]*")) {
                request.sendResponseHeaders(404, -1);
                return;
            }
            if (path.startsWith("/firmware-library/")) {
                LibraryProxy.firmware(request, path.substring("/firmware-library/".length()));
                return;
            }
            if (path.startsWith("/font-library/")) {
                LibraryProxy.font(request, path.substring("/font-library/".length()));
                return;
            }
            if (path.startsWith("/hd-library/")) {
                LibraryProxy.hd(request, path.substring("/hd-library/".length()));
                return;
            }
            if (path.equals("/demos/bounce-tales.jar")) {
                LibraryProxy.bounceDemo(request);
                return;
            }
            String host = request.getRequestHeaders().getFirst("Host");
            boolean local = request.getRemoteAddress().getAddress().isLoopbackAddress() && host != null
                && host.matches("(?i)(localhost|127[.]0[.]0[.]1|\\[::1\\])(:[0-9]+)?")
                && !"cross-site".equalsIgnoreCase(request.getRequestHeaders().getFirst("Sec-Fetch-Site"));
            if (local && path.equals("/firmware-catalog.json")) {
                request.getResponseHeaders().set("Content-Type", "application/json");
                request.sendResponseHeaders(200, method.equals("HEAD") ? -1 : catalog.length);
                if (method.equals("GET")) request.getResponseBody().write(catalog);
                return;
            }
            Path part = local ? firmware.get(path) : null;
            if (part != null) {
                request.getResponseHeaders().set("Content-Type", "application/octet-stream");
                request.sendResponseHeaders(200, method.equals("HEAD") ? -1 : Files.size(part));
                if (method.equals("GET")) Files.copy(part, request.getResponseBody());
                return;
            }
            if (local && fontDir != null && path.equals("/s40-fonts.css")) {
                request.getResponseHeaders().set("Cache-Control", "private, no-store");
                request.getResponseHeaders().set("Location", "/local-typography/s40.css");
                request.sendResponseHeaders(302, -1);
                return;
            }
            if (path.startsWith("/local-typography/")) {
                String file = path.substring("/local-typography/".length());
                if (!local || fontDir == null || !file.matches("s40[.]css|han[.]css|fonts/(sans|title)[.]woff|fonts/han-(common|[0-9]{4})[.]woff2")) {
                    request.sendResponseHeaders(404, -1);
                    return;
                }
                Path source = fontDir.resolve(file);
                if (!Files.isRegularFile(source) || !source.toRealPath().startsWith(fontDir)) {
                    request.sendResponseHeaders(404, -1);
                    return;
                }
                request.getResponseHeaders().set("Cache-Control", "private, no-store");
                request.getResponseHeaders().set("Content-Type", MIME.get(file.substring(file.lastIndexOf('.') + 1)));
                request.sendResponseHeaders(200, method.equals("HEAD") ? -1 : Files.size(source));
                if (method.equals("GET")) Files.copy(source, request.getResponseBody());
                return;
            }
            if (path.equals("/")) path = "/index.html";
            String resource = path.startsWith("/engine/") ? "/META-INF/retro-runtime/browser/" + path.substring(8)
                : "/META-INF/retro-example" + path;
            try (InputStream input = ExampleServer.class.getResourceAsStream(resource)) {
                if (input == null) { request.sendResponseHeaders(404, -1); return; }
                request.getResponseHeaders().set("Content-Type", MIME.getOrDefault(
                    path.substring(path.lastIndexOf('.') + 1), "application/octet-stream"));
                request.getResponseHeaders().set("X-Content-Type-Options", "nosniff");
                request.sendResponseHeaders(200, method.equals("HEAD") ? -1 : 0);
                if (method.equals("GET")) input.transferTo(request.getResponseBody());
            }
        } finally { request.close(); }
    }

    public static void main(String[] args) throws IOException {
        int port = args.length == 0 ? 6068 : Integer.parseInt(args[0]);
        HttpServer server = HttpServer.create(new InetSocketAddress("0.0.0.0", port), 0);
        Properties library = new Properties();
        if (args.length > 1) {
            try (var reader = Files.newBufferedReader(Path.of(args[1]))) { library.load(reader); }
        }
        server.createContext("/", new ExampleServer(library)::serve);
        server.setExecutor(java.util.concurrent.Executors.newFixedThreadPool(8));
        server.start();
        System.out.println("Retro Software Runtime listening on " + server.getAddress().getHostString() + ":" + server.getAddress().getPort());
    }
}
