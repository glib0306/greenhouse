package com.greenhouse.iims.field;

import android.content.ContentValues;
import android.content.Context;
import android.database.Cursor;
import android.database.sqlite.SQLiteDatabase;
import android.database.sqlite.SQLiteOpenHelper;

import com.google.gson.JsonObject;
import com.google.gson.JsonParser;
import com.greenhouse.iims.field.core.OutboxOp;
import com.greenhouse.iims.field.core.Store;

import java.util.ArrayList;
import java.util.List;

/** The local copy on the phone (SQLite, private app storage). Rows are kept as JSON per (table, id). */
final class SqliteStore extends SQLiteOpenHelper implements Store {
    SqliteStore(Context c) { super(c, "ghn_field.db", null, 1); }

    @Override public void onCreate(SQLiteDatabase db) {
        db.execSQL("CREATE TABLE rows (tbl TEXT NOT NULL, id INTEGER NOT NULL, seq INTEGER NOT NULL, json TEXT NOT NULL, PRIMARY KEY (tbl, id))");
        db.execSQL("CREATE TABLE meta (k TEXT PRIMARY KEY, v TEXT)");
        db.execSQL("CREATE TABLE outbox (client_uid TEXT PRIMARY KEY, created_at INTEGER NOT NULL, method TEXT NOT NULL, path TEXT NOT NULL, body TEXT, base_seq INTEGER NOT NULL, label TEXT, status TEXT NOT NULL, message TEXT)");
    }
    @Override public void onUpgrade(SQLiteDatabase db, int from, int to) { }

    public String meta(String k) {
        Cursor c = getReadableDatabase().rawQuery("SELECT v FROM meta WHERE k=?", new String[] { k });
        try { return c.moveToFirst() ? c.getString(0) : null; } finally { c.close(); }
    }
    public void setMeta(String k, String v) {
        if (v == null) { getWritableDatabase().delete("meta", "k=?", new String[] { k }); return; }
        ContentValues cv = new ContentValues(); cv.put("k", k); cv.put("v", v);
        getWritableDatabase().insertWithOnConflict("meta", null, cv, SQLiteDatabase.CONFLICT_REPLACE);
    }
    public void upsert(String t, long id, JsonObject row, long seq) {
        ContentValues cv = new ContentValues(); cv.put("tbl", t); cv.put("id", id); cv.put("seq", seq); cv.put("json", row.toString());
        getWritableDatabase().insertWithOnConflict("rows", null, cv, SQLiteDatabase.CONFLICT_REPLACE);
    }
    public void delete(String t, long id) { getWritableDatabase().delete("rows", "tbl=? AND id=?", new String[] { t, String.valueOf(id) }); }
    public JsonObject get(String t, long id) {
        Cursor c = getReadableDatabase().rawQuery("SELECT json FROM rows WHERE tbl=? AND id=?", new String[] { t, String.valueOf(id) });
        try { return c.moveToFirst() ? new JsonParser().parse(c.getString(0)).getAsJsonObject() : null; } finally { c.close(); }
    }
    public long seqOf(String t, long id) {
        Cursor c = getReadableDatabase().rawQuery("SELECT seq FROM rows WHERE tbl=? AND id=?", new String[] { t, String.valueOf(id) });
        try { return c.moveToFirst() ? c.getLong(0) : 0; } finally { c.close(); }
    }
    public List<JsonObject> all(String t) {
        List<JsonObject> out = new ArrayList<>();
        Cursor c = getReadableDatabase().rawQuery("SELECT json FROM rows WHERE tbl=? ORDER BY id", new String[] { t });
        JsonParser p = new JsonParser();
        try { while (c.moveToNext()) out.add(p.parse(c.getString(0)).getAsJsonObject()); } finally { c.close(); }
        return out;
    }
    public int count(String t) {
        Cursor c = getReadableDatabase().rawQuery("SELECT COUNT(*) FROM rows WHERE tbl=?", new String[] { t });
        try { return c.moveToFirst() ? c.getInt(0) : 0; } finally { c.close(); }
    }
    public void clearRows() { getWritableDatabase().delete("rows", null, null); }

    private static ContentValues cv(OutboxOp o) {
        ContentValues cv = new ContentValues();
        cv.put("client_uid", o.clientUid); cv.put("created_at", o.createdAt); cv.put("method", o.method); cv.put("path", o.path);
        cv.put("body", o.body == null ? null : o.body.toString()); cv.put("base_seq", o.baseSeq); cv.put("label", o.label); cv.put("status", o.status); cv.put("message", o.message);
        return cv;
    }
    public void addOp(OutboxOp o) { getWritableDatabase().insertOrThrow("outbox", null, cv(o)); }
    public void updateOp(OutboxOp o) { getWritableDatabase().update("outbox", cv(o), "client_uid=?", new String[] { o.clientUid }); }
    public void deleteOp(String uid) { getWritableDatabase().delete("outbox", "client_uid=?", new String[] { uid }); }
    public List<OutboxOp> ops() {
        List<OutboxOp> out = new ArrayList<>();
        Cursor c = getReadableDatabase().rawQuery("SELECT client_uid, created_at, method, path, body, base_seq, label, status, message FROM outbox ORDER BY created_at, rowid", null);
        JsonParser p = new JsonParser();
        try {
            while (c.moveToNext()) {
                OutboxOp o = new OutboxOp();
                o.clientUid = c.getString(0); o.createdAt = c.getLong(1); o.method = c.getString(2); o.path = c.getString(3);
                o.body = c.isNull(4) ? null : p.parse(c.getString(4)).getAsJsonObject(); o.baseSeq = c.getLong(5); o.label = c.getString(6);
                o.status = c.getString(7); o.message = c.getString(8);
                out.add(o);
            }
        } finally { c.close(); }
        return out;
    }
    public void inTransaction(Runnable work) {
        SQLiteDatabase db = getWritableDatabase();
        db.beginTransaction();
        try { work.run(); db.setTransactionSuccessful(); } finally { db.endTransaction(); }
    }
}
