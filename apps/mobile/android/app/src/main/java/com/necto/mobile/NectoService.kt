package com.necto.mobile

import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.app.Service
import android.content.Context
import android.content.Intent
import android.os.Build
import android.os.IBinder
import com.facebook.react.bridge.Arguments
import com.facebook.react.bridge.ReactApplicationContext
import com.facebook.react.modules.core.DeviceEventManagerModule

/**
 * Keeps the process (and the React Native JS thread while the activity is
 * alive) in the foreground so a paired phone can receive queued clips.
 * It carries no protocol state; JS owns sync and calls updateNotification.
 */
class NectoService : Service() {
    override fun onCreate() {
        super.onCreate()
        createChannel()
        startForeground(NOTIFICATION_ID, buildNotification(NectoStatus.label))
        emitState(true)
        // We are a foreground service now, so starting the JS-only service is
        // allowed even when the process was created by BootReceiver.
        NectoHeadlessTaskService.start(applicationContext)
    }

    override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
        startForeground(NOTIFICATION_ID, buildNotification(NectoStatus.label))
        return START_STICKY
    }

    override fun onBind(intent: Intent?): IBinder? = null

    private fun createChannel() {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
            val manager = getSystemService(NotificationManager::class.java)
            val channel = NotificationChannel(
                CHANNEL_ID, "Necto 后台同步", NotificationManager.IMPORTANCE_LOW,
            ).apply { setShowBadge(false) }
            manager.createNotificationChannel(channel)
        }
    }

    private fun buildNotification(label: String): Notification {
        val open = PendingIntent.getActivity(
            this, 0, Intent(this, MainActivity::class.java),
            PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE,
        )
        val builder = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
            Notification.Builder(this, CHANNEL_ID)
        } else {
            @Suppress("DEPRECATION")
            Notification.Builder(this)
        }
        return builder
            .setContentTitle("Necto")
            .setContentText(label)
            .setSmallIcon(android.R.drawable.stat_notify_sync)
            .setContentIntent(open)
            .setOngoing(true)
            .build()
    }

    companion object {
        private const val CHANNEL_ID = "necto_sync"
        private const val NOTIFICATION_ID = 101

        fun start(context: Context) {
            val intent = Intent(context, NectoService::class.java)
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
                context.startForegroundService(intent)
            } else {
                context.startService(intent)
            }
        }

        fun stop(context: Context) {
            context.stopService(Intent(context, NectoService::class.java))
        }

        fun updateNotification(context: Context, label: String) {
            val instance = activeInstance ?: return
            try {
                instance.startForeground(NOTIFICATION_ID, instance.buildNotification(label))
            } catch (_: Exception) { }
        }

        @Volatile
        private var activeInstance: NectoService? = null

        /** NectoModule binds its React context so the service can wake JS on lifecycle changes. */
        @Volatile
        private var reactContext: ReactApplicationContext? = null

        fun bindReactContext(context: ReactApplicationContext) {
            reactContext = context
        }

        private fun emitState(active: Boolean) {
            val context = reactContext ?: return
            try {
                val payload = Arguments.createMap().apply { putBoolean("active", active) }
                context.getJSModule(DeviceEventManagerModule.RCTDeviceEventEmitter::class.java)
                    .emit("NectoServiceState", payload)
            } catch (_: Throwable) {
                // JS may not be running yet; MobileRuntime.init() also starts the
                // listener, so a missed event is recoverable.
            }
        }
    }

    init {
        activeInstance = this
    }

    override fun onDestroy() {
        if (activeInstance === this) activeInstance = null
        emitState(false)
        super.onDestroy()
    }
}
