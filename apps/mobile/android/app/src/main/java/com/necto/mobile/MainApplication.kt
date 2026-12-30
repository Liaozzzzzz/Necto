package com.necto.mobile

import android.app.Application
import android.preference.PreferenceManager
import com.facebook.react.PackageList
import com.facebook.react.ReactApplication
import com.facebook.react.ReactHost
import com.facebook.react.ReactNativeHost
import com.facebook.react.ReactPackage
import com.facebook.react.defaults.DefaultNewArchitectureEntryPoint.load
import com.facebook.react.defaults.DefaultReactHost.getDefaultReactHost
import com.facebook.react.defaults.DefaultReactNativeHost
import com.facebook.react.soloader.OpenSourceMergedSoMapping
import com.facebook.soloader.SoLoader
import com.necto.mobile.NectoPackage
import com.necto.mobile.quicbridge.QuicBridgePackage

class MainApplication : Application(), ReactApplication {

  override val reactNativeHost: ReactNativeHost =
      object : DefaultReactNativeHost(this) {
        override fun getPackages(): List<ReactPackage> =
            PackageList(this).packages.apply {
              add(QuicBridgePackage())
              add(NectoPackage())
            }

        override fun getJSMainModuleName(): String = "index"

        override fun getUseDeveloperSupport(): Boolean = BuildConfig.DEBUG

        override val isNewArchEnabled: Boolean = BuildConfig.IS_NEW_ARCHITECTURE_ENABLED
        override val isHermesEnabled: Boolean = BuildConfig.IS_HERMES_ENABLED
      }

  override val reactHost: ReactHost
    get() = getDefaultReactHost(applicationContext, reactNativeHost)

  /**
   * A wireless debug build carries a default Metro address. Do not overwrite a
   * host the developer already picked in React Native's dev settings, so the
   * in-app "Debug server host & port for device" setting can still override it.
   */
  private fun applyDefaultMetroHost() {
    if (!BuildConfig.DEBUG || BuildConfig.NECTO_METRO_HOST.isEmpty()) return
    val preferences = PreferenceManager.getDefaultSharedPreferences(this)
    if (!preferences.contains("debug_http_host")) {
      preferences.edit().putString("debug_http_host", BuildConfig.NECTO_METRO_HOST).apply()
    }
  }

  override fun onCreate() {
    super.onCreate()
    applyDefaultMetroHost()
    SoLoader.init(this, OpenSourceMergedSoMapping)
    if (BuildConfig.IS_NEW_ARCHITECTURE_ENABLED) {
      // If you opted-in for the New Architecture, we load the native entry point for this app.
      load()
    }
  }
}
