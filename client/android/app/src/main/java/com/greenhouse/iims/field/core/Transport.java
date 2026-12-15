package com.greenhouse.iims.field.core;

import com.google.gson.JsonElement;

import java.io.IOException;

/** One HTTP call to the Greenhouse IIMS API ("/api" is added by the implementation). */
public interface Transport {
    final class Response {
        public final int status;
        public final JsonElement body;
        public Response(int status, JsonElement body) { this.status = status; this.body = body; }
        public boolean ok() { return status >= 200 && status < 300; }
        public String message() {
            if (body != null && body.isJsonObject() && body.getAsJsonObject().has("message")) return body.getAsJsonObject().get("message").getAsString();
            return "HTTP " + status;
        }
    }

    /** @throws IOException when the server cannot be reached (the device stays offline; nothing is lost). */
    Response request(String method, String path, JsonElement body) throws IOException;
}
