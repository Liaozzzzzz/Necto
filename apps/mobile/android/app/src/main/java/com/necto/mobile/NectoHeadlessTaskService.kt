package com.necto.mobile

import android.content.Context
import android.content.Intent
import com.facebook.react.HeadlessJsTaskService
import com.facebook.react.bridge.Arguments
import com.facebook.react.jstasks.HeadlessJsTaskConfig

/**
 * Starts the React Native JS runtime without an Activity so the shared
 * MobileRuntime can reconnect and drain queued shares/notifications while the
 * phone is locked or the UI process was previously killed.
 */
class NectoHeadlessTaskService : HeadlessJsTaskService() {
    override fun getTaskConfig(intent: Intent?): HeadlessJsTaskConfig {
        // No timeout: the runtime lives as long as the foreground NectoService.
        // allowedInForeground=true lets the UI and this task share one JS context.
        return HeadlessJsTaskConfig("NectoHeadless", Arguments.createMap(), 0L, true)
    }

    companion object {
        fun start(context: Context) {
            try {
                context.startService(Intent(context, NectoHeadlessTaskService::class.java))
            } catch (_: Throwable) {
                // Background-service limits can reject the start on some ROMs;
                // the next foreground service restart will try again.
            }
        }
    }
}
