package com.necto.mobile

import android.content.Context
import android.net.nsd.NsdManager
import android.net.nsd.NsdServiceInfo
import android.net.wifi.WifiManager
import android.os.Handler
import android.os.Looper
import java.util.concurrent.atomic.AtomicBoolean

/**
 * Browses the server's `_necto._udp` mDNS record through Android NsdManager,
 * matches the TXT `id` to the pinned hub device_id, and returns the resolved
 * QUIC host:port. Discovery is only an address hint: QuicClient still pins the
 * expected server device_id during the necto handshake.
 */
class NsdHubDiscovery(context: Context) {
    private val appContext = context.applicationContext
    private val mainHandler = Handler(Looper.getMainLooper())
    private var nsd: NsdManager? = null
    private var listener: NsdManager.DiscoveryListener? = null
    private var multicastLock: WifiManager.MulticastLock? = null
    private var pending: ((Map<String, Any?>?) -> Unit)? = null
    private var timeout: Runnable? = null
    private val finished = AtomicBoolean(true)
    private var targetId: String = ""

    /** Returns false when a discovery is already running. */
    fun discover(deviceIdHex: String, timeoutMs: Long, callback: (Map<String, Any?>?) -> Unit): Boolean {
        if (!finished.compareAndSet(true, false)) return false
        targetId = deviceIdHex.lowercase()
        pending = callback
        nsd = appContext.getSystemService(Context.NSD_SERVICE) as? NsdManager
        val manager = nsd
        if (manager == null) {
            finish(null)
            return true
        }
        try {
            val wifi = appContext.getSystemService(Context.WIFI_SERVICE) as? WifiManager
            multicastLock = wifi?.createMulticastLock("necto-mdns")?.apply {
                setReferenceCounted(false)
                acquire()
            }
        } catch (_: Throwable) {
            multicastLock = null
        }
        val discoveryListener = object : NsdManager.DiscoveryListener {
            override fun onDiscoveryStarted(regType: String) {}
            override fun onServiceFound(serviceInfo: NsdServiceInfo) {
                try {
                    manager.resolveService(serviceInfo, object : NsdManager.ResolveListener {
                        override fun onResolveFailed(info: NsdServiceInfo, errorCode: Int) {}
                        override fun onServiceResolved(info: NsdServiceInfo) { consider(info) }
                    })
                } catch (_: Throwable) {}
            }
            override fun onServiceLost(serviceInfo: NsdServiceInfo) {}
            override fun onDiscoveryStopped(serviceType: String) {}
            override fun onStartDiscoveryFailed(serviceType: String, errorCode: Int) { finish(null) }
            override fun onStopDiscoveryFailed(serviceType: String, errorCode: Int) {}
        }
        listener = discoveryListener
        try {
            manager.discoverServices("_necto._udp", NsdManager.PROTOCOL_DNS_SD, discoveryListener)
        } catch (_: Throwable) {
            finish(null)
            return true
        }
        val timeoutRunnable = Runnable { finish(null) }
        timeout = timeoutRunnable
        mainHandler.postDelayed(timeoutRunnable, timeoutMs.coerceIn(300L, 15000L))
        return true
    }

    private fun consider(info: NsdServiceInfo) {
        if (finished.get()) return
        val idBytes = try { info.attributes?.get("id") } catch (_: Throwable) { null }
        val id = idBytes?.toString(Charsets.UTF_8)?.lowercase() ?: return
        if (id != targetId) return
        val host = try { info.host?.hostAddress } catch (_: Throwable) { null } ?: return
        val port = info.port
        if (port <= 0) return
        val formattedHost = if (host.contains(":") && !host.startsWith("[")) "[$host]" else host
        finish(mapOf(
            "address" to "$formattedHost:$port",
            "host" to host,
            "port" to port,
            "deviceId" to id,
        ))
    }

    private fun finish(result: Map<String, Any?>?) {
        if (!finished.compareAndSet(false, true)) return
        timeout?.let { mainHandler.removeCallbacks(it) }
        timeout = null
        listener?.let { current -> try { nsd?.stopServiceDiscovery(current) } catch (_: Throwable) {} }
        listener = null
        try { multicastLock?.release() } catch (_: Throwable) {}
        multicastLock = null
        val callback = pending
        pending = null
        callback?.invoke(result)
    }

    fun close() {
        finish(null)
    }
}
