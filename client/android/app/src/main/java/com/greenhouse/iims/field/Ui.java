package com.greenhouse.iims.field;

import android.content.Context;
import android.graphics.Color;
import android.graphics.Typeface;
import android.graphics.drawable.GradientDrawable;
import android.text.InputType;
import android.view.Gravity;
import android.view.View;
import android.view.ViewGroup;
import android.widget.ArrayAdapter;
import android.widget.Button;
import android.widget.EditText;
import android.widget.LinearLayout;
import android.widget.Spinner;
import android.widget.TextView;

import com.google.gson.JsonElement;
import com.google.gson.JsonObject;

import java.text.SimpleDateFormat;
import java.util.Date;
import java.util.List;
import java.util.Locale;

/** Small view builders: the screens are built in code to keep the app to a handful of files. */
final class Ui {
    static final int GREEN = Color.parseColor("#10994A"), TEXT = Color.parseColor("#14233A"), DIM = Color.parseColor("#4B5D78"),
        WARN = Color.parseColor("#B77900"), BAD = Color.parseColor("#C42B2C"), CARD = Color.WHITE, BG = Color.parseColor("#EEF5F0");

    static int dp(Context c, int v) { return Math.round(v * c.getResources().getDisplayMetrics().density); }

    static LinearLayout column(Context c) {
        LinearLayout l = new LinearLayout(c);
        l.setOrientation(LinearLayout.VERTICAL);
        int p = dp(c, 14); l.setPadding(p, p, p, p);
        return l;
    }
    static LinearLayout card(Context c) {
        LinearLayout l = new LinearLayout(c);
        l.setOrientation(LinearLayout.VERTICAL);
        int p = dp(c, 12); l.setPadding(p, p, p, p);
        GradientDrawable g = new GradientDrawable(); g.setColor(CARD); g.setCornerRadius(dp(c, 12)); g.setStroke(1, Color.parseColor("#D7E3DA"));
        l.setBackground(g);
        LinearLayout.LayoutParams lp = new LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT);
        lp.bottomMargin = dp(c, 10); l.setLayoutParams(lp);
        return l;
    }
    static TextView text(Context c, String s, float sp, int color, boolean bold) {
        TextView t = new TextView(c);
        t.setText(s); t.setTextSize(sp); t.setTextColor(color);
        if (bold) t.setTypeface(Typeface.DEFAULT_BOLD);
        return t;
    }
    static TextView title(Context c, String s) { TextView t = text(c, s, 18, TEXT, true); t.setPadding(0, 0, 0, dp(c, 8)); return t; }
    static TextView label(Context c, String s) { TextView t = text(c, s, 13, DIM, false); t.setPadding(0, dp(c, 8), 0, dp(c, 2)); return t; }
    static EditText edit(Context c, String hint, boolean number) {
        EditText e = new EditText(c);
        e.setHint(hint); e.setSingleLine(true);
        if (number) e.setInputType(InputType.TYPE_CLASS_NUMBER | InputType.TYPE_NUMBER_FLAG_DECIMAL);
        return e;
    }
    static Button button(Context c, String s, boolean primary, View.OnClickListener on) {
        Button b = new Button(c);
        b.setText(s); b.setAllCaps(false); b.setOnClickListener(on);
        if (primary) { b.setTextColor(Color.WHITE); GradientDrawable g = new GradientDrawable(); g.setColor(GREEN); g.setCornerRadius(dp(c, 8)); b.setBackground(g); }
        return b;
    }
    static View pill(Context c, String s, int color) {
        TextView t = text(c, s, 12, color, true);
        GradientDrawable g = new GradientDrawable(); g.setColor(Color.argb(30, Color.red(color), Color.green(color), Color.blue(color))); g.setCornerRadius(dp(c, 6));
        t.setBackground(g); int p = dp(c, 6); t.setPadding(p, dp(c, 2), p, dp(c, 2)); t.setGravity(Gravity.CENTER);
        return t;
    }

    /** An item in a spinner: id plus display text. */
    static final class Item {
        final long id; final String text;
        Item(long id, String text) { this.id = id; this.text = text; }
        @Override public String toString() { return text; }
    }
    static Spinner spinner(Context c, List<Item> items) {
        Spinner s = new Spinner(c);
        ArrayAdapter<Item> a = new ArrayAdapter<>(c, android.R.layout.simple_spinner_item, items);
        a.setDropDownViewResource(android.R.layout.simple_spinner_dropdown_item);
        s.setAdapter(a);
        return s;
    }
    /** Number typed in a field, or null when empty or not a number. */
    static Double parse(EditText e) {
        String s = e.getText().toString().trim().replace(',', '.');
        if (s.isEmpty()) return null;
        try { double v = Double.parseDouble(s); return Double.isNaN(v) || Double.isInfinite(v) ? null : v; } catch (NumberFormatException x) { return null; }
    }
    static long selectedId(Spinner s) { Object o = s.getSelectedItem(); return o == null ? -1 : ((Item) o).id; }

    // ---------- JSON field access (rows from the server)
    static String str(JsonObject o, String k) { JsonElement e = o == null ? null : o.get(k); return e == null || e.isJsonNull() ? "" : e.getAsString(); }
    static long num(JsonObject o, String k) { JsonElement e = o == null ? null : o.get(k); try { return e == null || e.isJsonNull() ? -1 : e.getAsLong(); } catch (RuntimeException x) { return -1; } }
    static String today() { return new SimpleDateFormat("yyyy-MM-dd", Locale.US).format(new Date()); }
    static String time(long ms) { return ms <= 0 ? "—" : new SimpleDateFormat("yyyy-MM-dd HH:mm", Locale.US).format(new Date(ms)); }
}
