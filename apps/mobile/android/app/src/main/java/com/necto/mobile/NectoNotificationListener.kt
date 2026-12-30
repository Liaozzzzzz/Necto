package com.necto.mobile

import android.app.Notification
import android.content.Context
import android.content.Intent
import android.os.Bundle
import android.service.notification.NotificationListenerService
import android.service.notification.StatusBarNotification
import java.security.MessageDigest
import java.util.concurrent.ConcurrentHashMap

/**
 * Android notification mirror source. New notifications are queued for the JS
 * runtime (which owns all encryption/transport); replies from another device
 * are injected back into the original notification action's RemoteInput.
 */
class NectoNotificationListener : NotificationListenerService() {
    private val lastContent = ConcurrentHashMap<String, String>()

    override fun onListenerConnected() {
        super.onListenerConnected()
        instance = this
    }

    override fun onDestroy() {
        if (instance === this) instance = null
        super.onDestroy()
    }

    override fun onNotificationPosted(sbn: StatusBarNotification) {
        try {
            handle(sbn)
        } catch (_: Throwable) {
            // System notification objects vary wildly; never crash the listener.
        }
    }

    private fun handle(sbn: StatusBarNotification) {
        if (sbn.packageName == packageName) return
        val notification = sbn.notification ?: return
        if (sbn.isOngoing) return
        if (notification.flags and Notification.FLAG_GROUP_SUMMARY != 0) return
        val extras = notification.extras ?: return
        val title = extras.getCharSequence(Notification.EXTRA_TITLE)?.toString()?.trim()?.takeIf { it.isNotEmpty() }
        val bigText = extras.getCharSequence(Notification.EXTRA_BIG_TEXT)?.toString()?.trim()?.takeIf { it.isNotEmpty() }
        val normalText = extras.getCharSequence(Notification.EXTRA_TEXT)?.toString()?.trim()?.takeIf { it.isNotEmpty() }
        val text = bigText ?: normalText
        if (title.isNullOrEmpty() && text.isNullOrEmpty()) return

        val actions = notification.actions ?: emptyArray()
        val replyAction = actions.firstOrNull { it.remoteInputs?.isNotEmpty() == true }
        val appName = try {
            val info = packageManager.getApplicationInfo(sbn.packageName, 0)
            packageManager.getApplicationLabel(info).toString()
        } catch (_: Throwable) {
            sbn.packageName
        }

        val id = fingerprint(sbn.key)
        val contentHash = "${title ?: ""}\u0000${text ?: ""}"
        if (lastContent[id] == contentHash) return
        lastContent[id] = contentHash
        if (lastContent.size > 300) lastContent.clear()

        NotificationInbox.enqueue(
            applicationContext,
            NotificationInbox.Item(
                id = id,
                appName = appName.ifBlank { sbn.packageName }.take(200),
                packageName = sbn.packageName.take(256),
                title = title?.take(512),
                text = text?.take(4096),
                postedAtMs = sbn.postTime,
                replyable = replyAction != null,
            ),
        )
        if (replyAction != null) {
            NotificationInbox.rememberReplyTarget(applicationContext, id, sbn.key)
        }
    }

    private fun fingerprint(key: String): String {
        val digest = MessageDigest.getInstance("SHA-256").digest(key.toByteArray(Charsets.UTF_8))
        return digest.take(16).joinToString("") { "%02x".format(it) }
    }

    companion object {
        @Volatile
        private var instance: NectoNotificationListener? = null

        /** Inject a reply through the original notification's RemoteInput action. */
        fun reply(context: Context, notificationId: String, text: String): Boolean {
            val service = instance ?: return false
            val key = NotificationInbox.replyTarget(context, notificationId) ?: return false
            val sbn = try {
                service.activeNotifications.firstOrNull { it.key == key }
            } catch (_: Throwable) {
                null
            } ?: return false
            val action = sbn.notification.actions?.firstOrNull { it.remoteInputs?.isNotEmpty() == true } ?: return false
            val inputs = action.remoteInputs ?: return false
            val result = Bundle()
            for (input in inputs) result.putCharSequence(input.resultKey, text)
            val intent = Intent()
            android.app.RemoteInput.addResultsToIntent(inputs, intent, result)
            try {
                action.actionIntent.send(context, 0, intent)
            } catch (_: Throwable) {
                return false
            }
            return true
        }
    }
}
