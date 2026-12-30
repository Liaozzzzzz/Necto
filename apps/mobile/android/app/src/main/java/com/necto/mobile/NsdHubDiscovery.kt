package com.necto.mobile

import android.content.Context
import android.net.nsd.NsdManager
import android.net.nsd.NsdServiceInfo
import android.net.wifi.WifiManager
import android.os.Handler
import android.os.Looper
import java.util.ArrayDeque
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
    private val resolveQueue = ArrayDeque<NsdServiceInfo>()
    private var resolving = false
    private var generation = 0

    /** Returns false when a discovery is already running. */
    fun discover(deviceIdHex: String, timeoutMs: Long, callback: (Map<String, Any?>?) -> Unit): Boolean {
        if (!finished.compareAndSet(true, false)) return false
        val runGeneration = ++generation
        resolveQueue.clear()
        resolving = false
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
                if (finished.get() || runGeneration != generation) return
                // NsdManager allows only one resolveService call at a time on
                // some Android versions. Resolving every advertised Necto
                // service concurrently makes the second call fail, which is
                // especially likely when the phone first finds its own mDNS
                // record. Queue candidates and resolve them strictly serially.
                resolveQueue.addLast(serviceInfo)
                resolveNext(runGeneration)
            }
            override fun onServiceLost(serviceInfo: NsdServiceInfo) {}
            override fun onDiscoveryStopped(serviceType: String) {}
            override fun onStartDiscoveryFailed(serviceType: String, errorCode: Int) {
                if (runGeneration == generation) finish(null)
            }
            override fun onStopDiscoveryFailed(serviceType: String, errorCode: Int) {}
        }
        listener = discoveryListener
        try {
            manager.discoverServices(BuildConfig.NECTO_MDNS_SERVICE, NsdManager.PROTOCOL_DNS_SD, discoveryListener)
        } catch (_: Throwable) {
            finish(null)
            return true
        }
        val timeoutRunnable = Runnable {
            if (runGeneration == generation) finish(null)
        }
        timeout = timeoutRunnable
        mainHandler.postDelayed(timeoutRunnable, timeoutMs.coerceIn(300L, 15000L))
        return true
    }

    private fun consider(info: NsdServiceInfo) {
        if (finished.get()) return
        val idBytes = try { info.attributes?.get("id") } catch (_: Throwable) { null }
        val id = idBytes?.toString(Charsets.UTF_8)?.lowercase() ?: return
        if (id != targetId) return
        val host = try { NsdAddresses.hostAddress(appContext, info) } catch (_: Throwable) { null } ?: return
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

    private fun resolveNext(runGeneration: Int) {
        if (finished.get() || resolving || runGeneration != generation) return
        val manager = nsd ?: return
        val next = resolveQueue.pollFirst() ?: return
        resolving = true
        try {
            manager.resolveService(next, object : NsdManager.ResolveListener {
                override fun onResolveFailed(info: NsdServiceInfo, errorCode: Int) {
                    if (finished.get() || runGeneration != generation) return
                    resolving = false
                    resolveNext(runGeneration)
                }

                override fun onServiceResolved(info: NsdServiceInfo) {
                    if (finished.get() || runGeneration != generation) return
                    consider(info)
                    if (finished.get()) return
                    resolving = false
                    resolveNext(runGeneration)
                }
            })
        } catch (_: Throwable) {
            resolving = false
            resolveNext(runGeneration)
        }
    }

    private fun finish(result: Map<String, Any?>?) {
        if (!finished.compareAndSet(false, true)) return
        resolveQueue.clear()
        resolving = false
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
