package com.necto.mobile

import android.content.Context
import org.json.JSONArray
import org.json.JSONObject
import java.io.File
import java.io.InputStream
import java.util.UUID

/**
 * Durable hand-off between Android entry points (ACTION_SEND, quick tile) and
 * the React Native JS thread. The JS core-ts code owns all protocol work; this
 * only stores the raw share and wakes MainActivity.
 */
object ShareInbox {
    data class Item(
        val id: String,
        val kind: String,
        val text: String?,
        val name: String?,
        val mime: String?,
        val size: Long,
    )

    private const val PREFS = "necto_share_inbox"
    private const val KEY_QUEUE = "queue"
    private const val KEY_READY = "paired_ready"
    private const val KEY_PAIR_PROMPT = "pairing_prompt_pending"

    private fun prefs(context: Context) =
        context.applicationContext.getSharedPreferences(PREFS, Context.MODE_PRIVATE)

    private fun read(context: Context): MutableList<Item> {
        val raw = prefs(context).getString(KEY_QUEUE, "[]") ?: "[]"
        val result = mutableListOf<Item>()
        try {
            val array = JSONArray(raw)
            for (i in 0 until array.length()) {
                val o = array.getJSONObject(i)
                result.add(
                    Item(
                        id = o.getString("id"),
                        kind = o.getString("kind"),
                        text = if (o.isNull("text")) null else o.getString("text"),
                        name = if (o.isNull("name")) null else o.getString("name"),
                        mime = if (o.isNull("mime")) null else o.getString("mime"),
                        size = o.optLong("size", 0L),
                    ),
                )
            }
        } catch (_: Exception) {
            // A corrupted queue is dropped rather than blocking new shares forever.
        }
        return result
    }

    private fun write(context: Context, items: List<Item>) {
        val array = JSONArray()
        for (item in items) {
            array.put(
                JSONObject()
                    .put("id", item.id)
                    .put("kind", item.kind)
                    .put("text", item.text ?: JSONObject.NULL)
                    .put("name", item.name ?: JSONObject.NULL)
                    .put("mime", item.mime ?: JSONObject.NULL)
                    .put("size", item.size),
            )
        }
        prefs(context).edit().putString(KEY_QUEUE, array.toString()).commit()
    }

    /** Mirrors the JS runtime's paired state so the share target can reject before copying files. */
    fun setReady(context: Context, ready: Boolean) {
        prefs(context).edit().putBoolean(KEY_READY, ready).commit()
    }

    fun isReady(context: Context): Boolean = prefs(context).getBoolean(KEY_READY, false)

    /** Record one rejected unpaired share so MainActivity can show the prompt. */
    fun markPairingPrompt(context: Context) {
        prefs(context).edit().putBoolean(KEY_PAIR_PROMPT, true).commit()
    }

    fun takePairingPrompt(context: Context): Boolean {
        val pending = prefs(context).getBoolean(KEY_PAIR_PROMPT, false)
        if (pending) prefs(context).edit().putBoolean(KEY_PAIR_PROMPT, false).commit()
        return pending
    }

    @Synchronized
    fun enqueueText(context: Context, text: String): Item {
        val item = Item(
            id = UUID.randomUUID().toString(), kind = "text", text = text,
            name = null, mime = "text/plain", size = text.toByteArray(Charsets.UTF_8).size.toLong(),
        )
        val items = read(context)
        items.add(item)
        write(context, items)
        return item
    }

    @Synchronized
    fun enqueueFile(context: Context, name: String, mime: String?, input: InputStream): Item {
        val id = UUID.randomUUID().toString()
        val file = fileFor(context, id)
        input.use { source -> file.outputStream().use { target -> source.copyTo(target) } }
        val item = Item(
            id = id, kind = "file", text = null, name = name, mime = mime,
            size = file.length(),
        )
        val items = read(context)
        items.add(item)
        write(context, items)
        return item
    }

    @Synchronized
    fun take(context: Context): Item? {
        val items = read(context)
        if (items.isEmpty()) return null
        val first = items.removeAt(0)
        write(context, items)
        return first
    }

    /** Put a failed hand-off back at the front so a later connection can retry it. */
    @Synchronized
    fun requeue(context: Context, item: Item) {
        val items = read(context)
        if (items.none { it.id == item.id }) {
            items.add(0, item)
            write(context, items)
        }
    }

    fun fileFor(context: Context, id: String): File {
        val directory = File(context.applicationContext.filesDir, "share-inbox")
        directory.mkdirs()
        return File(directory, "$id.bin")
    }

    @Synchronized
    fun deleteFile(context: Context, id: String) {
        // The history row may be deleted while the failed share is still waiting
        // in the durable retry queue. Removing the file alone would leave a
        // queue entry that can recreate the deleted task on the next drain.
        val items = read(context)
        if (items.removeAll { it.id == id }) {
            write(context, items)
        }
        try { fileFor(context, id).delete() } catch (_: Exception) { }
    }
}
