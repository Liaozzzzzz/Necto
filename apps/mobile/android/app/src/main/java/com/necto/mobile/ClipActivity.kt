package com.necto.mobile

import android.app.Activity
import android.content.ClipboardManager
import android.content.Context
import android.content.Intent
import android.os.Bundle
import android.widget.Toast

/**
 * The foreground half of the quick-settings tile. Android 10+ forbids reading
 * the clipboard from a background TileService, so the tile starts this
 * transparent activity instead.
 */
class ClipActivity : Activity() {
    private var handled = false

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        window.decorView.post {
            if (handled) return@post
            handled = true
            readClipboard()
        }
    }

    private fun readClipboard() {
        try {
            val manager = getSystemService(Context.CLIPBOARD_SERVICE) as ClipboardManager
            val clip = manager.primaryClip
            val item = clip?.takeIf { it.itemCount > 0 }?.getItemAt(0)
            val text = item?.text?.toString()
            val sensitive = clip?.description?.extras?.getBoolean("android.content.extra.IS_SENSITIVE", false) ?: false
            if (sensitive) {
                toast("系统将这条剪贴板内容标记为敏感，已跳过。")
                finish()
                return
            }
            if (text.isNullOrEmpty()) {
                toast("剪贴板中没有文本。")
                finish()
                return
            }
            ShareInbox.enqueueText(applicationContext, text)
            toast("已加入待发送队列。")
            startActivity(
                Intent(this, MainActivity::class.java)
                    .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_ACTIVITY_CLEAR_TOP or Intent.FLAG_ACTIVITY_SINGLE_TOP),
            )
        } catch (error: Throwable) {
            toast("读取剪贴板失败，请稍后重试。")
        } finally {
            finish()
        }
    }

    private fun toast(message: String) {
        Toast.makeText(applicationContext, message, Toast.LENGTH_SHORT).show()
    }
}
