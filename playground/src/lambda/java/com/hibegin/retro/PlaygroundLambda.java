package com.hibegin.retro;

import com.hibegin.common.util.EnvKit;
import com.hibegin.http.server.api.HttpRequest;
import com.hibegin.http.server.api.HttpResponse;
import com.hibegin.http.server.api.Interceptor;
import com.hibegin.http.server.config.AbstractServerConfig;
import com.hibegin.http.server.config.RequestConfig;
import com.hibegin.http.server.config.ResponseConfig;
import com.hibegin.http.server.config.ServerConfig;
import com.hibegin.lambda.LambdaApplication;
import com.hibegin.lambda.LambdaEventIterator;
import com.hibegin.lambda.LambdaHandler;

import java.io.IOException;
import java.util.Properties;

/** AWS Function URL entry point for the native bootstrap. */
public final class PlaygroundLambda extends AbstractServerConfig {
    private final ServerConfig server = new ServerConfig();
    private final RequestConfig request = new RequestConfig();
    private final ResponseConfig response = new ResponseConfig();

    private PlaygroundLambda() {
        server.setPort(0).setApplicationName("Retro Playground").setDisableSession(true).setDisableSavePidFile(true);
        server.setContextPath("");
        server.addInterceptor(Handler.class);
        request.setRouter(server.getRouter());
        request.setDisableSession(true);
        response.setDisableCookie(true);
        response.setEnableGzip(false);
    }

    @Override public ServerConfig getServerConfig() { return server; }
    @Override public RequestConfig getRequestConfig() { return request; }
    @Override public ResponseConfig getResponseConfig() { return response; }

    public static final class Handler implements Interceptor {
        private final PlaygroundRoutes routes = new PlaygroundRoutes(new Properties());

        public Handler() throws IOException {}

        @Override public boolean doInterceptor(HttpRequest request, HttpResponse response) throws IOException {
            String query = request.getQueryStr();
            routes.serve(request.getMethod().name(), request.getUri(), query.isEmpty() ? null : query, false,
                    (status, headers, length, body) -> {
                        headers.forEach(response::addHeader);
                        response.write(body, status);
                    });
            return false;
        }
    }

    public static void main(String[] args) throws Exception {
        LambdaApplication.initLambdaEnv();
        LambdaEventIterator events = new LambdaEventIterator();
        LambdaHandler handler = new LambdaHandler(new PlaygroundLambda());
        while (events.hasNext()) {
            var invocation = events.next();
            var request = invocation.getValue();
            // Routes use only method, path and query. Skip SWS 4.1.6's body decoder even on a rejected POST.
            request.setBody(null);
            if (EnvKit.isLambdaResponseStreamEnabled()) {
                handler.doStreamingHandle(request, invocation.getKey(), events.getHttpClient());
            } else {
                events.report(handler.doHandle(request), invocation.getKey());
            }
        }
    }
}
