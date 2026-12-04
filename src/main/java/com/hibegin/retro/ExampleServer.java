package com.hibegin.retro;

import com.sun.net.httpserver.HttpExchange;
import com.sun.net.httpserver.HttpServer;
import java.io.IOException;
import java.io.InputStream;
import java.net.InetSocketAddress;
import java.util.Map;

/** Local development entry. Hosts can also serve the same browser modules themselves. */
public final class ExampleServer {
    private static final Map<String,String> MIME = Map.of(
        "html", "text/html; charset=utf-8", "js", "text/javascript; charset=utf-8",
        "css", "text/css; charset=utf-8", "wasm", "application/wasm", "jar", "application/java-archive",
        "txt", "text/plain; charset=utf-8", "md", "text/plain; charset=utf-8"
    );

    private static void serve(HttpExchange request) throws IOException {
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
        HttpServer server = HttpServer.create(new InetSocketAddress("127.0.0.1", port), 0);
        server.createContext("/", ExampleServer::serve);
        server.start();
        System.out.println("Retro Software Runtime  http://127.0.0.1:" + server.getAddress().getPort() + "/");
    }
}
