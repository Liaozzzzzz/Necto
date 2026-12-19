package com.necto.mobile

import android.content.ContentValues
import android.content.Context
import android.database.sqlite.SQLiteDatabase
import android.database.sqlite.SQLiteOpenHelper
import org.json.JSONArray

/**
 * Device-local clipboard history in SQLite. Each row stores the serialized
 * HistoryEntry JSON so the TypeScript runtime stays the single owner of the
 * entry schema while native storage handles durable ordering, pin flags and
 * large rich payloads without AsyncStorage size limits.
 */
class HistoryStore(context: Context) :
    SQLiteOpenHelper(context.applicationContext, "necto-history.db", null, 1) {
    override fun onCreate(db: SQLiteDatabase) {
        db.execSQL(
            "CREATE TABLE clip_history (" +
                "id TEXT PRIMARY KEY, " +
                "entry_json TEXT NOT NULL, " +
                "at_ms INTEGER NOT NULL, " +
                "pinned INTEGER NOT NULL DEFAULT 0)",
        )
        db.execSQL("CREATE INDEX idx_clip_history_at ON clip_history(at_ms DESC)")
    }

    override fun onUpgrade(db: SQLiteDatabase, oldVersion: Int, newVersion: Int) {
        // v1 is the initial schema. Future versions add ALTER migrations here.
    }

    fun replaceAll(entriesJson: String): Int {
        val entries = JSONArray(entriesJson)
        val db = writableDatabase
        db.beginTransaction()
        try {
            db.delete("clip_history", null, null)
            for (i in 0 until entries.length()) {
                val entry = entries.getJSONObject(i)
                val values = ContentValues().apply {
                    put("id", entry.getString("id"))
                    put("entry_json", entry.toString())
                    put("at_ms", entry.optLong("atMs", 0))
                    put("pinned", if (entry.optBoolean("pinned", false)) 1 else 0)
                }
                db.insertWithOnConflict("clip_history", null, values, SQLiteDatabase.CONFLICT_REPLACE)
            }
            db.setTransactionSuccessful()
        } finally {
            db.endTransaction()
        }
        return entries.length()
    }

    fun loadAll(): List<String> {
        val out = ArrayList<String>()
        readableDatabase.rawQuery(
            "SELECT entry_json FROM clip_history ORDER BY at_ms DESC, id",
            null,
        ).use { cursor ->
            while (cursor.moveToNext()) out.add(cursor.getString(0))
        }
        return out
    }
}
