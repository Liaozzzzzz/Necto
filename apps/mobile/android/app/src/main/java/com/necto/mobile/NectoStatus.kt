package com.necto.mobile

import android.content.ComponentName
import android.content.Context
import android.service.quicksettings.TileService

object NectoStatus {
    @Volatile
    var label: String = "Necto · 已离线"
        private set
    @Volatile
    var active: Boolean = false
        private set

    fun update(context: Context, label: String, active: Boolean) {
        this.label = label
        this.active = active
        try {
            TileService.requestListeningState(context.applicationContext, ComponentName(context.applicationContext, ClipTileService::class.java))
        } catch (_: Exception) {
            // The tile may not be added yet; the next onStartListening sees the new label.
        }
        NectoService.updateNotification(context, label)
    }
}
