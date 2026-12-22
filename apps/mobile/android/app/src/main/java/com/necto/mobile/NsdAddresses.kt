package com.necto.mobile

import android.content.Context
import android.net.ConnectivityManager
import android.net.nsd.NsdServiceInfo
import android.os.Build
import java.net.Inet4Address

/**
 * Picks the mDNS address that belongs to a subnet this phone is actually on.
 *
 * A desktop can advertise its hostname with an A record for every interface
 * (VPN, Hyper-V, wired corporate LAN, Wi-Fi). NsdManager's legacy `host` only
 * exposes one of them, and it can be an address on an unrelated interface
 * that the phone cannot route to. Prefer a same-subnet IPv4 address from the
 * resolved host's full address list.
 */
internal object NsdAddresses {
    fun hostAddress(context: Context, info: NsdServiceInfo): String? {
        val candidates = try {
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) {
                info.hostAddresses
            } else {
                listOfNotNull(info.host)
            }
        } catch (_: Throwable) {
            listOfNotNull(info.host)
        }
        if (candidates.isEmpty()) return null
        val ipv4 = candidates.filterIsInstance<Inet4Address>()
        val preferred = ipv4.firstOrNull { candidate -> isOnLocalSubnet(context, candidate) }
        val chosen = preferred ?: ipv4.firstOrNull() ?: candidates.firstOrNull()
        return chosen?.hostAddress
    }

    private fun isOnLocalSubnet(context: Context, candidate: Inet4Address): Boolean {
        val connectivity = context.getSystemService(Context.CONNECTIVITY_SERVICE) as? ConnectivityManager
            ?: return false
        val networks = try { connectivity.allNetworks } catch (_: Throwable) { return false }
        for (network in networks) {
            val properties = try { connectivity.getLinkProperties(network) } catch (_: Throwable) { null }
                ?: continue
            for (link in properties.linkAddresses) {
                val local = link.address as? Inet4Address ?: continue
                if (sameSubnet(local, candidate, link.prefixLength)) return true
            }
        }
        return false
    }

    private fun sameSubnet(left: Inet4Address, right: Inet4Address, prefixLength: Int): Boolean {
        if (prefixLength <= 0) return false
        val a = left.address
        val b = right.address
        val fullBytes = prefixLength / 8
        for (index in 0 until fullBytes) {
            if (a[index] != b[index]) return false
        }
        val remaining = prefixLength % 8
        if (remaining == 0) return true
        val mask = (0xFF shl (8 - remaining)) and 0xFF
        return (a[fullBytes].toInt() and mask) == (b[fullBytes].toInt() and mask)
    }
}
