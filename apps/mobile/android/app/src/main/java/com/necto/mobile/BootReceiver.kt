package com.necto.mobile

import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent

class BootReceiver : BroadcastReceiver() {
    override fun onReceive(context: Context, intent: Intent) {
        if (intent.action != Intent.ACTION_BOOT_COMPLETED) return
        try {
            NectoService.start(context)
        } catch (_: Throwable) {
            // Starting a foreground service from boot may be restricted on some ROMs.
        }
    }
}
