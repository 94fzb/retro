package com.hibegin.retro;

import com.sun.net.httpserver.HttpExchange;
import com.sun.net.httpserver.HttpServer;
import java.io.IOException;
import java.net.InetSocketAddress;
import java.nio.file.Files;
import java.nio.file.Path;
import java.util.Properties;

/** Local development entry. Hosts can also serve the same browser modules themselves. */
public final class PlaygroundServer {
    private final PlaygroundRoutes routes;

    PlaygroundServer(Properties library) throws IOException {
        routes = new PlaygroundRoutes(library);
    }

    private void serve(HttpExchange request) throws IOException {
        try (request) {
            String host = request.getRequestHeaders().getFirst("Host");
            boolean local = request.getRemoteAddress().getAddress().isLoopbackAddress() && host != null
                && host.matches("(?i)(localhost|127[.]0[.]0[.]1|\\[::1\\])(:[0-9]+)?")
                && !"cross-site".equalsIgnoreCase(request.getRequestHeaders().getFirst("Sec-Fetch-Site"));
            var uri = request.getRequestURI();
            routes.serve(request.getRequestMethod(), uri.getPath(), uri.getRawQuery(), local, (status, headers, length, body) -> {
                headers.forEach(request.getResponseHeaders()::set);
                if (length >= 0) request.getResponseHeaders().set("Content-Length", Long.toString(length));
                request.sendResponseHeaders(status, body == null || length == 0 ? -1 : Math.max(0, length));
                if (body != null) body.transferTo(request.getResponseBody());
            });
        }
    }

    public static void main(String[] args) throws IOException {
        int port = args.length == 0 ? 6068 : Integer.parseInt(args[0]);
        HttpServer server = HttpServer.create(new InetSocketAddress("0.0.0.0", port), 0);
        Properties library = new Properties();
        if (args.length > 1) {
            try (var reader = Files.newBufferedReader(Path.of(args[1]))) { library.load(reader); }
        }
        server.createContext("/", new PlaygroundServer(library)::serve);
        server.setExecutor(java.util.concurrent.Executors.newFixedThreadPool(8));
        server.start();
        System.out.println("Retro Software Playground listening on " + server.getAddress().getHostString() + ":" + server.getAddress().getPort());
    }
}
