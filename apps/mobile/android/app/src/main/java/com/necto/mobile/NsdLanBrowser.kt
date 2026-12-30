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
 * One-shot browse of every Necto node on the current Wi-Fi. The result is an
 * address hint for the devices page only; it is never used as a trust anchor.
 * Resolve calls are serialized because NsdManager rejects concurrent resolves
 * on several Android releases.
 */
class NsdLanBrowser(context: Context) {
    private val appContext = context.applicationContext
    private val mainHandler = Handler(Looper.getMainLooper())
    private var nsd: NsdManager? = null
    private var listener: NsdManager.DiscoveryListener? = null
    private var multicastLock: WifiManager.MulticastLock? = null
    private var pending: ((List<Map<String, Any?>>) -> Unit)? = null
    private var timeout: Runnable? = null
    private val finished = AtomicBoolean(true)
    private val resolveQueue = ArrayDeque<NsdServiceInfo>()
    private val found = LinkedHashMap<String, Map<String, Any?>>()
    private var resolving = false
    private var generation = 0

    /** Returns false when a scan is already running. */
    fun scan(timeoutMs: Long, callback: (List<Map<String, Any?>>) -> Unit): Boolean {
        if (!finished.compareAndSet(true, false)) return false
        val runGeneration = ++generation
        resolveQueue.clear()
        found.clear()
        resolving = false
        pending = callback
        nsd = appContext.getSystemService(Context.NSD_SERVICE) as? NsdManager
        val manager = nsd
        if (manager == null) {
            finish()
            return true
        }
        try {
            val wifi = appContext.getSystemService(Context.WIFI_SERVICE) as? WifiManager
            multicastLock = wifi?.createMulticastLock("necto-mdns-scan")?.apply {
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
                resolveQueue.addLast(serviceInfo)
                resolveNext(runGeneration)
            }
            override fun onServiceLost(serviceInfo: NsdServiceInfo) {}
            override fun onDiscoveryStopped(serviceType: String) {}
            override fun onStartDiscoveryFailed(serviceType: String, errorCode: Int) {
                if (runGeneration == generation) finish()
            }
            override fun onStopDiscoveryFailed(serviceType: String, errorCode: Int) {}
        }
        listener = discoveryListener
        try {
            manager.discoverServices(BuildConfig.NECTO_MDNS_SERVICE, NsdManager.PROTOCOL_DNS_SD, discoveryListener)
        } catch (_: Throwable) {
            finish()
            return true
        }
        val timeoutRunnable = Runnable {
            if (runGeneration == generation) finish()
        }
        timeout = timeoutRunnable
        mainHandler.postDelayed(timeoutRunnable, timeoutMs.coerceIn(300L, 15000L))
        return true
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
                    resolving = false
                    resolveNext(runGeneration)
                }
            })
        } catch (_: Throwable) {
            resolving = false
            resolveNext(runGeneration)
        }
    }

    private fun consider(info: NsdServiceInfo) {
        val idBytes = try { info.attributes?.get("id") } catch (_: Throwable) { null }
        val id = idBytes?.toString(Charsets.UTF_8)?.lowercase() ?: return
        if (!Regex("^[0-9a-f]{32}$").matches(id)) return
        val host = try { NsdAddresses.hostAddress(appContext, info) } catch (_: Throwable) { null } ?: return
        val port = info.port
        if (port <= 0) return
        val formattedHost = if (host.contains(":") && !host.startsWith("[")) "[$host]" else host
        val name = try {
            info.attributes?.get("name")?.toString(Charsets.UTF_8)
                ?.trim()
                ?.filter { it >= ' ' && it != '\u007f' }
                ?.take(64)
                ?.trim()
                ?: ""
        } catch (_: Throwable) {
            ""
        }
        found[id] = mapOf(
            "address" to "$formattedHost:$port",
            "host" to host,
            "port" to port,
            "deviceId" to id,
            "name" to name,
        )
    }

    private fun finish() {
        if (!finished.compareAndSet(false, true)) return
        timeout?.let { mainHandler.removeCallbacks(it) }
        timeout = null
        listener?.let { current ->
            try { nsd?.stopServiceDiscovery(current) } catch (_: Throwable) {}
        }
        listener = null
        try { multicastLock?.release() } catch (_: Throwable) {}
        multicastLock = null
        val results = found.values.toList()
        found.clear()
        resolveQueue.clear()
        resolving = false
        val callback = pending
        pending = null
        callback?.invoke(results)
    }

    fun close() {
        finish()
    }
}
