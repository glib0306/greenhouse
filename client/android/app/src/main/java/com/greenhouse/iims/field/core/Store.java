package com.greenhouse.iims.field.core;

import com.google.gson.JsonObject;

import java.util.List;

/**
 * Local copy of the server tables and the outbox of offline changes.
 * SqliteStore on the phone, MemoryStore in the PC tests.
 */
public interface Store {
    String meta(String key);
    void setMeta(String key, String value);

    /** Inserts or replaces a row; seq is the server version at which this copy was taken. */
    void upsert(String table, long id, JsonObject row, long seq);
    void delete(String table, long id);
    JsonObject get(String table, long id);
    long seqOf(String table, long id);
    List<JsonObject> all(String table);
    int count(String table);
    /** Removes every table row (the outbox and settings stay), before a new snapshot. */
    void clearRows();

    void addOp(OutboxOp op);
    void updateOp(OutboxOp op);
    void deleteOp(String clientUid);
    /** Oldest first. */
    List<OutboxOp> ops();

    /** Runs the work as one transaction where the store supports it. */
    void inTransaction(Runnable work);
}
