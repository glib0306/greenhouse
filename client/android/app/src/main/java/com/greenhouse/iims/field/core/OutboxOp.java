package com.greenhouse.iims.field.core;

import com.google.gson.JsonObject;

import java.util.UUID;

/**
 * A change made on the device, waiting to be sent (status pending) or already answered by the server:
 * applied, rejected (with the server's message, e.g. a pre-harvest interval) or conflict (an administrator decides).
 */
public final class OutboxOp {
    public static final String PENDING = "pending", APPLIED = "applied", REJECTED = "rejected", CONFLICT = "conflict";

    public String clientUid;
    public String method;
    public String path;
    public JsonObject body;
    /** For updates: the server version at which this device last saw the row; -1 for inserts. */
    public long baseSeq = -1;
    /** Short text for the outbox list, e.g. "WO-20261215-0003 completed". */
    public String label;
    public String status = PENDING;
    public String message;
    public long createdAt;

    public static OutboxOp create(String method, String path, JsonObject body, long baseSeq, String label) {
        OutboxOp o = new OutboxOp();
        o.clientUid = UUID.randomUUID().toString();
        o.method = method; o.path = path; o.body = body; o.baseSeq = baseSeq; o.label = label;
        o.createdAt = System.currentTimeMillis();
        return o;
    }

    JsonObject toPush() {
        JsonObject j = new JsonObject();
        j.addProperty("client_uid", clientUid);
        j.addProperty("method", method);
        j.addProperty("path", path);
        j.add("body", body == null ? new JsonObject() : body);
        if (baseSeq >= 0) j.addProperty("base_seq", baseSeq);
        return j;
    }
}
