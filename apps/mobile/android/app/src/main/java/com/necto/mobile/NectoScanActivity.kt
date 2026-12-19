package com.necto.mobile

import android.view.View
import com.journeyapps.barcodescanner.CaptureActivity
import com.journeyapps.barcodescanner.DecoratedBarcodeView

/**
 * Necto's QR scanner uses its own layout instead of the ZXing default.
 *
 * The upstream activity is locked to landscape by its manifest entry and has
 * no visible close control. Pairing is a portrait flow on phones, so this
 * subclass keeps the viewfinder centred and presents a normal 返回 button.
 */
class NectoScanActivity : CaptureActivity() {
  override fun initializeContent(): DecoratedBarcodeView {
    setContentView(R.layout.activity_necto_scan)
    findViewById<View>(R.id.scan_back).setOnClickListener {
      setResult(RESULT_CANCELED)
      finish()
    }
    return findViewById(R.id.zxing_barcode_scanner)
  }
}
