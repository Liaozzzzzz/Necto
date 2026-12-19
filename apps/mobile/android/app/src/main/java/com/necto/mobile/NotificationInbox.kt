package com.necto.mobile

import android.content.Context
import org.json.JSONArray
import org.json.JSONObject

/**
 * Durable queue for mirrored Android notifications plus the reply targets that
 * map a mirrored notification_id to the NotificationListenerService key.
 * Only system-integration data lives here; the JS core-ts runtime encrypts
 * and sends the notification content.
 */
object NotificationInbox {
    data class Item(
        val id: String,
        val appName: String,
        val packageName: String,
        val title: String?,
        val text: String?,
        val postedAtMs: Long,
        val replyable: Boolean,
    )

    private const val PREFS = "necto_notification_inbox"
    private const val KEY_QUEUE = "queue"
    private const val KEY_REPLY = "reply_targets"
    private const val MAX_QUEUE = 50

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
                        appName = o.getString("appName"),
                        packageName = o.getString("packageName"),
                        title = if (o.isNull("title")) null else o.getString("title"),
                        text = if (o.isNull("text")) null else o.getString("text"),
                        postedAtMs = o.optLong("postedAtMs", 0L),
                        replyable = o.optBoolean("replyable", false),
                    ),
                )
            }
        } catch (_: Exception) {
            result.clear()
        }
        return result
    }

    private fun write(context: Context, items: List<Item>) {
        val array = JSONArray()
        for (item in items) {
            array.put(
                JSONObject()
                    .put("id", item.id)
                    .put("appName", item.appName)
                    .put("packageName", item.packageName)
                    .put("title", item.title ?: JSONObject.NULL)
                    .put("text", item.text ?: JSONObject.NULL)
                    .put("postedAtMs", item.postedAtMs)
                    .put("replyable", item.replyable),
            )
        }
        prefs(context).edit().putString(KEY_QUEUE, array.toString()).commit()
    }

    /** Queue a notification. Updates with the same id replace the older queued copy. */
    @Synchronized
    fun enqueue(context: Context, item: Item) {
        val items = read(context)
        items.removeAll { it.id == item.id }
        items.add(item)
        while (items.size > MAX_QUEUE) items.removeAt(0)
        write(context, items)
    }

    @Synchronized
    fun take(context: Context): Item? {
        val items = read(context)
        if (items.isEmpty()) return null
        val first = items.removeAt(0)
        write(context, items)
        return first
    }

    @Synchronized
    fun rememberReplyTarget(context: Context, id: String, notificationKey: String) {
        val reply = replyTargets(context)
        reply.put(id, notificationKey)
        prefs(context).edit().putString(KEY_REPLY, reply.toString()).commit()
    }

    @Synchronized
    fun replyTarget(context: Context, id: String): String? {
        val reply = replyTargets(context)
        return if (reply.has(id)) reply.optString(id) else null
    }

    private fun replyTargets(context: Context): JSONObject =
        try { JSONObject(prefs(context).getString(KEY_REPLY, "{}") ?: "{}") } catch (_: Exception) { JSONObject() }
}
