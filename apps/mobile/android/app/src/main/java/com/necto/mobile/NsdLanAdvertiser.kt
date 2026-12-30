package com.necto.mobile

import android.content.Context
import android.net.nsd.NsdManager
import android.net.nsd.NsdServiceInfo

/**
 * Advertises this phone's QUIC listener as `_necto._udp` so a desktop on the
 * same LAN can discover and dial it. The TXT record mirrors the Go discovery
 * helper (`id`, `v`, `fp`); it is only an address hint and never a trust anchor.
 */
class NsdLanAdvertiser(context: Context) {
    private val appContext = context.applicationContext
    private var nsd: NsdManager? = null
    private var listener: NsdManager.RegistrationListener? = null
    private val lock = Any()
    private var active = false

    /** Returns false when an advertisement is already active or starting. */
    fun advertise(
        deviceIdHex: String,
        port: Int,
        fingerprintHex: String,
        deviceName: String,
        callback: (Boolean, String?) -> Unit,
    ): Boolean {
        synchronized(lock) {
            if (active || listener != null) return false
        }
        val manager = appContext.getSystemService(Context.NSD_SERVICE) as? NsdManager
        if (manager == null) {
            callback(false, "本地网络发现功能不可用。")
            return true
        }
        val info = NsdServiceInfo().apply {
            val prefix = if (BuildConfig.NECTO_ENV == "dev") "necto-dev" else "necto"
            serviceName = "$prefix-${deviceIdHex.lowercase().take(12)}"
            serviceType = BuildConfig.NECTO_MDNS_SERVICE
            this.port = port
            setAttribute("id", deviceIdHex.lowercase())
            setAttribute("v", "1")
            setAttribute("fp", fingerprintHex.lowercase())
            val name = cleanDeviceName(deviceName)
            if (name.isNotEmpty()) setAttribute("name", name)
        }
        val registrationListener = object : NsdManager.RegistrationListener {
            override fun onServiceRegistered(serviceInfo: NsdServiceInfo) {
                synchronized(lock) {
                    if (listener !== this) return
                    active = true
                }
                callback(true, null)
            }

            override fun onRegistrationFailed(serviceInfo: NsdServiceInfo, errorCode: Int) {
                synchronized(lock) {
                    if (listener !== this) return
                    listener = null
                    active = false
                    nsd = null
                }
                callback(false, "本地网络广播失败（错误码 $errorCode）。")
            }

            override fun onServiceUnregistered(serviceInfo: NsdServiceInfo) {
                synchronized(lock) {
                    if (listener === this) {
                        listener = null
                        active = false
                        nsd = null
                    }
                }
            }

            override fun onUnregistrationFailed(serviceInfo: NsdServiceInfo, errorCode: Int) {
                synchronized(lock) {
                    if (listener === this) {
                        listener = null
                        active = false
                        nsd = null
                    }
                }
            }
        }
        synchronized(lock) {
            if (active || listener != null) return false
            nsd = manager
            listener = registrationListener
        }
        return try {
            manager.registerService(info, NsdManager.PROTOCOL_DNS_SD, registrationListener)
            true
        } catch (error: Throwable) {
            synchronized(lock) {
                if (listener === registrationListener) {
                    listener = null
                    active = false
                    nsd = null
                }
            }
            callback(false, error.message ?: "本地网络广播失败。")
            true
        }
    }

    fun stop(): Boolean {
        val manager: NsdManager?
        val current: NsdManager.RegistrationListener?
        synchronized(lock) {
            manager = nsd
            current = listener
            listener = null
            active = false
            nsd = null
        }
        if (manager == null || current == null) return false
        return try {
            manager.unregisterService(current)
            true
        } catch (_: Throwable) {
            false
        }
    }

    private fun cleanDeviceName(raw: String): String = raw
        .trim()
        .filter { it >= ' ' && it != '\u007f' }
        .take(64)
        .trim()
}
